package server

// Two-factor sign-in, the administrator's half (#175, phase 3).
//
// ── "REQUIRE IT FOR EVERYONE" HAS NO GRACE PERIOD AND NO EXEMPTIONS ────────
//
// The operator's decisions 3 and 5. With the switch on, a person whose
// password is right but who has no second factor does not get a session: the
// sign-in is parked exactly as a second step is, and the only way forward is
// to set up an authenticator app there and then. The pending sign-in is the
// same object with `enrol` set, so its cookie, expiry, try count and lock are
// the second step's, and `completeSignIn` stays the one place a session is
// made. Somebody locked out is let back in by the host command
// (`mikrodash reset-2fa`), not by an exemption list.
//
// ── SINGLE SIGN-ON ──────────────────────────────────────────────────────────
//
// The identity provider handles the second factor (decision 1). A provider
// may be told which `amr` or `acr` values prove it did (`mfaClaims`); a token
// without one is refused. Locally:
//
//   - an SSO user who has set up a local factor is asked for it, as a
//     password user is;
//   - under "require", an SSO user with no local factor sets one up, UNLESS
//     their provider's claim check is configured - then the provider's
//     second factor is the one the requirement is met by.

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"mikrodash/internal/audit"
	"mikrodash/internal/db"
	"mikrodash/internal/oidc"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

// tfRequireKey is the install-wide switch in `twofactor_settings`.
const tfRequireKey = "require"

// twoFactorRequired reads the switch. An error is returned, never read as
// "off": a requirement a database blip could switch off is not one.
func (s *Server) twoFactorRequired() (bool, error) {
	if s.auditDB == nil {
		return false, nil
	}
	v, err := s.auditDB.TwoFactorSetting(tfRequireKey)
	if err != nil && strings.Contains(err.Error(), "no such table") {
		return false, nil
	}
	return v == "1", err
}

func (s *Server) registerTwoFactorAdmin(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/twofactor/policy", s.principalsGuard(s.tfPolicyGet))
	mux.HandleFunc("PUT /api/twofactor/policy", s.principalsGuard(s.tfPolicyPut))
	mux.HandleFunc("POST /api/users/{id}/2fa/reset", s.principalsGuard(s.tfAdminReset))
}

func (s *Server) tfPolicyGet(w http.ResponseWriter, _ *http.Request, _ *Session) {
	req, err := s.twoFactorRequired()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "require": req, "trustDays": s.trustDays(),
		"trustChoices": tfTrustChoices})
}

// tfPolicyPut changes either switch, or both: `require`, and `trustDays`
// (one of tfTrustChoices; 0 turns trusted devices off).
func (s *Server) tfPolicyPut(w http.ResponseWriter, r *http.Request, sess *Session) {
	var body struct {
		Require   *bool `json:"require"`
		TrustDays *int  `json:"trustDays"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil ||
		(body.Require == nil && body.TrustDays == nil) {
		writeJSONErr(w, http.StatusBadRequest, "Send require (true or false) or trustDays")
		return
	}
	if body.TrustDays != nil && !validTrustDays(*body.TrustDays) {
		writeJSONErr(w, http.StatusBadRequest, fmt.Sprintf("trustDays must be one of %v", tfTrustChoices))
		return
	}
	if body.Require != nil {
		v := "0"
		if *body.Require {
			v = "1"
		}
		if err := s.auditDB.SetTwoFactorSetting(tfRequireKey, v); err != nil {
			writeJSONErrFrom(w, http.StatusInternalServerError, err)
			return
		}
		log.Printf("[auth] two-factor sign-in required for everyone: %v", *body.Require)
		s.httpRecorder(r, sess).Record(audit.Event{
			Action: "settings.2fa.require", TargetType: "setting", TargetID: tfRequireKey,
			TargetName: "Require two-factor sign-in",
			Extra:      []audit.KV{{Key: "require", Value: *body.Require}},
		})
	}
	if body.TrustDays != nil {
		if err := s.auditDB.SetTwoFactorSetting(tfTrustDaysKey, strconv.Itoa(*body.TrustDays)); err != nil {
			writeJSONErrFrom(w, http.StatusInternalServerError, err)
			return
		}
		log.Printf("[auth] trusted devices: %d day(s)", *body.TrustDays)
		s.httpRecorder(r, sess).Record(audit.Event{
			Action: "settings.2fa.trustDays", TargetType: "setting", TargetID: tfTrustDaysKey,
			TargetName: "Trusted devices",
			Extra:      []audit.KV{{Key: "days", Value: *body.TrustDays}},
		})
	}
	s.tfPolicyGet(w, r, sess)
}

// tfAdminReset clears every second factor a user has and signs them out
// everywhere, except the administrator's own session when they reset
// themselves. It is the web half of `mikrodash reset-2fa`.
func (s *Server) tfAdminReset(w http.ResponseWriter, r *http.Request, sess *Session) {
	id := r.PathValue("id")
	u := s.publicUserByID(id)
	if u == nil {
		writeJSONErr(w, http.StatusNotFound, "No such user")
		return
	}
	name, _ := u["username"].(string)
	removed, err := s.auditDB.DeleteTwoFactor(id)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.tf.clearUser(id)
	own := websession.ParseCookieHeader(r.Header.Get("Cookie"))[websession.CookieName]
	revoked := len(s.sessions4Web.DeleteForUser(id, own))
	extra := []audit.KV{{Key: "sessionsRevoked", Value: revoked}}
	for _, t := range []string{"user_totp", "user_passkeys", "user_recovery_codes"} {
		if n := removed[t]; n > 0 {
			extra = append(extra, audit.KV{Key: t, Value: n})
		}
	}
	log.Printf("[auth] two-factor sign-in reset by an administrator - user=%q", logSafe(name))
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "users.2fa.reset", TargetType: "user", TargetID: id, TargetName: name,
		Extra: extra,
	})
	writeJSON(w, map[string]any{"ok": true, "revokedSessions": revoked})
}

// ── Set up at sign-in, under the requirement ───────────────────────────────

// enrolPending is the pending sign-in a set-up call answers, or nil after it
// has sent the restart.
func (s *Server) enrolPending(w http.ResponseWriter, r *http.Request) (string, *pendingSignIn) {
	id := tfCookieValue(r)
	p := s.tf.getPending(id)
	if p == nil || !p.enrol {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return "", nil
	}
	return id, p
}

// tfSetupBegin shows the QR code for a sign-in that must set up a factor.
func (s *Server) tfSetupBegin(w http.ResponseWriter, r *http.Request) {
	_, p := s.enrolPending(w, r)
	if p == nil {
		return
	}
	s.startTOTPEnrol(w, p.userID, p.username)
}

// tfSetupConfirm checks the first code, stores the factor, and finishes the
// sign-in with the first set of recovery codes. A wrong code counts as a try,
// exactly as one does in the second step.
func (s *Server) tfSetupConfirm(w http.ResponseWriter, r *http.Request) {
	id, p, ok := s.reserveOrRestart(w, r)
	if !ok {
		return
	}
	if !p.enrol {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	}
	var body struct {
		EnrolID string `json:"enrolId"`
		Code    string `json:"code"`
		Trust   bool   `json:"trust"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
	e := s.tf.getEnrol(body.EnrolID, p.userID)
	if e == nil {
		writeJSONErr(w, http.StatusBadRequest, "That set-up has expired. Please start again.")
		return
	}
	step, good := twofactor.Verify(e.secret, body.Code, s.tf.clock(), 0)
	if !good {
		s.tfFailed(w, r, id, p, "totp-setup")
		return
	}
	// ASKED AGAIN NOW THE BODY IS IN. The sign-in was reserved before the
	// body was read, so it may have been ended meanwhile (dropPendingFor), and
	// a factor stored for an ended sign-in would be the caller's on the
	// account.
	if !s.tf.stillPending(id, p) {
		s.tfRestart(w, http.StatusUnauthorized, "Your sign-in expired. Please sign in again.")
		return
	}
	if err := s.storeTOTP(p.userID, e.secret, step); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.tf.dropEnrol(body.EnrolID)
	codes, err := s.newRecoveryCodes(p.userID)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "account.2fa.totp.enable", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Note: "set up at sign-in: two-factor sign-in is required",
	})
	s.finishSecondStep(w, r, id, p, "totp-setup", body.Trust, map[string]any{"recoveryCodes": codes})
}

