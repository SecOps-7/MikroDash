package db

// Two-factor sign-in's tables (#175).
//
// ── NOT IN users.json, AND THAT IS THE REASON FOR A TABLE ──────────────────
//
// A user record's public projection (`store.PublicUsers`) is a DENYLIST of two
// fields, on purpose: a field added upstream should appear on the Users card.
// A second-factor secret added there would therefore be shown to every
// administrator unless somebody remembered to extend the list. Here it cannot
// reach that projection at all.
//
// ── user_id IS A USER ID, NEVER A USERNAME ─────────────────────────────────
//
// The rule every identity column follows here (CLAUDE.md, and
// internal/verify/identity_test.go): a rename must not detach a person from
// their second factor.
//
// ── secret_enc ARRIVES SEALED ──────────────────────────────────────────────
//
// Sealed with the settings envelope by the server before it gets here, like
// `sso_providers.client_secret`; internal/db never encrypts anything itself.
//
// ── last_step IS THE REPLAY GUARD ──────────────────────────────────────────
//
// The last TOTP time step accepted. `AdvanceTOTPStep` only moves it forward,
// in one UPDATE, so two requests racing with the same code cannot both win.
//
// ── RECOVERY CODES ARE HASHED ──────────────────────────────────────────────
//
// SHA-256 of the normalised code (internal/twofactor/recovery.go says why that
// is enough). `used_at` marks a spent code; a spent code stays as a record of
// when it was used and from where, until the set is regenerated.
//
// ── twofactor_settings IS ITS OWN KEY/VALUE TABLE ──────────────────────────
//
// The install-wide switches ("require two-factor sign-in", the passkey domain,
// how long a trusted device lasts). They are not in the settings file because
// that file's write path is generated from the old Node handler's whitelist,
// and these are read on every sign-in by code that must not depend on it.
const twoFactorDDL = `
CREATE TABLE IF NOT EXISTS user_totp (
  user_id      TEXT    PRIMARY KEY,
  secret_enc   TEXT    NOT NULL,
  last_step    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS user_recovery_codes (
  user_id    TEXT    NOT NULL,
  code_hash  TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  used_at    INTEGER,
  used_ip    TEXT,
  PRIMARY KEY (user_id, code_hash)
);
CREATE TABLE IF NOT EXISTS twofactor_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`
