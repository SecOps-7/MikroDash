package server

// Trusted devices (#175, phase 5): "Trust this device for N days" on the
// second step.
//
// ── WHAT IS TRUSTED IS ONE BROWSER, FOR ONE ACCOUNT ────────────────────────
//
// Passing the second step with the box ticked sets `mikrodash_trust`, an
// HttpOnly cookie holding a random token; the database keeps its SHA-256 and
// the account it belongs to (db/trusted_devices.go). The next sign-in to THAT
// account from THAT browser still needs the password, and skips the code.
// A token for another account is ignored.
//
// ── THE INSTALL DECIDES HOW LONG, AND CAN SHORTEN IT AFTERWARDS ────────────
//
// `trustDays` in `twofactor_settings` (default 30; 0 turns trust off). A
// trust is good until the EARLIER of its own expiry and its creation plus the
// CURRENT setting, so lowering the setting shortens every trust already given
// and setting it to off ends them all at once.
//
// ── SameSite=Lax, NOT Strict ───────────────────────────────────────────────
//
// The single sign-on callback is a top-level cross-site GET, which a Strict
// cookie is not sent on; an SSO user with a local factor would never be
// recognised. Lax is sent on that navigation and on nothing cross-site that
// can change state.
//
// ── PATH /api, NOT /api/auth ───────────────────────────────────────────────
//
// It must reach the sign-in routes AND My Account's (/api/account/2fa), which
// marks "This browser" in the list and drops the cookie when its own device
// is revoked. A browser sends a cookie only under its Path, which httptest
// does not model; TestTheTrustCookieReachesEveryRouteThatReadsIt pins it.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mikrodash/internal/audit"
	"mikrodash/internal/db"
	"mikrodash/internal/websession"
)

const (
	tfTrustCookie      = "mikrodash_trust"
	tfTrustCookiePath  = "/api"
	tfTrustDaysKey     = "trustDays"
	tfTrustDaysDefault = 30
)

// tfTrustChoices are the lengths an administrator can pick; 0 is off.
var tfTrustChoices = []int{0, 7, 14, 30, 90}

func validTrustDays(n int) bool {
	for _, c := range tfTrustChoices {
		if c == n {
			return true
		}
	}
	return false
}

// trustDays is the install's setting. A value that cannot be read turns trust
// OFF: asking for a code when unsure is the safe failure.
func (s *Server) trustDays() int {
	if s.auditDB == nil {
		return 0
	}
	v, err := s.auditDB.TwoFactorSetting(tfTrustDaysKey)
	if err != nil {
		return 0
	}
	if v == "" {
		return tfTrustDaysDefault
	}
	n, err := strconv.Atoi(v)
	if err != nil || !validTrustDays(n) {
		return 0
	}
	return n
}

func trustHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

func trustCookieValue(r *http.Request) string {
	return websession.ParseCookieHeader(r.Header.Get("Cookie"))[tfTrustCookie]
}

func (s *Server) trustCookie(value string, maxAge int) string {
	c := tfTrustCookie + "=" + value + "; HttpOnly; SameSite=Lax; Path=" + tfTrustCookiePath +
		"; Max-Age=" + strconv.Itoa(max(maxAge, 0))
	if s.forceHTTPS {
		c += "; Secure"
	}
	return c
}

// trustedFor is the device this request's cookie names, if it is trusted for
// userID right now.
func (s *Server) trustedFor(r *http.Request, userID string) (db.TrustedDevice, bool) {
	days := s.trustDays()
	token := trustCookieValue(r)
	if days == 0 || token == "" || s.auditDB == nil {
		return db.TrustedDevice{}, false
	}
	t, ok, err := s.auditDB.TrustedDeviceByHash(trustHash(token))
	if err != nil || !ok || t.UserID != userID {
		return db.TrustedDevice{}, false
	}
	until := min(t.ExpiresAt, t.CreatedAt+int64(days)*24*int64(time.Hour/time.Millisecond))
	if s.tf.clock().UnixMilli() >= until {
		return db.TrustedDevice{}, false
	}
	return t, true
}

// skipSecondStep reports whether this browser is trusted for the account, and
// records the use. Every first step that would ask for a second asks this.
func (s *Server) skipSecondStep(r *http.Request, userID string) bool {
	t, ok := s.trustedFor(r, userID)
	if ok {
		_ = s.auditDB.TouchTrustedDevice(t.ID, s.tf.clock())
	}
	return ok
}

