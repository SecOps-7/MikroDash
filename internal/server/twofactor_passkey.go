package server

// Passkeys as a second factor (#175, phase 2).
//
// ── THE RELYING PARTY IS THE HOST THE BROWSER IS ON ────────────────────────
//
// A passkey belongs to a domain. It is taken from the request the way the
// single sign-on redirect URI is (`originOf`), not from a setting: a setting
// is one more value to keep in step with the address people actually use, and
// it would be wrong the day they use another. A forged Host header gains
// nothing here, for the same reason it gains nothing in OIDC, and a stronger
// one: the BROWSER scopes a passkey to the page's real origin and puts that
// origin in what it signs, and the library checks both the signed origin and
// the hash of the RP ID against what this request derived. A passkey made on
// one host can never be used on another.
//
// ── NOT ON A PLAIN-HTTP ADDRESS OR AN IP ───────────────────────────────────
//
// Browsers offer WebAuthn only in a secure context, and an RP ID must be a
// host name. So http://192.168.1.10:3081 has no passkeys and says why; the
// authenticator app works there. `localhost` is a secure context and is
// allowed, which is also how this is tested without a certificate.
//
// ── A PASSKEY ANSWER COUNTS AS AN ATTEMPT ──────────────────────────────────
//
// The finish step claims an attempt with reserveAttempt exactly as a typed
// code does, so a failed passkey counts toward the same five-try and ten-in-
// fifteen-minutes limits.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"mikrodash/internal/audit"
	"mikrodash/internal/db"
)

const (
	// passkeyNameMax caps the label a person gives a passkey.
	passkeyNameMax = 60
	// passkeyBodyMax caps a WebAuthn response: an attestation with a
	// certificate chain is a few kilobytes.
	passkeyBodyMax = 64 << 10
)

// passkeyRP is the relying party for one request, or why there is none.
type passkeyRP struct {
	wa   *webauthn.WebAuthn
	id   string
	why  string
	good bool
}

// passkeyRPFor works out the relying party from the address the browser used.
func (s *Server) passkeyRPFor(r *http.Request) passkeyRP {
	origin := originOf(r, s.forceHTTPS)
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" {
		return passkeyRP{why: "MikroDash could not tell which address you are using."}
	}
	host := strings.ToLower(u.Hostname())
	if net.ParseIP(host) != nil {
		return passkeyRP{why: "Passkeys need MikroDash on a host name, not an IP address. " +
			"Use the authenticator app here."}
	}
	if u.Scheme != "https" && host != "localhost" {
		return passkeyRP{why: "Passkeys need MikroDash on HTTPS. Use the authenticator app here."}
	}
	wa, err := webauthn.New(&webauthn.Config{
		RPID:          host,
		RPDisplayName: s.branding().DisplayName(),
		RPOrigins:     []string{origin},
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementPreferred,
			UserVerification: protocol.VerificationPreferred,
		},
	})
	if err != nil {
		return passkeyRP{why: "Passkeys are not available at this address."}
	}
	return passkeyRP{wa: wa, id: host, good: true}
}

// waUser is one account as go-webauthn sees it: only the passkeys made for
// the relying party in use.
type waUser struct {
	id, name string
	creds    []webauthn.Credential
}

func (u waUser) WebAuthnID() []byte                         { return []byte(u.id) }
func (u waUser) WebAuthnName() string                       { return u.name }
func (u waUser) WebAuthnDisplayName() string                { return u.name }
func (u waUser) WebAuthnCredentials() []webauthn.Credential { return u.creds }

// loadWAUser reads a user's passkeys for one relying party.
func (s *Server) loadWAUser(userID, username, rpID string) (waUser, error) {
	u := waUser{id: userID, name: username, creds: []webauthn.Credential{}}
	rows, err := s.auditDB.PasskeysFor(userID)
	if err != nil {
		return u, err
	}
	for _, p := range rows {
		if p.RPID != rpID {
			continue
		}
		var c webauthn.Credential
		if err := json.Unmarshal([]byte(p.Credential), &c); err != nil {
			return u, err
		}
		u.creds = append(u.creds, c)
	}
	return u, nil
}

func credID(raw []byte) string { return base64.RawURLEncoding.EncodeToString(raw) }

// ── Ceremonies held between the two halves ──────────────────────────────────

// waCeremony is a passkey being added from My Account.
type waCeremony struct {
	userID  string
	rpID    string
	session webauthn.SessionData
	created time.Time
}

