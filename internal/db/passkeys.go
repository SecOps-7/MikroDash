package db

// Passkeys (#175, phase 2): WebAuthn credentials, one row each.
//
// ── credential IS THE LIBRARY'S OWN JSON ───────────────────────────────────
//
// go-webauthn's `webauthn.Credential`, marshalled by the server. It holds a
// PUBLIC key, so nothing here is sealed: a copy of this table lets nobody sign
// in. The sign counter and the clone warning live inside it and are written
// back after every use.
//
// ── rp_id IS THE HOST NAME THE PASSKEY WAS MADE ON ─────────────────────────
//
// A passkey only works on the domain it was created for; the browser enforces
// that. Kept so the sign-in only offers the passkeys that can work on the host
// being used, and so My Account can say which host each one is for.
//
// ── cred_id IS THE PRIMARY KEY, ACROSS USERS ───────────────────────────────
//
// The authenticator makes it; two users can never hold one credential. A
// passwordless sign-in (phase 4) finds the account from it.

import (
	"database/sql"
	"errors"
	"strings"
	"time"
)

const passkeysDDL = `
CREATE TABLE IF NOT EXISTS user_passkeys (
  cred_id      TEXT    PRIMARY KEY,
  user_id      TEXT    NOT NULL,
  rp_id        TEXT    NOT NULL,
  name         TEXT    NOT NULL,
  credential   TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS user_passkeys_user ON user_passkeys(user_id);
`

// Passkey is one stored credential.
type Passkey struct {
	CredID     string `json:"id"`
	UserID     string `json:"-"`
	RPID       string `json:"rpId"`
	Name       string `json:"name"`
	Credential string `json:"-"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt *int64 `json:"lastUsedAt"`
}

const passkeyCols = `cred_id, user_id, rp_id, name, credential, created_at, last_used_at`

func scanPasskey(sc interface{ Scan(...any) error }) (Passkey, error) {
	var p Passkey
	var last sql.NullInt64
	err := sc.Scan(&p.CredID, &p.UserID, &p.RPID, &p.Name, &p.Credential, &p.CreatedAt, &last)
	if last.Valid {
		v := last.Int64
		p.LastUsedAt = &v
	}
	return p, err
}

// PasskeysFor lists a user's passkeys, oldest first.
func (d *DB) PasskeysFor(userID string) ([]Passkey, error) {
	rows, err := d.sql.Query(`SELECT `+passkeyCols+` FROM user_passkeys
		WHERE user_id = ? ORDER BY created_at, cred_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Passkey{}
	for rows.Next() {
		p, err := scanPasskey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PasskeyByID finds a credential by its id, for whoever holds it.
func (d *DB) PasskeyByID(credID string) (Passkey, bool, error) {
	p, err := scanPasskey(d.sql.QueryRow(`SELECT `+passkeyCols+` FROM user_passkeys
		WHERE cred_id = ?`, credID))
	if errors.Is(err, sql.ErrNoRows) {
		return Passkey{}, false, nil
	}
	return p, err == nil, err
}

// AddPasskey stores a new credential.
func (d *DB) AddPasskey(p Passkey) error {
	_, err := d.sql.Exec(`INSERT INTO user_passkeys
		(cred_id, user_id, rp_id, name, credential, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		p.CredID, p.UserID, p.RPID, p.Name, p.Credential, time.Now().UnixMilli())
	return err
}

// UsePasskey writes back the credential after a sign-in, with its new
// counter, and when it was used.
func (d *DB) UsePasskey(userID, credID, credential string) error {
	_, err := d.sql.Exec(`UPDATE user_passkeys SET credential = ?, last_used_at = ?
		WHERE user_id = ? AND cred_id = ?`, credential, time.Now().UnixMilli(), userID, credID)
	return err
}

// DeletePasskey removes one of a user's passkeys; false when it was not theirs.
func (d *DB) DeletePasskey(userID, credID string) (bool, error) {
	res, err := d.sql.Exec(`DELETE FROM user_passkeys WHERE user_id = ? AND cred_id = ?`,
		userID, credID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// passkeyCount counts a user's passkeys, and a database from before
// migration 46 has none.
func (d *DB) passkeyCount(userID string) (int, error) {
	var n int
	err := d.sql.QueryRow(`SELECT COUNT(*) FROM user_passkeys WHERE user_id = ?`, userID).Scan(&n)
	if err != nil && strings.Contains(err.Error(), "no such table") {
		return 0, nil
	}
	return n, err
}
