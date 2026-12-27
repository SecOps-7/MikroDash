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
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"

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
	// waRP and waSession are a passkey challenge asked for this sign-in, and
	// the host it was asked on (twofactor_passkey.go).
	waRP      string
	waSession *webauthn.SessionData
	// enrol marks a sign-in with no factor under "require it for everyone":
	// its only way forward is to set one up (twofactor_admin.go).
	enrol bool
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
	// ceremonies are passkeys being added from My Account.
	ceremonies map[string]*waCeremony
	// loginCeremonies are passwordless challenges (passkey_login.go), kept
	// apart so anonymous callers can never crowd out My Account's.
	loginCeremonies map[string]*waCeremony
	fails           map[string][]time.Time
	locked          map[string]time.Time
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

// dropPendingFor ends every sign-in a user has waiting at the two-factor step,
// with their sessions (GHSA-m7h4-2wp4-782v). A rename or a delete is refused
// at completeSignIn anyway, but one parked at enrolment needs no second
// factor to finish, so after a password reset the old password would still
// complete it.
func (t *twoFactorState) dropPendingFor(userID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, p := range t.pending {
		if p.userID == userID {
			delete(t.pending, k)
		}
	}
	// And the factors they were adding: an authenticator or a passkey being set
	// up, at sign-in or from My Account. Each finish reads its body before it
	// takes these, so a request stalled across the reset finds nothing left.
	for k, e := range t.enrol {
		if e.userID == userID {
			delete(t.enrol, k)
		}
	}
	for k, c := range t.ceremonies {
		if c.userID == userID {
			delete(t.ceremonies, k)
		}
	}
}

// stillPending reports whether `p` is still the sign-in held under `id`. The
// second-step handlers reserve a sign-in BEFORE reading the request body, so
// a caller can stall the body across a password reset; this is asked again
// once the body is in, before anything is stored.
func (t *twoFactorState) stillPending(id string, p *pendingSignIn) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return p != nil && t.pending[id] == p
}

// takePending removes the sign-in under `id` and reports whether it was still
// `p`: consuming it and checking it are one step, so a sign-in dropped while
// its second step was in flight cannot be turned into a session.
func (t *twoFactorState) takePending(id string, p *pendingSignIn) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if p == nil || t.pending[id] != p {
		return false
	}
	delete(t.pending, id)
	return true
}

func (t *twoFactorState) dropPending(id string) {
	t.mu.Lock()
	delete(t.pending, id)
	t.mu.Unlock()
}

// ── AN ATTEMPT IS COUNTED BEFORE ITS CODE IS CHECKED ───────────────────────
//
// Both limits, five tries per pending sign-in and ten failures per account in
// fifteen minutes, are claimed under the mutex by reserveAttempt, before the
// code is looked at. Counting afterwards let requests sent in parallel all pass
// the check before any of them was counted, and so try far more codes than the
// limits allow. A reserved attempt that turns out wrong stays counted
// (failAttempt then decides the lock); a right one clears the account's count.

type attemptVerdict int

const (
	attemptOK attemptVerdict = iota
	attemptGone
	attemptLocked
	attemptUsedUp
)

// reserveAttempt claims one try for a pending sign-in, or says why it cannot.
func (t *twoFactorState) reserveAttempt(id string) (*pendingSignIn, time.Duration, attemptVerdict) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.clock()
	p := t.pending[id]
	if id == "" || p == nil || now.Sub(p.created) > tfPendingTTL {
		delete(t.pending, id)
		return nil, 0, attemptGone
	}
	if until, ok := t.locked[p.userID]; ok {
		if left := until.Sub(now); left > 0 {
			delete(t.pending, id)
			return p, left, attemptLocked
		}
		delete(t.locked, p.userID)
	}
	if p.tries >= tfPendingTries {
		delete(t.pending, id)
		return p, 0, attemptUsedUp
	}
	if t.fails == nil {
		t.fails = map[string][]time.Time{}
	}
	kept := []time.Time{}
	for _, at := range t.fails[p.userID] {
		if now.Sub(at) <= tfLockWindow {
			kept = append(kept, at)
		}
	}
	if len(kept) >= tfLockFailures {
		// The limit is reached by attempts still in flight: refused as a lock
		// would be, without setting one, since none of them has failed yet.
		t.fails[p.userID] = kept
		return p, tfLockFor, attemptLocked
	}
	p.tries++
	t.fails[p.userID] = append(kept, now)
	return p, 0, attemptOK
}