func (t *twoFactorState) addCeremony(c *waCeremony) (string, error) {
	id, err := tfNewID()
	if err != nil {
		return "", err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ceremonies == nil {
		t.ceremonies = map[string]*waCeremony{}
	}
	now := t.clock()
	for k, v := range t.ceremonies {
		if now.Sub(v.created) > tfEnrolTTL || v.userID == c.userID {
			delete(t.ceremonies, k)
		}
	}
	c.created = now
	t.ceremonies[id] = c
	return id, nil
}

// takeCeremony returns and forgets a ceremony: one try each.
func (t *twoFactorState) takeCeremony(id, userID string) *waCeremony {
	t.mu.Lock()
	defer t.mu.Unlock()
	c := t.ceremonies[id]
	delete(t.ceremonies, id)
	if c == nil || c.userID != userID || t.clock().Sub(c.created) > tfEnrolTTL {
		return nil
	}
	return c
}

// setPendingPasskey keeps a sign-in's passkey challenge on its pending record.
func (t *twoFactorState) setPendingPasskey(id string, rpID string, sd *webauthn.SessionData) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	p := t.pending[id]
	if p == nil {
		return false
	}
	p.waRP, p.waSession = rpID, sd
	return true
}

// takePendingPasskey returns and clears it: a challenge answers once.
func (t *twoFactorState) takePendingPasskey(id string) (string, *webauthn.SessionData) {
	t.mu.Lock()
	defer t.mu.Unlock()
	p := t.pending[id]
	if p == nil {
		return "", nil
	}
	rp, sd := p.waRP, p.waSession
	p.waRP, p.waSession = "", nil
	return rp, sd
}

// ── My Account ──────────────────────────────────────────────────────────────

func (s *Server) acctPasskeyBegin(w http.ResponseWriter, r *http.Request) {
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
	rp := s.passkeyRPFor(r)
	if !rp.good {
		writeJSONErr(w, http.StatusBadRequest, rp.why)
		return
	}
	user, err := s.loadWAUser(u.ID, u.Username, rp.id)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	exclude := make([]protocol.CredentialDescriptor, 0, len(user.creds))
	for _, c := range user.creds {
		exclude = append(exclude, c.Descriptor())
	}
	creation, sd, err := rp.wa.BeginRegistration(user, webauthn.WithExclusions(exclude))
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	id, err := s.tf.addCeremony(&waCeremony{userID: u.ID, rpID: rp.id, session: *sd})
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "ceremony": id, "publicKey": creation.Response})
}

func (s *Server) acctPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Ceremony   string          `json:"ceremony"`
		Name       string          `json:"name"`
		Credential json.RawMessage `json:"credential"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, passkeyBodyMax)).Decode(&body); err != nil {
		writeJSONErr(w, http.StatusBadRequest, "That passkey answer could not be read.")
		return
	}
	c := s.tf.takeCeremony(body.Ceremony, u.ID)
	if c == nil {
		writeJSONErr(w, http.StatusBadRequest, "That set-up has expired. Please start again.")
		return
	}
	rp := s.passkeyRPFor(r)
	if !rp.good || rp.id != c.rpID {
		writeJSONErr(w, http.StatusBadRequest, "Finish adding the passkey on the address you started on.")
		return
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(body.Credential)
	if err != nil {
		writeJSONErr(w, http.StatusBadRequest, "That passkey answer could not be read.")
		return
	}
	user, err := s.loadWAUser(u.ID, u.Username, rp.id)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	cred, err := rp.wa.CreateCredential(user, c.session, parsed)
	if err != nil {
		log.Printf("[account] passkey refused - user=%q: %v", logSafe(u.Username), err)
		writeJSONErr(w, http.StatusBadRequest, "That passkey could not be checked. Please try again.")
		return
	}
	raw, err := json.Marshal(cred)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	before, err := s.auditDB.TwoFactorStatusFor(u.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	name := passkeyName(body.Name)
	if err := s.auditDB.AddPasskey(db.Passkey{CredID: credID(cred.ID), UserID: u.ID,
		RPID: rp.id, Name: name, Credential: string(raw)}); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	codes := []string{}
	if !before.Any() || before.RecoveryLeft == 0 {
		if codes, err = s.newRecoveryCodes(u.ID); err != nil {
			writeJSONErrFrom(w, http.StatusInternalServerError, err)
			return
		}
	}
	revoked := s.revokeOthers(r, sess)
	log.Printf("[account] passkey added - user=%q rp=%s", logSafe(u.Username), rp.id)
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.passkey.add", TargetType: "user",
		TargetID: u.ID, TargetName: u.Username,
		Extra: []audit.KV{{Key: "passkey", Value: name}, {Key: "rpId", Value: rp.id},
			{Key: "otherSessionsRevoked", Value: revoked}},
	})
	writeJSON(w, map[string]any{"ok": true, "recoveryCodes": codes,
		"revokedOtherSessions": revoked})
}

// passkeyName is the label as stored: trimmed, capped, never empty.
func passkeyName(in string) string {
	name := strings.Join(strings.Fields(in), " ")
	for utf8.RuneCountInString(name) > passkeyNameMax {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	if name == "" {
		name = "Passkey"
	}
	return name
}

func (s *Server) acctPasskeyRemove(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
		ID       string `json:"id"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	if !s.reauth(w, r, u, body.Password) {
		return
	}
	gone, err := s.auditDB.DeletePasskey(u.ID, body.ID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !gone {
		writeJSONErr(w, http.StatusNotFound, "That passkey is not on your account.")
		return
	}
	if st, err := s.auditDB.TwoFactorStatusFor(u.ID); err == nil && !st.Any() {
		_, _ = s.auditDB.DeleteTwoFactor(u.ID)
	}
	revoked := s.revokeOthers(r, sess)
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.passkey.remove", TargetType: "user",
		TargetID: u.ID, TargetName: u.Username,
		Extra: []audit.KV{{Key: "otherSessionsRevoked", Value: revoked}},
	})
	writeJSON(w, map[string]any{"ok": true, "revokedOtherSessions": revoked})
}

