package server

// Two-factor sign-in (#175): the second step of signing in.
//
// ── A CORRECT PASSWORD NO LONGER MAKES A SESSION ON ITS OWN ────────────────
//
// For a user with a second factor, `POST /api/auth/login` stops at a PENDING
// SIGN-IN: an in-memory record bound to the user, five minutes long, single
// use, named by an HttpOnly cookie scoped to `/api/auth/2fa`. Only a right
// code turns it into a session. A user with no second factor signs in exactly
// as before, so nobody who has not set one up sees any change.
//
// ── ONE FUNCTION MAKES SESSIONS ────────────────────────────────────────────
//
// `completeSignIn` is the only caller of `sessions4Web.Create`, and
// internal/verify holds it there (TestOnlyCompleteSignInMakesASession). A new
// way in that called Create itself would skip the second step without any test
// noticing, because every test of the new path would sign in fine.
//
// ── THE COOKIE IS NOT THE SESSION COOKIE ───────────────────────────────────
//
// `mikrodash_2fa` is a different name, read by a different store, and
// `Auth.Validate` never looks at it. A pending sign-in cannot open a page, a
// WebSocket or an API route; it can only finish itself or be thrown away.
//
// ── THE LIMITS ─────────────────────────────────────────────────────────────
//
// Ten requests a minute per client on every second-step route, like the
// password. Five wrong codes end a pending sign-in, so a six-digit guess gets
// five tries per correct password. Ten failures for one user inside fifteen
// minutes lock that user's second step for fifteen minutes, which is audited
// and sent to the notification channels that ask for it. The lock is only
// ever reported AFTER a correct password, so it says nothing to a stranger.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"sync"
	"time"

	"mikrodash/internal/audit"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

const (
	tfCookieName = "mikrodash_2fa"
	// Scoped, so the pending id goes only to the routes that can use it.
	tfCookiePath = "/api/auth/2fa"
	tfPendingTTL = 5 * time.Minute
	// tfPendingTries is how many wrong codes one pending sign-in survives.
	tfPendingTries = 5
	// tfLockFailures inside tfLockWindow lock a user's second step.
	tfLockFailures = 10
	tfLockWindow   = 15 * time.Minute
	tfLockFor      = 15 * time.Minute
	// tfEnrolTTL is how long a shown, unconfirmed secret is held.
	tfEnrolTTL = 10 * time.Minute
)

// pendingSignIn is a sign-in whose first step passed.
type pendingSignIn struct {
	userID, username, role string
	// via is how the first step was passed: "password" or "sso".
	via      string
	provider string
	created  time.Time
	tries    int
}

// tfEnrolment is a secret shown to a person and not yet confirmed. It is not
// stored until a code from it verifies: a secret saved first would lock out
// anyone whose scan failed.
type tfEnrolment struct {
	userID  string
	secret  []byte
	created time.Time
}

// twoFactorState is the runtime half: pending sign-ins, enrolments in
// progress, and the per-user failure counts. Zero-valued is usable, like
// ssoState, and none of it survives a restart, which is what a restart already
// does to every session.
type twoFactorState struct {
	mu      sync.Mutex
	pending map[string]*pendingSignIn
	enrol   map[string]*tfEnrolment
	fails   map[string][]time.Time
	locked  map[string]time.Time
	// now is the clock; nil means time.Now. A test moves it.
	now func() time.Time
}

func (t *twoFactorState) clock() time.Time {
	if t.now != nil {
		return t.now()
	}
	return time.Now()
}

