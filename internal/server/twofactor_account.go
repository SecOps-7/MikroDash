package server

// The account modal's two-factor endpoints (#175): set up and remove an
// authenticator app, and replace the recovery codes.
//
// ── EVERY CHANGE ASKS FOR THE PASSWORD AGAIN ───────────────────────────────
//
// A signed-in browser left unlocked must not be enough to add an attacker's
// authenticator to the account, or to take the owner's away. An account
// created by single sign-on has no password, so for it the proof is a fresh
// session instead: signed in within the last fifteen minutes.
//
// ── THE QR CODE IS DRAWN HERE, NOT IN THE BROWSER ──────────────────────────
//
// The operator's decision. github.com/boombuler/barcode (MIT, no dependencies)
// encodes the otpauth URI, and the PNG goes back as a data URI in the same
// response as the key, which is the only response the secret ever leaves in.
//
// ── OTHER SESSIONS GO WHEN A FACTOR CHANGES ────────────────────────────────
//
// As with a password change: adding or removing a factor is often a response
// to a suspected compromise. The caller's own session is spared.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"log"
	"net/http"
	"time"

	"github.com/boombuler/barcode"
	"github.com/boombuler/barcode/qr"

	"mikrodash/internal/audit"
	"mikrodash/internal/store"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

// tfReauthAge is how fresh a session must be to stand in for a password, for
// an account that has none.
const tfReauthAge = 15 * time.Minute

// qrPixels is the rendered size: large enough for a phone camera at arm's
// length, small enough that the data URI stays a few kilobytes.
const qrPixels = 240

func (s *Server) registerTwoFactorAccount(mux *http.ServeMux) {
	// A password is checked on most of these, so they are held to the login
	// rate: ten a minute per client.
	limit := newRateLimiter(10, time.Minute).limit
	mux.HandleFunc("GET /api/account/2fa", s.acct2FA)
	mux.HandleFunc("POST /api/account/2fa/totp/begin", limit(s.acctTOTPBegin))
	mux.HandleFunc("POST /api/account/2fa/totp/confirm", limit(s.acctTOTPConfirm))
	mux.HandleFunc("POST /api/account/2fa/totp/remove", limit(s.acctTOTPRemove))
	mux.HandleFunc("POST /api/account/2fa/recovery", limit(s.acctRecovery))
	mux.HandleFunc("POST /api/account/2fa/passkey/begin", limit(s.acctPasskeyBegin))
	mux.HandleFunc("POST /api/account/2fa/passkey/finish", limit(s.acctPasskeyFinish))
	mux.HandleFunc("POST /api/account/2fa/passkey/remove", limit(s.acctPasskeyRemove))
	mux.HandleFunc("POST /api/account/2fa/trusted/revoke", limit(s.acctTrustRevoke))
}

// qrDataURI renders text as a PNG QR code, as a data URI.
func qrDataURI(text string) (string, error) {
	code, err := qr.Encode(text, qr.M, qr.Auto)
	if err != nil {
		return "", err
	}
	code, err = barcode.Scale(code, qrPixels, qrPixels)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, code); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// acctUser resolves the caller to their users.json record.
// stillSignedIn asks again, just before a factor is stored, whether the
// request's session is still live (GHSA-m7h4-2wp4-782v). The session is
// checked when the request arrives and the body is read after that, so a
// request held open across a password reset, a rename or a delete would
// otherwise store an authenticator or a passkey for a session that has ended.
func (s *Server) stillSignedIn(w http.ResponseWriter, r *http.Request) bool {
	if sess, err := s.auth.Validate(r.Header.Get("Cookie")); err == nil && sess != nil {
		return true
	}
	writeJSONErr(w, http.StatusUnauthorized, "not signed in")
	return false
}

func (s *Server) acctUser(w http.ResponseWriter, r *http.Request) (*Session, store.User, bool) {
	sess, err := s.auth.Validate(r.Header.Get("Cookie"))
	if err != nil || sess == nil {
		writeJSONErr(w, http.StatusUnauthorized, "not signed in")
		return nil, store.User{}, false
	}
	if s.auditDB == nil || s.store == nil {
		writeJSONErr(w, http.StatusServiceUnavailable, "two-factor sign-in needs the database")
		return nil, store.User{}, false
	}
	users, uerr := s.store.Users()
	if uerr != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, uerr)
		return nil, store.User{}, false
	}
	for _, u := range users {
		if u.Username == sess.Username {
			return sess, u, true
		}
	}
	writeJSONErr(w, http.StatusNotFound, "User not found")
	return nil, store.User{}, false
}

// reauth proves the person at the keyboard is the account's owner. It writes
// the refusal itself and reports false.
func (s *Server) reauth(w http.ResponseWriter, r *http.Request, u store.User, password string) bool {
	if u.PasswordHash != "" {
		if !store.VerifyPassword(u, password) {
			writeJSONErr(w, http.StatusUnauthorized, "Current password is incorrect")
			return false
		}
		return true
	}
	token := websession.ParseCookieHeader(r.Header.Get("Cookie"))[websession.CookieName]
	ws := s.sessions4Web.Get(token)
	if ws == nil || time.Since(ws.CreatedAt) > tfReauthAge {
		writeJSONErr(w, http.StatusUnauthorized,
			"Sign out and sign in again, then make this change within 15 minutes.")
		return false
	}
	return true
}

// revokeOthers signs the caller out everywhere else and returns how many went.
func (s *Server) revokeOthers(r *http.Request, sess *Session) int {
	token := websession.ParseCookieHeader(r.Header.Get("Cookie"))[websession.CookieName]
	return len(s.sessions4Web.DeleteForUser(s.webUserID(sess), token))
}

