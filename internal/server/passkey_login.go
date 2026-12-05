package server

// Signing in with a passkey alone (#175, phase 4).
//
// ── ONE STEP, BECAUSE A PASSKEY IS ALREADY TWO FACTORS ─────────────────────
//
// The operator's decision 2. A passkey is something the person has (the
// authenticator holding the private key) unlocked by something they know or
// are (the device PIN or biometric). This sign-in therefore REQUIRES user
// verification: a passkey that only proves presence (a security key touched
// with no PIN) still works as a second factor after the password, but not
// alone.
//
// ── THE BROWSER SAYS WHO IT IS ─────────────────────────────────────────────
//
// The challenge names no account, so the browser offers every passkey it
// holds for this host, and the answer carries the user handle the passkey
// was made with: the account's id (`waUser.WebAuthnID`). The account's own
// stored credential then verifies the signature, so a forged handle gains
// nothing. A passkey made without a discoverable (resident) credential cannot
// answer, and stays a second factor.
//
// ── EVERYTHING ELSE IS THE PASSWORD'S ──────────────────────────────────────
//
// The session comes from `completeSignIn`; the account's second-step lock
// refuses this too; a counter going backwards is refused; the counter and
// last use are written back; and a refusal is audited as a refused sign-in.

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"mikrodash/internal/audit"
	"mikrodash/internal/store"
)

// pkLoginMax caps the passwordless challenges held at once, and
// pkLoginPerClient the ones one client holds. See addLoginCeremony.
const (
	pkLoginMax       = 1000
	pkLoginPerClient = 5
)

func (s *Server) registerPasskeyLogin(mux *http.ServeMux) {
	limit := newRateLimiter(10, time.Minute).limit
	mux.HandleFunc("POST /api/auth/passkey/begin", limit(s.pkLoginBegin))
	mux.HandleFunc("POST /api/auth/passkey/finish", limit(s.pkLoginFinish))
}

func (s *Server) pkLoginBegin(w http.ResponseWriter, r *http.Request) {
	rp := s.passkeyRPFor(r)
	if !rp.good {
		writeJSONErr(w, http.StatusBadRequest, rp.why)
		return
	}
	assertion, sd, err := rp.wa.BeginDiscoverableLogin(
		webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	id, err := s.tf.addLoginCeremony(&waCeremony{rpID: rp.id, session: *sd, client: clientIPOf(r)})
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "ceremony": id, "publicKey": assertion.Response})
}