// tfNewID is a random 32-byte id, as a session token is. An error, never a
// weaker id.
func tfNewID() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func (t *twoFactorState) addPending(p *pendingSignIn) (string, error) {
	id, err := tfNewID()
	if err != nil {
		return "", err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.pending == nil {
		t.pending = map[string]*pendingSignIn{}
	}
	now := t.clock()
	// Expired ones go on every add, so the map cannot grow without bound from
	// passwords typed and abandoned.
	for k, v := range t.pending {
		if now.Sub(v.created) > tfPendingTTL {
			delete(t.pending, k)
		}
	}
	p.created = now
	t.pending[id] = p
	return id, nil
}

// getPending returns a live pending sign-in, or nil.
func (t *twoFactorState) getPending(id string) *pendingSignIn {
	if id == "" {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	p := t.pending[id]
	if p == nil {
		return nil
	}
	if t.clock().Sub(p.created) > tfPendingTTL {
		delete(t.pending, id)
		return nil
	}
	return p
}

func (t *twoFactorState) dropPending(id string) {
	t.mu.Lock()
	delete(t.pending, id)
	t.mu.Unlock()
}

// failPending counts one wrong code and reports whether the sign-in is used up.
func (t *twoFactorState) failPending(id string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	p := t.pending[id]
	if p == nil {
		return true
	}
	p.tries++
	if p.tries >= tfPendingTries {
		delete(t.pending, id)
		return true
	}
	return false
}

// recordFailure counts a wrong code against a user and reports whether it is
// the one that locks them.
func (t *twoFactorState) recordFailure(userID string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.fails == nil {
		t.fails = map[string][]time.Time{}
	}
	if t.locked == nil {
		t.locked = map[string]time.Time{}
	}
	now := t.clock()
	kept := []time.Time{}
	for _, at := range t.fails[userID] {
		if now.Sub(at) <= tfLockWindow {
			kept = append(kept, at)
		}
	}
	kept = append(kept, now)
	t.fails[userID] = kept
	if len(kept) >= tfLockFailures {
		t.locked[userID] = now.Add(tfLockFor)
		delete(t.fails, userID)
		return true
	}
	return false
}

// lockedFor is how long a user's second step stays locked; zero when it is not.
func (t *twoFactorState) lockedFor(userID string) time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	until, ok := t.locked[userID]
	if !ok {
		return 0
	}
	left := until.Sub(t.clock())
	if left <= 0 {
		delete(t.locked, userID)
		return 0
	}
	return left
}

// clearUser forgets a user's failures and lock: a right code, or an
// administrator's reset.
func (t *twoFactorState) clearUser(userID string) {
	t.mu.Lock()
	delete(t.fails, userID)
	delete(t.locked, userID)
	t.mu.Unlock()
}

func (t *twoFactorState) addEnrol(userID string, secret []byte) (string, error) {
	id, err := tfNewID()
	if err != nil {
		return "", err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.enrol == nil {
		t.enrol = map[string]*tfEnrolment{}
	}
	now := t.clock()
	for k, v := range t.enrol {
		if now.Sub(v.created) > tfEnrolTTL || v.userID == userID {
			delete(t.enrol, k)
		}
	}
	t.enrol[id] = &tfEnrolment{userID: userID, secret: secret, created: now}
	return id, nil
}

// getEnrol returns an enrolment that belongs to this user, or nil. Another
// user's id is the same answer as an unknown one.
func (t *twoFactorState) getEnrol(id, userID string) *tfEnrolment {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.enrol[id]
	if e == nil || e.userID != userID || t.clock().Sub(e.created) > tfEnrolTTL {
		return nil
	}
	return e
}

func (t *twoFactorState) dropEnrol(id string) {
	t.mu.Lock()
	delete(t.enrol, id)
	t.mu.Unlock()
}

// tfCookie builds the pending sign-in cookie. maxAge < 0 clears it.
func (s *Server) tfCookie(value string, maxAge int) string {
	c := tfCookieName + "=" + value + "; HttpOnly; SameSite=Strict; Path=" + tfCookiePath +
		"; Max-Age=" + strconv.Itoa(max(maxAge, 0))
	if s.forceHTTPS {
		c += "; Secure"
	}
	return c
}

func tfCookieValue(r *http.Request) string {
	return websession.ParseCookieHeader(r.Header.Get("Cookie"))[tfCookieName]
}

// secondFactorsFor lists the second-step methods a user can answer with, empty
// when they have none. An error is a database failure, and the caller refuses
// the sign-in rather than skipping the step: a second factor that a database
// blip could switch off is not a second factor.
func (s *Server) secondFactorsFor(userID string) ([]string, error) {
	if s.auditDB == nil {
		return nil, nil
	}
	st, err := s.auditDB.TwoFactorStatusFor(userID)
	if err != nil {
		return nil, err
	}
	methods := []string{}
	if st.TOTP {
		methods = append(methods, "totp")
	}
	if st.Any() && st.RecoveryLeft > 0 {
		methods = append(methods, "recovery")
	}
	return methods, nil
}

// completeSignIn mints the session. THE ONLY CALLER OF sessions4Web.Create;
// see the file header. `ev` is the audit row the sign-in records.
//
// An error is a failed random read, and the caller answers it as a failure:
// never a weaker token.
func (s *Server) completeSignIn(w http.ResponseWriter, r *http.Request,
	userID, username, role string, ev audit.Event) error {
	sess, err := s.sessions4Web.Create(userID, username, role, s.sessionTimeout(), nil)
	if err != nil {
		return err
	}
	w.Header().Add("Set-Cookie",
		s.sessions4Web.BuildCookieHeader(sess.Token, sess.ExpiresAt, s.forceHTTPS))
	s.tf.clearUser(userID)
	s.loginRecorder(r, username).Record(ev)
	return nil
}

// beginSecondStep parks a sign-in whose first step passed and sets its cookie.
func (s *Server) beginSecondStep(w http.ResponseWriter, r *http.Request,
	p *pendingSignIn) (string, error) {
	id, err := s.tf.addPending(p)
	if err != nil {
		return "", err
	}
	w.Header().Add("Set-Cookie", s.tfCookie(id, int(tfPendingTTL/time.Second)))
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "auth.2fa.challenge", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Extra: []audit.KV{{Key: "via", Value: p.via}},
		Note:  "first step passed; second factor asked",
	})
	return id, nil
}