// ── The second step of signing in ───────────────────────────────────────────

func (s *Server) tfPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	id := tfCookieValue(r)
	p := s.tf.getPending(id)
	if p == nil {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	}
	if left := s.tf.lockedFor(p.userID); left > 0 {
		s.tf.dropPending(id)
		s.tfRestart(w, http.StatusTooManyRequests, lockMessage(left))
		return
	}
	rp := s.passkeyRPFor(r)
	if !rp.good {
		writeJSONErr(w, http.StatusBadRequest, rp.why)
		return
	}
	user, err := s.loadWAUser(p.userID, p.username, rp.id)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if len(user.creds) == 0 {
		writeJSONErr(w, http.StatusBadRequest,
			"None of your passkeys is for this address. Use your authenticator app or a recovery code.")
		return
	}
	assertion, sd, err := rp.wa.BeginLogin(user,
		webauthn.WithUserVerification(protocol.VerificationPreferred))
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !s.tf.setPendingPasskey(id, rp.id, sd) {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	}
	writeJSON(w, map[string]any{"ok": true, "publicKey": assertion.Response})
}

func (s *Server) tfPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	id := tfCookieValue(r)
	p, left, verdict := s.tf.reserveAttempt(id)
	switch verdict {
	case attemptGone:
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	case attemptLocked:
		s.tfRestart(w, http.StatusTooManyRequests, lockMessage(left))
		return
	case attemptUsedUp:
		s.tfRestart(w, http.StatusUnauthorized, "Too many wrong codes. Please sign in again.")
		return
	}
	rpID, sd := s.tf.takePendingPasskey(id)
	var body struct {
		Credential json.RawMessage `json:"credential"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, passkeyBodyMax)).Decode(&body)
	if err := s.checkPasskey(r, p, rpID, sd, body.Credential); err != nil {
		log.Printf("[auth] passkey refused - user=%q: %v", logSafe(p.username), err)
		s.tfFailed(w, r, id, p, "passkey")
		return
	}
	s.finishSecondStep(w, r, id, p, "passkey")
}

// checkPasskey validates a signed challenge and writes back the credential's
// new counter. Any error is a refusal.
func (s *Server) checkPasskey(r *http.Request, p *pendingSignIn, rpID string,
	sd *webauthn.SessionData, answer json.RawMessage) error {
	if sd == nil || s.auditDB == nil {
		return errors.New("no passkey challenge was asked for")
	}
	rp := s.passkeyRPFor(r)
	if !rp.good || rp.id != rpID {
		return errors.New("the address changed between the challenge and the answer")
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(answer)
	if err != nil {
		return err
	}
	user, err := s.loadWAUser(p.userID, p.username, rp.id)
	if err != nil {
		return err
	}
	cred, err := rp.wa.ValidateLogin(user, *sd, parsed)
	if err != nil {
		return err
	}
	// A counter that went backwards means the key may have been copied. Its
	// owner can still use their other factors.
	if cred.Authenticator.CloneWarning {
		return errors.New("the passkey's signature counter went backwards")
	}
	raw, err := json.Marshal(cred)
	if err != nil {
		return err
	}
	return s.auditDB.UsePasskey(p.userID, credID(cred.ID), string(raw))
}