func (s *Server) pkLoginFinish(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Ceremony   string          `json:"ceremony"`
		Credential json.RawMessage `json:"credential"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, passkeyBodyMax)).Decode(&body)
	c := s.tf.takeLoginCeremony(body.Ceremony)
	if c == nil {
		writeJSONErr(w, http.StatusBadRequest, "That passkey sign-in expired. Please try again.")
		return
	}
	who, err := s.checkPasswordlessPasskey(r, c, body.Credential)
	if err != nil {
		log.Printf("[auth] passwordless passkey refused - user=%q: %v", logSafe(who.Username), err)
		s.loginRecorder(r, who.Username).Record(audit.Event{
			Action: "auth.login", Outcome: "denied", TargetType: "user",
			TargetID: who.ID, TargetName: who.Username,
			Extra: []audit.KV{{Key: "method", Value: "passkey"}},
		})
		writeJSONErr(w, http.StatusUnauthorized, "That passkey was not accepted.")
		return
	}
	if left := s.tf.lockedFor(who.ID); left > 0 {
		writeJSONErr(w, http.StatusTooManyRequests, lockMessage(left))
		return
	}
	if err := s.completeSignIn(w, r, who.ID, who.Username, who.Role, audit.Event{
		Action: "auth.login", Outcome: "ok", TargetType: "user",
		TargetID: who.ID, TargetName: who.Username,
		Extra: []audit.KV{{Key: "method", Value: "passkey"}, {Key: "passwordless", Value: true}},
	}); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	log.Printf("[auth] login with a passkey - user=%q", logSafe(who.Username))
	writeJSON(w, map[string]any{"ok": true, "role": who.Role, "username": who.Username})
}

// checkPasswordlessPasskey verifies an answer to a challenge that named no
// account, and returns the account it signed for. The returned user is filled
// in as far as it is known even on an error, for the audit row.
func (s *Server) checkPasswordlessPasskey(r *http.Request, c *waCeremony,
	answer json.RawMessage) (store.User, error) {
	var who store.User
	rp := s.passkeyRPFor(r)
	if !rp.good || rp.id != c.rpID {
		return who, errors.New("the address changed between the challenge and the answer")
	}
	if s.auditDB == nil || s.store == nil {
		return who, errors.New("no user store")
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(answer)
	if err != nil {
		return who, err
	}
	handler := func(_, userHandle []byte) (webauthn.User, error) {
		u, ok, err := s.userByID(string(userHandle))
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, errors.New("the passkey names no account here")
		}
		who = u
		return s.loadWAUser(u.ID, u.Username, rp.id)
	}
	cred, err := rp.wa.ValidateDiscoverableLogin(handler, c.session, parsed)
	if err != nil {
		return who, err
	}
	if cred.Authenticator.CloneWarning {
		return who, errors.New("the passkey's signature counter went backwards")
	}
	raw, err := json.Marshal(cred)
	if err != nil {
		return who, err
	}
	return who, s.auditDB.UsePasskey(who.ID, credID(cred.ID), string(raw))
}

// userByID finds one account in users.json.
func (s *Server) userByID(id string) (store.User, bool, error) {
	users, err := s.store.Users()
	if err != nil {
		return store.User{}, false, err
	}
	for _, u := range users {
		if u.ID == id && id != "" {
			return u, true, nil
		}
	}
	return store.User{}, false, nil
}

// addLoginCeremony holds a passwordless challenge.
//
// ── NEVER REFUSED, AND NOBODY CAN CROWD ANYONE ELSE OUT ────────────────────
//
// The challenges are anonymous, so a cap that refused would let one client
// with many addresses stop everyone signing in. Instead a client holds at most
// pkLoginPerClient (a sixth evicts its own oldest), and when the whole map is
// full the oldest anywhere goes: somebody who loses theirs presses the button
// again. They live apart from My Account's ceremonies, which they can never
// evict.
func (t *twoFactorState) addLoginCeremony(c *waCeremony) (string, error) {
	id, err := tfNewID()
	if err != nil {
		return "", err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.loginCeremonies == nil {
		t.loginCeremonies = map[string]*waCeremony{}
	}
	now := t.clock()
	mine, oldestMine, oldest := 0, "", ""
	for k, v := range t.loginCeremonies {
		if now.Sub(v.created) > tfPendingTTL {
			delete(t.loginCeremonies, k)
			continue
		}
		if oldest == "" || v.created.Before(t.loginCeremonies[oldest].created) {
			oldest = k
		}
		if v.client == c.client {
			mine++
			if oldestMine == "" || v.created.Before(t.loginCeremonies[oldestMine].created) {
				oldestMine = k
			}
		}
	}
	switch {
	case mine >= pkLoginPerClient:
		delete(t.loginCeremonies, oldestMine)
	case len(t.loginCeremonies) >= pkLoginMax:
		delete(t.loginCeremonies, oldest)
	}
	c.created = now
	t.loginCeremonies[id] = c
	return id, nil
}

// takeLoginCeremony returns and forgets a passwordless challenge.
func (t *twoFactorState) takeLoginCeremony(id string) *waCeremony {
	t.mu.Lock()
	defer t.mu.Unlock()
	c := t.loginCeremonies[id]
	delete(t.loginCeremonies, id)
	if c == nil || t.clock().Sub(c.created) > tfPendingTTL {
		return nil
	}
	return c
}