func (s *Server) registerTwoFactor(mux *http.ServeMux) {
	// Its own limiter, the password's rate: ten a minute per client.
	limit := newRateLimiter(10, time.Minute).limit
	mux.HandleFunc("GET /api/auth/2fa/state", s.tfState)
	mux.HandleFunc("POST /api/auth/2fa/verify", limit(s.tfVerify))
	mux.HandleFunc("POST /api/auth/2fa/cancel", s.tfCancel)
	s.registerTwoFactorAccount(mux)
}

// tfState tells the login page whether a second step is waiting, and how it
// may be answered. It says nothing to a browser with no pending sign-in.
func (s *Server) tfState(w http.ResponseWriter, r *http.Request) {
	p := s.tf.getPending(tfCookieValue(r))
	if p == nil {
		writeJSON(w, map[string]any{"ok": true, "pending": false})
		return
	}
	methods, err := s.secondFactorsFor(p.userID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "pending": true, "methods": methods,
		"username": p.username})
}

// tfCancel throws a pending sign-in away: the "Back" link.
func (s *Server) tfCancel(w http.ResponseWriter, r *http.Request) {
	s.tf.dropPending(tfCookieValue(r))
	w.Header().Add("Set-Cookie", s.tfCookie("", -1))
	writeJSON(w, map[string]any{"ok": true})
}

// tfRestart is the answer that sends the login page back to the password.
func (s *Server) tfRestart(w http.ResponseWriter, status int, msg string) {
	w.Header().Add("Set-Cookie", s.tfCookie("", -1))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": msg, "restart": true})
}

func lockMessage(left time.Duration) string {
	mins := int((left + time.Minute - 1) / time.Minute)
	return fmt.Sprintf("Too many wrong codes. Try again in %d minute(s).", max(mins, 1))
}