// acct2FA answers what the caller has set up. No secret is in it.
func (s *Server) acct2FA(w http.ResponseWriter, r *http.Request) {
	_, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	st, err := s.auditDB.TwoFactorStatusFor(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	passkeys, err := s.auditDB.PasskeysFor(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	// Whether a passkey can be added or used at the address this page is on,
	// and if not, why: the card says it rather than offering a button that
	// cannot work.
	rp := s.passkeyRPFor(r)
	trusted, err := s.trustedViews(r, u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "totp": st.TOTP,
		"recoveryLeft": st.RecoveryLeft, "hasPassword": u.PasswordHash != "",
		"passkeys": passkeys, "passkeyHost": rp.id, "passkeyWhyNot": rp.why,
		"trusted": trusted, "trustDays": s.trustDays()})
}

func (s *Server) acctTOTPBegin(w http.ResponseWriter, r *http.Request) {
	_, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	if !s.reauth(w, r, u, body.Password) {
		return
	}
	s.startTOTPEnrol(w, u.ID, u.Username)
}

// startTOTPEnrol makes a secret, holds it unconfirmed, and answers with its QR
// code and key. Shared by My Account and the set-up a requirement forces at
// sign-in (twofactor_admin.go).
func (s *Server) startTOTPEnrol(w http.ResponseWriter, userID, username string) {
	secret, err := twofactor.NewSecret()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	id, err := s.tf.addEnrol(userID, secret)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	uri := twofactor.URI(s.branding().DisplayName(), username, secret)
	img, err := qrDataURI(uri)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "enrolId": id, "qr": img, "uri": uri,
		"key": twofactor.GroupKey(twofactor.EncodeSecret(secret))})
}

func (s *Server) acctTOTPConfirm(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		EnrolID string `json:"enrolId"`
		Code    string `json:"code"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	e := s.tf.getEnrol(body.EnrolID, u.ID)
	if e == nil {
		writeJSONErr(w, http.StatusBadRequest, "That set-up has expired. Please start again.")
		return
	}
	// VERIFY BEFORE ENABLE: nothing is stored until the app shows a right code.
	step, good := twofactor.Verify(e.secret, body.Code, s.tf.clock(), 0)
	if !good {
		writeJSONErr(w, http.StatusBadRequest,
			"That code is not right. Check the time on your phone and try again.")
		return
	}
	before, err := s.auditDB.TwoFactorStatusFor(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !s.stillSignedIn(w, r) {
		return
	}
	if err := s.storeTOTP(u.ID, e.secret, step); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.tf.dropEnrol(body.EnrolID)

	// A first factor brings a first set of recovery codes. Replacing the app
	// later keeps the set the person has already saved.
	codes := []string{}
	if !before.Any() || before.RecoveryLeft == 0 {
		if codes, err = s.newRecoveryCodes(u.ID); err != nil {
			writeJSONErrFrom(w, http.StatusInternalServerError, err)
			return
		}
	}
	revoked := s.revokeOthers(r, sess)
	log.Printf("[account] authenticator app set up - user=%q", logSafe(u.Username))
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.totp.enable", TargetType: "user",
		TargetID: u.ID, TargetName: u.Username,
		Extra: []audit.KV{{Key: "otherSessionsRevoked", Value: revoked}},
	})
	writeJSON(w, map[string]any{"ok": true, "recoveryCodes": codes,
		"revokedOtherSessions": revoked})
}

// newRecoveryCodes makes and stores a fresh set and returns it for display.
// The only place the plain codes exist is the response this feeds.
// storeTOTP seals and saves a confirmed secret, and spends the confirming
// code's step so it cannot also sign somebody in.
func (s *Server) storeTOTP(userID string, secret []byte, step int64) error {
	enc, err := s.store.Encrypt(twofactor.EncodeSecret(secret))
	if err != nil {
		return err
	}
	if err := s.auditDB.SetTOTP(userID, enc); err != nil {
		return err
	}
	_, err = s.auditDB.AdvanceTOTPStep(userID, step)
	return err
}

func (s *Server) newRecoveryCodes(userID string) ([]string, error) {
	codes, err := twofactor.NewRecoveryCodes()
	if err != nil {
		return nil, err
	}
	hashes := make([]string, len(codes))
	for i, c := range codes {
		hashes[i] = twofactor.HashRecovery(c)
	}
	return codes, s.auditDB.ReplaceRecoveryCodes(userID, hashes)
}

func (s *Server) acctTOTPRemove(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	if !s.reauth(w, r, u, body.Password) {
		return
	}
	if err := s.auditDB.DeleteTOTP(u.ID); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	// With no factor left, the recovery codes go too: they only mean something
	// beside a factor.
	if st, err := s.auditDB.TwoFactorStatusFor(u.ID); err == nil && !st.Any() {
		_, _ = s.auditDB.DeleteTwoFactor(u.ID)
	}
	revoked := s.revokeOthers(r, sess)
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.totp.disable", TargetType: "user",
		TargetID: u.ID, TargetName: u.Username,
		Extra: []audit.KV{{Key: "otherSessionsRevoked", Value: revoked}},
	})
	writeJSON(w, map[string]any{"ok": true, "revokedOtherSessions": revoked})
}

func (s *Server) acctRecovery(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	if !s.reauth(w, r, u, body.Password) {
		return
	}
	st, err := s.auditDB.TwoFactorStatusFor(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !st.Any() {
		writeJSONErr(w, http.StatusBadRequest, "Set up two-factor sign-in first.")
		return
	}
	codes, err := s.newRecoveryCodes(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.recovery.regenerate", TargetType: "user",
		TargetID: u.ID, TargetName: u.Username,
	})
	writeJSON(w, map[string]any{"ok": true, "recoveryCodes": codes})
}
