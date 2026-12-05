package db

// Trusted devices (#175, phase 5): a browser that passed the second step and
// was asked to be remembered skips it for a while.
//
// ── ONLY A HASH OF THE TOKEN IS STORED ─────────────────────────────────────
//
// The browser holds a random token in an HttpOnly cookie; this table holds its
// SHA-256. A copy of the table cannot be replayed as a cookie, and a lookup by
// hash needs no constant-time comparison because the hash is the key.
//
// ── SERVER-SIDE, SO A TRUST CAN BE TAKEN BACK ──────────────────────────────
//
// Revoking a device deletes its row, and the next sign-in from it asks for
// the second step again. The table is in `twoFactorUserTables`, so resetting
// a person's second factors (the account, an administrator, the host
// command) also forgets every device they trusted.

import (
	"database/sql"
	"errors"
	"time"
)

const trustedDevicesDDL = `
CREATE TABLE IF NOT EXISTS user_trusted_devices (
  id           TEXT    PRIMARY KEY,
  user_id      TEXT    NOT NULL,
  token_hash   TEXT    NOT NULL UNIQUE,
  label        TEXT    NOT NULL,
  ip           TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_trusted_devices_user ON user_trusted_devices(user_id);
`

// TrustedDevice is one remembered browser. The token hash never leaves this
// package's callers.
type TrustedDevice struct {
	ID         string `json:"id"`
	UserID     string `json:"-"`
	TokenHash  string `json:"-"`
	Label      string `json:"label"`
	IP         string `json:"ip"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt *int64 `json:"lastUsedAt"`
	ExpiresAt  int64  `json:"expiresAt"`
}

const trustedCols = `id, user_id, token_hash, label, ip, created_at, last_used_at, expires_at`

func scanTrusted(sc interface{ Scan(...any) error }) (TrustedDevice, error) {
	var t TrustedDevice
	var last sql.NullInt64
	err := sc.Scan(&t.ID, &t.UserID, &t.TokenHash, &t.Label, &t.IP, &t.CreatedAt, &last, &t.ExpiresAt)
	if last.Valid {
		v := last.Int64
		t.LastUsedAt = &v
	}
	return t, err
}

// AddTrustedDevice remembers a browser, and forgets the user's expired ones.
func (d *DB) AddTrustedDevice(t TrustedDevice) error {
	if t.ID == "" || t.UserID == "" || t.TokenHash == "" {
		return errors.New("db: a trusted device needs an id, a user and a token")
	}
	if _, err := d.sql.Exec(`DELETE FROM user_trusted_devices WHERE user_id = ? AND expires_at <= ?`,
		t.UserID, t.CreatedAt); err != nil {
		return err
	}
	_, err := d.sql.Exec(`INSERT INTO user_trusted_devices (`+trustedCols+`)
		VALUES (?,?,?,?,?,?,NULL,?)`,
		t.ID, t.UserID, t.TokenHash, t.Label, t.IP, t.CreatedAt, t.ExpiresAt)
	return err
}

// TrustedDeviceByHash finds the device a cookie's token names.
func (d *DB) TrustedDeviceByHash(hash string) (TrustedDevice, bool, error) {
	t, err := scanTrusted(d.sql.QueryRow(`SELECT `+trustedCols+`
		FROM user_trusted_devices WHERE token_hash = ?`, hash))
	if errors.Is(err, sql.ErrNoRows) {
		return t, false, nil
	}
	return t, err == nil, err
}

// TouchTrustedDevice records a use.
func (d *DB) TouchTrustedDevice(id string, at time.Time) error {
	_, err := d.sql.Exec(`UPDATE user_trusted_devices SET last_used_at = ? WHERE id = ?`,
		at.UnixMilli(), id)
	return err
}

// TrustedDevicesFor lists a user's remembered browsers, newest first.
func (d *DB) TrustedDevicesFor(userID string) ([]TrustedDevice, error) {
	rows, err := d.sql.Query(`SELECT `+trustedCols+` FROM user_trusted_devices
		WHERE user_id = ? ORDER BY created_at DESC, id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TrustedDevice{}
	for rows.Next() {
		t, err := scanTrusted(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// DeleteTrustedDevice forgets one of a user's devices; false when it was not
// theirs or is already gone.
func (d *DB) DeleteTrustedDevice(userID, id string) (bool, error) {
	res, err := d.sql.Exec(`DELETE FROM user_trusted_devices WHERE user_id = ? AND id = ?`, userID, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// DeleteTrustedDevicesFor forgets every device a user trusted.
func (d *DB) DeleteTrustedDevicesFor(userID string) (int64, error) {
	res, err := d.sql.Exec(`DELETE FROM user_trusted_devices WHERE user_id = ?`, userID)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