// ── Single sign-on ─────────────────────────────────────────────────────────

// normMFAClaims tidies the provider form's list: values split on commas or
// spaces, trimmed, de-duplicated, at most eight of at most 128 characters.
func normMFAClaims(in string) string {
	seen := map[string]bool{}
	out := []string{}
	for _, v := range strings.FieldsFunc(in, func(r rune) bool { return r == ',' || r == ' ' || r == '\t' }) {
		if v == "" || len(v) > 128 || seen[v] || len(out) == 8 {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return strings.Join(out, ",")
}

// mfaClaimMet reports whether an id token's `amr` (a list, RFC 8176) or `acr`
// (a string) carries one of the wanted values. Compared exactly: `amr` values
// are registered lowercase tokens, and an `acr` is often a URI.
func mfaClaimMet(claims map[string]any, want string) bool {
	wants := map[string]bool{}
	for _, v := range strings.Split(want, ",") {
		if v != "" {
			wants[v] = true
		}
	}
	if acr, ok := claims["acr"].(string); ok && wants[acr] {
		return true
	}
	switch amr := claims["amr"].(type) {
	case []any:
		for _, v := range amr {
			if s, ok := v.(string); ok && wants[s] {
				return true
			}
		}
	case string:
		return wants[amr]
	}
	return false
}

// errNoMFAClaim is the refusal for a token without the claim.
func errNoMFAClaim(want string) error {
	return &oidc.Err{Code: oidc.CodeDenied,
		Detail: fmt.Sprintf("the id token's amr/acr shows none of %q, which this provider requires", want)}
}

// ssoSecondStep parks an SSO sign-in that needs a local second step, and
// sends the browser to the login page to answer it. False means sign in now.
func (s *Server) ssoSecondStep(w http.ResponseWriter, r *http.Request, row db.SSOProvider,
	userID, username, role, next, subject string) bool {
	methods, err := s.secondFactorsFor(userID)
	if err != nil {
		s.ssoFail(w, r, username, err, subject)
		return true
	}
	// A browser trusted for this account skips the local step (phase 5).
	if len(methods) > 0 && s.skipSecondStep(r, userID) {
		return false
	}
	enrol := false
	if len(methods) == 0 {
		if row.MFAClaims != "" {
			return false
		}
		req, err := s.twoFactorRequired()
		if err != nil {
			s.ssoFail(w, r, username, err, subject)
			return true
		}
		if !req {
			return false
		}
		enrol = true
	}
	if left := s.tf.lockedFor(userID); left > 0 {
		s.ssoFail(w, r, username, &oidc.Err{Code: oidc.CodeDenied,
			Detail: "the account's second step is locked: " + lockMessage(left)}, subject)
		return true
	}
	if _, err := s.beginSecondStep(w, r, &pendingSignIn{userID: userID, username: username,
		role: role, via: "sso", provider: row.Name, enrol: enrol}); err != nil {
		s.ssoFail(w, r, username, err, subject)
		return true
	}
	http.Redirect(w, r, "/login?second=1&next="+url.QueryEscape(next), http.StatusFound)
	return true
}