// trustThisBrowser remembers the browser that just passed the second step.
// A failure is logged and the sign-in goes on: trust is a convenience.
func (s *Server) trustThisBrowser(w http.ResponseWriter, r *http.Request, p *pendingSignIn) {
	days := s.trustDays()
	if days == 0 || s.auditDB == nil {
		return
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		log.Printf("[auth] trusted device: %v", err)
		return
	}
	id, err := tfNewID()
	if err != nil {
		log.Printf("[auth] trusted device: %v", err)
		return
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	now := s.tf.clock()
	label := uaLabel(r.UserAgent())
	if err := s.auditDB.AddTrustedDevice(db.TrustedDevice{ID: id, UserID: p.userID,
		TokenHash: trustHash(token), Label: label, IP: clientIPOf(r),
		CreatedAt: now.UnixMilli(), ExpiresAt: now.Add(time.Duration(days) * 24 * time.Hour).UnixMilli(),
	}); err != nil {
		log.Printf("[auth] trusted device: %v", err)
		return
	}
	w.Header().Add("Set-Cookie", s.trustCookie(token, days*24*3600))
	s.loginRecorder(r, p.username).Record(audit.Event{
		Action: "account.2fa.trust.add", TargetType: "user",
		TargetID: p.userID, TargetName: p.username,
		Extra: []audit.KV{{Key: "device", Value: label}, {Key: "days", Value: days}},
	})
}

// uaLabel names a browser for the list in My Account: "Firefox on Linux".
// Order matters, because most browsers' strings also name the ones they grew
// from.
func uaLabel(ua string) string {
	browser := "A browser"
	for _, b := range [][2]string{{"Edg/", "Edge"}, {"OPR/", "Opera"}, {"Firefox/", "Firefox"},
		{"Chrome/", "Chrome"}, {"Safari/", "Safari"}} {
		if strings.Contains(ua, b[0]) {
			browser = b[1]
			break
		}
	}
	for _, o := range [][2]string{{"Windows", "Windows"}, {"Android", "Android"}, {"iPhone", "iOS"},
		{"iPad", "iPadOS"}, {"CrOS", "ChromeOS"}, {"Mac OS X", "macOS"}, {"Linux", "Linux"}} {
		if strings.Contains(ua, o[0]) {
			return browser + " on " + o[1]
		}
	}
	return browser
}

// ── My Account: the list and the revoke ────────────────────────────────────

// trustedView is a device as My Account shows it.
type trustedView struct {
	db.TrustedDevice
	Current bool `json:"current"`
}

func (s *Server) trustedViews(r *http.Request, userID string) ([]trustedView, error) {
	rows, err := s.auditDB.TrustedDevicesFor(userID)
	if err != nil {
		return nil, err
	}
	mine := ""
	if token := trustCookieValue(r); token != "" {
		mine = trustHash(token)
	}
	now := s.tf.clock().UnixMilli()
	out := []trustedView{}
	for _, t := range rows {
		if t.ExpiresAt <= now {
			continue
		}
		out = append(out, trustedView{TrustedDevice: t, Current: mine != "" && t.TokenHash == mine})
	}
	return out, nil
}

// acctTrustRevoke forgets one trusted device, or all of them. No password:
// it only takes access away.
func (s *Server) acctTrustRevoke(w http.ResponseWriter, r *http.Request) {
	sess, u, ok := s.acctUser(w, r)
	if !ok {
		return
	}
	var body struct {
		ID  string `json:"id"`
		All bool   `json:"all"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
	var n int64
	var err error
	switch {
	case body.All:
		n, err = s.auditDB.DeleteTrustedDevicesFor(u.ID)
	case body.ID != "":
		var gone bool
		gone, err = s.auditDB.DeleteTrustedDevice(u.ID, body.ID)
		if gone {
			n = 1
		}
	default:
		writeJSONErr(w, http.StatusBadRequest, "Say which device, or all")
		return
	}
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	// This browser's own cookie goes too when its row did, so it does not
	// carry a token that names nothing.
	if _, still := s.trustedFor(r, u.ID); !still && trustCookieValue(r) != "" {
		w.Header().Add("Set-Cookie", s.trustCookie("", -1))
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "account.2fa.trust.revoke", TargetType: "user", TargetID: u.ID, TargetName: u.Username,
		Extra: []audit.KV{{Key: "devices", Value: n}},
	})
	writeJSON(w, map[string]any{"ok": true, "revoked": n})
}
