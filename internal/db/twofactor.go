package db

// Reads and writes for two-factor sign-in (#175). See twofactor_schema.go.

import (
	"database/sql"
	"errors"
	"strings"
	"time"
)

// TOTP is one user's authenticator-app secret, still sealed.
type TOTP struct {
	SecretEnc string
	LastStep  int64
	CreatedAt int64
}

// TOTPFor returns a user's TOTP row, or ok=false when they have none.
func (d *DB) TOTPFor(userID string) (TOTP, bool, error) {
	var t TOTP
	err := d.sql.QueryRow(`SELECT secret_enc, last_step, created_at FROM user_totp
		WHERE user_id = ?`, userID).Scan(&t.SecretEnc, &t.LastStep, &t.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return TOTP{}, false, nil
	}
	if err != nil {
		return TOTP{}, false, err
	}
	return t, true, nil
}

// SetTOTP stores (or replaces) a user's sealed secret. A replaced secret starts
// its replay guard again from zero, because its steps are a different sequence.
func (d *DB) SetTOTP(userID, secretEnc string) error {
	_, err := d.sql.Exec(`
		INSERT INTO user_totp (user_id, secret_enc, last_step, created_at)
		VALUES (?, ?, 0, ?)
		ON CONFLICT (user_id) DO UPDATE SET secret_enc = excluded.secret_enc,
			last_step = 0, created_at = excluded.created_at, last_used_at = NULL`,
		userID, secretEnc, time.Now().UnixMilli())
	return err
}

// AdvanceTOTPStep records that `step` was accepted, and reports false when a
// step at or after it already was: the code is a replay. One UPDATE, so two
// requests carrying the same code cannot both get true.
func (d *DB) AdvanceTOTPStep(userID string, step int64) (bool, error) {
	res, err := d.sql.Exec(`UPDATE user_totp SET last_step = ?, last_used_at = ?
		WHERE user_id = ? AND last_step < ?`, step, time.Now().UnixMilli(), userID, step)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// DeleteTOTP removes a user's authenticator app.
func (d *DB) DeleteTOTP(userID string) error {
	_, err := d.sql.Exec(`DELETE FROM user_totp WHERE user_id = ?`, userID)
	return err
}

// ReplaceRecoveryCodes swaps a user's set for a new one, in one transaction:
// the old codes stop working at the same moment the new ones start.
func (d *DB) ReplaceRecoveryCodes(userID string, hashes []string) error {
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`DELETE FROM user_recovery_codes WHERE user_id = ?`, userID); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	for _, h := range hashes {
		if _, err := tx.Exec(`INSERT INTO user_recovery_codes (user_id, code_hash, created_at)
			VALUES (?, ?, ?)`, userID, h, now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UseRecoveryCode spends a code. False when it is unknown or already spent;
// one UPDATE, so the same code cannot be spent twice by two racing requests.
func (d *DB) UseRecoveryCode(userID, hash, ip string) (bool, error) {
	res, err := d.sql.Exec(`UPDATE user_recovery_codes SET used_at = ?, used_ip = ?
		WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
		time.Now().UnixMilli(), ip, userID, hash)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// RecoveryCodesLeft counts a user's unspent codes.
func (d *DB) RecoveryCodesLeft(userID string) (int, error) {
	var n int
	err := d.sql.QueryRow(`SELECT COUNT(*) FROM user_recovery_codes
		WHERE user_id = ? AND used_at IS NULL`, userID).Scan(&n)
	return n, err
}

// twoFactorUserTables are every table that holds one user's second factors.
// `DeleteTwoFactor` empties all of them, so a factor added in a later table is
// added here once and every reset path (the account, the admin, the host
// command, a deleted user) clears it.
var twoFactorUserTables = []string{"user_totp", "user_recovery_codes", "user_passkeys",
	"user_trusted_devices"}

// DeleteTwoFactor removes every second factor a user has, and returns how many
// rows went from each table that had any.
func (d *DB) DeleteTwoFactor(userID string) (map[string]int64, error) {
	tx, err := d.sql.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	out := map[string]int64{}
	for _, t := range twoFactorUserTables {
		// The table name is from the fixed list above, never from a caller.
		res, err := tx.Exec(`DELETE FROM `+t+` WHERE user_id = ?`, userID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			out[t] = n
		}
	}
	return out, tx.Commit()
}

// TwoFactorSetting reads an install-wide switch; "" when it was never set.
func (d *DB) TwoFactorSetting(key string) (string, error) {
	var v string
	err := d.sql.QueryRow(`SELECT value FROM twofactor_settings WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

// SetTwoFactorSetting writes an install-wide switch.
func (d *DB) SetTwoFactorSetting(key, value string) error {
	_, err := d.sql.Exec(`INSERT INTO twofactor_settings (key, value) VALUES (?, ?)
		ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

// TwoFactorStatus is what one user has set up, without any secret in it.
type TwoFactorStatus struct {
	TOTP         bool `json:"totp"`
	Passkeys     int  `json:"passkeys"`
	RecoveryLeft int  `json:"recoveryLeft"`
}

// Any reports whether the user has a second factor at all. Recovery codes
// alone are not one: they only exist beside a factor, and a set left behind
// with no factor must not make the second step look satisfiable.
func (s TwoFactorStatus) Any() bool { return s.TOTP || s.Passkeys > 0 }

// TwoFactorStatusFor answers what one user has set up.
//
// A DATABASE WITHOUT THE TABLES HAS NO FACTORS, and says so rather than
// failing: if migration 45 never ran, nothing could have been enrolled, so
// there is no second step to ask for. Any OTHER error is returned, and the
// sign-in that asked is refused rather than let through.
func (d *DB) TwoFactorStatusFor(userID string) (TwoFactorStatus, error) {
	var st TwoFactorStatus
	_, ok, err := d.TOTPFor(userID)
	if err != nil && strings.Contains(err.Error(), "no such table") {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	st.TOTP = ok
	if st.Passkeys, err = d.passkeyCount(userID); err != nil {
		return st, err
	}
	if st.RecoveryLeft, err = d.RecoveryCodesLeft(userID); err != nil {
		return st, err
	}
	return st, nil
}