// failAttempt settles a reserved attempt that was wrong: whether it locks the
// account, and whether it used up the pending sign-in.
func (t *twoFactorState) failAttempt(id string, p *pendingSignIn) (locked, usedUp bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.clock()
	n := 0
	for _, at := range t.fails[p.userID] {
		if now.Sub(at) <= tfLockWindow {
			n++
		}
	}
	if n >= tfLockFailures {
		if t.locked == nil {
			t.locked = map[string]time.Time{}
		}
		if _, already := t.locked[p.userID]; !already {
			t.locked[p.userID] = now.Add(tfLockFor)
			locked = true
		}
		delete(t.fails, p.userID)
		delete(t.pending, id)
		return locked, true
	}
	if p.tries >= tfPendingTries {
		delete(t.pending, id)
		return false, true
	}
	return false, false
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
	if st.Passkeys > 0 {
		methods = append(methods, "passkey")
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
	// THE NAME IS THE ACCOUNT'S OWN (GHSA-hf23-mcvf-jmm9). A session is
	// authorised by its username, so one minted for an id under any other
	// name is that other account's session. Checked here, the one place a
	// session is made, so no sign-in path can hand over a name it was told.
	if userID == "" || s.usernameForID(userID) != username {
		return errors.New("sign-in: the session's name is not its account's")
	}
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
	mux.HandleFunc("POST /api/auth/2fa/passkey/begin", limit(s.tfPasskeyBegin))
	mux.HandleFunc("POST /api/auth/2fa/passkey/finish", limit(s.tfPasskeyFinish))
	mux.HandleFunc("POST /api/auth/2fa/setup/begin", limit(s.tfSetupBegin))
	mux.HandleFunc("POST /api/auth/2fa/setup/confirm", limit(s.tfSetupConfirm))
	s.registerTwoFactorAccount(mux)
	s.registerTwoFactorAdmin(mux)
	s.registerPasskeyLogin(mux)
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
		"username": p.username, "setup": p.enrol, "trustDays": s.trustDays()})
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
	id, p, ok := s.reserveOrRestart(w, r)
	if !ok {
		return
	}
	var body struct {
		Code  string `json:"code"`
		Trust bool   `json:"trust"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)

	method, good, err := s.checkSecondFactor(r, p, body.Code)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	if !good {
		s.tfFailed(w, r, id, p, method)
		return
	}
	s.finishSecondStep(w, r, id, p, method, body.Trust, nil)
}

// reserveOrRestart claims one attempt on the pending sign-in, or sends the
// restart that says why it cannot. Every answer to a pending sign-in starts
// here, so each is counted before it is checked.
func (s *Server) reserveOrRestart(w http.ResponseWriter, r *http.Request) (string, *pendingSignIn, bool) {
	id := tfCookieValue(r)
	p, left, verdict := s.tf.reserveAttempt(id)
	switch verdict {
	case attemptGone:
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return "", nil, false
	case attemptLocked:
		s.tfRestart(w, http.StatusTooManyRequests, lockMessage(left))
		return "", nil, false
	case attemptUsedUp:
		s.tfRestart(w, http.StatusUnauthorized, "Too many wrong codes. Please sign in again.")
		return "", nil, false
	}
	return id, p, true
}

// tfFailed records a wrong answer, whose attempt reserveAttempt already
// counted, and says what happens next.
func (s *Server) tfFailed(w http.ResponseWriter, r *http.Request, id string,
	p *pendingSignIn, method string) {
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "auth.2fa", Outcome: "denied", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Extra: []audit.KV{{Key: "method", Value: method}},
	})
	locked, usedUp := s.tf.failAttempt(id, p)
	if locked {
		s.secondStepLocked(r, p)
		s.tfRestart(w, http.StatusTooManyRequests, lockMessage(tfLockFor))
		return
	}
	if usedUp {
		s.tfRestart(w, http.StatusUnauthorized, "Too many wrong codes. Please sign in again.")
		return
	}
	writeJSONErr(w, http.StatusUnauthorized, "That code is not right.")
}

// finishSecondStep turns a pending sign-in into a session. `trust` remembers
// this browser (twofactor_trust.go); `more` is added to the answer (the
// recovery codes of a factor set up at sign-in).
func (s *Server) finishSecondStep(w http.ResponseWriter, r *http.Request, id string,
	p *pendingSignIn, method string, trust bool, more map[string]any) {
	// TAKEN, NOT DROPPED: a sign-in ended while this request was in flight (a
	// password reset, a delete, a rename) is not turned into a session.
	if !s.tf.takePending(id, p) {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	}
	// The account's count of wrong codes starts again after a right one.
	s.tf.clearUser(p.userID)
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
	if trust {
		s.trustThisBrowser(w, r, p)
	}
	log.Printf("[auth] second step passed - user=%q method=%s", logSafe(p.username), method)
	out := map[string]any{"ok": true, "role": p.role, "username": p.username}
	for k, v := range more {
		out[k] = v
	}
	writeJSON(w, out)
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
	s.dispatchSecurity("auth_lockout", p.userID, "Two-factor sign-in locked",
		fmt.Sprintf("%s entered %d wrong codes within %d minutes, from %s. Their second step is locked for %d minutes.",
			p.username, tfLockFailures, int(tfLockWindow/time.Minute), clientIPOf(r),
			int(tfLockFor/time.Minute)))
}