// tfVerify answers the second step with an authenticator code or a recovery
// code, and on success makes the session.
func (s *Server) tfVerify(w http.ResponseWriter, r *http.Request) {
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
	var body struct {
		Code string `json:"code"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)

	method, ok, err := s.checkSecondFactor(r, p, body.Code)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !ok {
		s.tfFailed(w, r, id, p, method)
		return
	}
	s.finishSecondStep(w, r, id, p, method)
}

// tfFailed counts a wrong answer: against the pending sign-in, and against the
// user, whose tenth failure locks the second step.
func (s *Server) tfFailed(w http.ResponseWriter, r *http.Request, id string,
	p *pendingSignIn, method string) {
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "auth.2fa", Outcome: "denied", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Extra: []audit.KV{{Key: "method", Value: method}},
	})
	if s.tf.recordFailure(p.userID) {
		s.tf.dropPending(id)
		s.secondStepLocked(r, p)
		s.tfRestart(w, http.StatusTooManyRequests, lockMessage(tfLockFor))
		return
	}
	if s.tf.failPending(id) {
		s.tfRestart(w, http.StatusUnauthorized, "Too many wrong codes. Please sign in again.")
		return
	}
	writeJSONErr(w, http.StatusUnauthorized, "That code is not right.")
}

// finishSecondStep turns a pending sign-in into a session.
func (s *Server) finishSecondStep(w http.ResponseWriter, r *http.Request, id string,
	p *pendingSignIn, method string) {
	s.tf.dropPending(id)
	w.Header().Add("Set-Cookie", s.tfCookie("", -1))
	action := "auth.login"
	extra := []audit.KV{{Key: "secondFactor", Value: method}}
	if p.via == "sso" {
		action = "auth.sso"
		extra = append(extra, audit.KV{Key: "provider", Value: p.provider})
	}
	if err := s.completeSignIn(w, r, p.userID, p.username, p.role, audit.Event{
		Action: action, Outcome: "ok", TargetType: "user",
		TargetID: p.userID, TargetName: p.username, Extra: extra,
	}); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	log.Printf("[auth] second step passed - user=%q method=%s", logSafe(p.username), method)
	writeJSON(w, map[string]any{"ok": true, "role": p.role, "username": p.username})
}

// checkSecondFactor checks a typed code: a recovery code by its shape, an
// authenticator code otherwise. `method` names which was tried, for the audit.
func (s *Server) checkSecondFactor(r *http.Request, p *pendingSignIn, code string) (string, bool, error) {
	userID := p.userID
	if s.auditDB == nil {
		return "", false, nil
	}
	if twofactor.LooksLikeRecovery(code) {
		used, err := s.auditDB.UseRecoveryCode(userID, twofactor.HashRecovery(code), clientIPOf(r))
		if err != nil || !used {
			return "recovery", false, err
		}
		left, _ := s.auditDB.RecoveryCodesLeft(userID)
		s.loginRecorder(r, p.username).Record(audit.Event{
			Action: "auth.2fa.recovery.used", TargetType: "user", TargetID: userID,
			TargetName: p.username,
			Extra:      []audit.KV{{Key: "left", Value: left}},
		})
		return "recovery", true, nil
	}
	row, has, err := s.auditDB.TOTPFor(userID)
	if err != nil || !has {
		return "totp", false, err
	}
	secret, err := s.openTOTPSecret(row.SecretEnc)
	if err != nil {
		return "totp", false, err
	}
	step, ok := twofactor.Verify(secret, code, s.tf.clock(), row.LastStep)
	if !ok {
		return "totp", false, nil
	}
	if cur := twofactor.StepAt(s.tf.clock()); step != cur {
		log.Printf("[auth] an authenticator code matched one step off now - is the host clock right?")
	}
	advanced, err := s.auditDB.AdvanceTOTPStep(userID, step)
	return "totp", advanced, err
}

// openTOTPSecret unseals a stored secret.
func (s *Server) openTOTPSecret(enc string) ([]byte, error) {
	if s.store == nil {
		return nil, fmt.Errorf("no settings store to unseal with")
	}
	b32, err := s.store.Decrypt(enc)
	if err != nil {
		return nil, err
	}
	return twofactor.DecodeSecret(b32)
}

// secondStepLocked records a lock and tells the channels that asked.
func (s *Server) secondStepLocked(r *http.Request, p *pendingSignIn) {
	log.Printf("[auth] second step locked - user=%q for %s", logSafe(p.username), tfLockFor)
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "auth.2fa.locked", Outcome: "denied", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Note: fmt.Sprintf("%d wrong codes in %s; locked for %s",
			tfLockFailures, tfLockWindow, tfLockFor),
	})
	s.dispatchSecurity("auth_lockout", "Two-factor sign-in locked",
		fmt.Sprintf("%s entered %d wrong codes within %d minutes, from %s. Their second step is locked for %d minutes.",
			p.username, tfLockFailures, int(tfLockWindow/time.Minute), clientIPOf(r),
			int(tfLockFor/time.Minute)))
}
