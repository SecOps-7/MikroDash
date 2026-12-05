package server

// Two-factor sign-in (#175), driven through the REAL mux with a real database
// and the app's own password hashing. Codes are computed from the secret the
// enrolment hands back, exactly as an authenticator app would.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"mikrodash/internal/db"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

const tfPassword = "correct-horse-battery-staple"

type tfHarness struct {
	t   *testing.T
	srv *Server
	h   http.Handler
	db  *db.DB
	now time.Time
	// n gives each request its own client address, so the per-client rate
	// limiters (not what these tests are about) never answer for them.
	n int
	// host is the Host header every request carries; empty keeps httptest's.
	host string
}

func newTFHarness(t *testing.T) *tfHarness {
	t.Helper()
	st := authFixture(t, tfPassword)
	d, err := db.Open(st.Dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	srv, err := New(st, Options{WebDir: t.TempDir(), AuditDB: d})
	if err != nil {
		t.Fatal(err)
	}
	th := &tfHarness{t: t, srv: srv, h: srv.Handler(), db: d, now: time.Now()}
	srv.tf.now = func() time.Time { return th.now }
	return th
}

// do sends a request with the given cookies and returns the recorder.
func (th *tfHarness) do(method, path, body string, cookies ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	th.n++
	req.RemoteAddr = fmt.Sprintf("198.51.100.%d:40000", th.n%250+1)
	if th.host != "" {
		req.Host = th.host
	}
	if len(cookies) > 0 {
		req.Header.Set("Cookie", strings.Join(cookies, "; "))
	}
	rec := httptest.NewRecorder()
	th.h.ServeHTTP(rec, req)
	return rec
}

// cookieFrom returns `name=value` from a response, or "".
func cookieFrom(rec *httptest.ResponseRecorder, name string) string {
	for _, c := range rec.Result().Cookies() {
		if c.Name == name && c.Value != "" {
			return c.Name + "=" + c.Value
		}
	}
	return ""
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("body %q: %v", rec.Body.String(), err)
	}
	return out
}

// signIn signs in with the password only; the user must have no factor.
func (th *tfHarness) signIn() string {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/login",
		`{"username":"someone","password":"`+tfPassword+`"}`)
	sid := cookieFrom(rec, websession.CookieName)
	if sid == "" {
		th.t.Fatalf("no session from a password sign-in: %d %s", rec.Code, rec.Body)
	}
	return sid
}

// enrol sets up an authenticator for the user and returns its secret and the
// recovery codes shown.
func (th *tfHarness) enrol(sid string) ([]byte, []string) {
	th.t.Helper()
	rec := th.do("POST", "/api/account/2fa/totp/begin", `{"password":"`+tfPassword+`"}`, sid)
	if rec.Code != 200 {
		th.t.Fatalf("begin: %d %s", rec.Code, rec.Body)
	}
	b := decode(th.t, rec)
	if !strings.HasPrefix(b["qr"].(string), "data:image/png;base64,") {
		th.t.Fatalf("no QR image in %v", b["qr"])
	}
	secret, err := twofactor.DecodeSecret(strings.ReplaceAll(b["key"].(string), " ", ""))
	if err != nil {
		th.t.Fatal(err)
	}
	code := twofactor.CodeAt(secret, twofactor.StepAt(th.now))
	rec = th.do("POST", "/api/account/2fa/totp/confirm",
		`{"enrolId":"`+b["enrolId"].(string)+`","code":"`+code+`"}`, sid)
	if rec.Code != 200 {
		th.t.Fatalf("confirm: %d %s", rec.Code, rec.Body)
	}
	var codes []string
	for _, c := range decode(th.t, rec)["recoveryCodes"].([]any) {
		codes = append(codes, c.(string))
	}
	return secret, codes
}

// password passes the first step and returns the pending cookie.
func (th *tfHarness) password() string {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"`+tfPassword+`"}`)
	if sid := cookieFrom(rec, websession.CookieName); sid != "" {
		th.t.Fatalf("a password alone made a session for a user with a second factor")
	}
	b := decode(th.t, rec)
	if b["second"] != true {
		th.t.Fatalf("no second step asked: %d %v", rec.Code, b)
	}
	pc := cookieFrom(rec, tfCookieName)
	if pc == "" {
		th.t.Fatal("no pending cookie")
	}
	return pc
}

func (th *tfHarness) verify(pending, code string) *httptest.ResponseRecorder {
	return th.do("POST", "/api/auth/2fa/verify", `{"code":"`+code+`"}`, pending)
}

func TestAPasswordAloneNoLongerSignsInAUserWithASecondFactor(t *testing.T) {
	th := newTFHarness(t)
	secret, codes := th.enrol(th.signIn())
	if len(codes) != twofactor.RecoveryCount {
		t.Fatalf("%d recovery codes shown", len(codes))
	}

	pending := th.password()
	// The pending cookie is not a session: nothing authenticated answers it.
	if rec := th.do("GET", "/api/account/2fa", "", pending); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a pending sign-in opened an account route: %d", rec.Code)
	}
	if rec := th.verify(pending, "000000"); rec.Code != http.StatusUnauthorized ||
		cookieFrom(rec, websession.CookieName) != "" {
		t.Fatalf("a wrong code: %d, session=%q", rec.Code, cookieFrom(rec, websession.CookieName))
	}

	th.now = th.now.Add(twofactor.Step)
	code := twofactor.CodeAt(secret, twofactor.StepAt(th.now))
	rec := th.verify(pending, code)
	if rec.Code != 200 || cookieFrom(rec, websession.CookieName) == "" {
		t.Fatalf("a right code did not sign in: %d %s", rec.Code, rec.Body)
	}

	// THE SAME CODE AGAIN, on a fresh sign-in inside its thirty seconds: a
	// replay, refused although the arithmetic says it is right.
	again := th.password()
	if rec := th.verify(again, code); rec.Code == 200 {
		t.Fatal("a used code signed in a second time")
	}
}

func TestARecoveryCodeSignsInOnce(t *testing.T) {
	th := newTFHarness(t)
	_, codes := th.enrol(th.signIn())
	pending := th.password()
	if rec := th.verify(pending, strings.ToUpper(codes[3])); rec.Code != 200 {
		t.Fatalf("a recovery code was refused: %d %s", rec.Code, rec.Body)
	}
	if left, _ := th.db.RecoveryCodesLeft("u-1"); left != twofactor.RecoveryCount-1 {
		t.Errorf("%d codes left", left)
	}
	if rec := th.verify(th.password(), codes[3]); rec.Code == 200 {
		t.Fatal("a spent recovery code signed in again")
	}
}

func TestFiveWrongCodesEndAPendingSignIn(t *testing.T) {
	th := newTFHarness(t)
	secret, _ := th.enrol(th.signIn())
	pending := th.password()
	for i := 1; i < tfPendingTries; i++ {
		if rec := th.verify(pending, "000000"); decode(t, rec)["restart"] == true {
			t.Fatalf("restart after %d wrong codes", i)
		}
	}
	rec := th.verify(pending, "000000")
	if decode(t, rec)["restart"] != true {
		t.Fatalf("still alive after %d wrong codes: %s", tfPendingTries, rec.Body)
	}
	th.now = th.now.Add(twofactor.Step)
	right := twofactor.CodeAt(secret, twofactor.StepAt(th.now))
	if rec := th.verify(pending, right); rec.Code == 200 {
		t.Fatal("a used-up pending sign-in accepted a right code")
	}
}

func TestTenFailuresLockTheSecondStepAndSayItOnlyAfterThePassword(t *testing.T) {
	th := newTFHarness(t)
	secret, _ := th.enrol(th.signIn())
	failures := 0
	var last *httptest.ResponseRecorder
	for failures < tfLockFailures {
		pending := th.password()
		for i := 0; i < tfPendingTries && failures < tfLockFailures; i++ {
			last = th.verify(pending, "000000")
			failures++
			if decode(t, last)["restart"] == true {
				break
			}
		}
	}
	if last.Code != http.StatusTooManyRequests {
		t.Fatalf("the tenth failure did not lock: %d %s", last.Code, last.Body)
	}
	// A WRONG password still says only that: the lock is not revealed.
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"nope"}`)
	if rec.Code != http.StatusUnauthorized || strings.Contains(rec.Body.String(), "Try again in") {
		t.Fatalf("a wrong password revealed the lock: %d %s", rec.Code, rec.Body)
	}
	// The right one is told, and gets no pending sign-in.
	rec = th.do("POST", "/api/auth/login", `{"username":"someone","password":"`+tfPassword+`"}`)
	if rec.Code != http.StatusTooManyRequests || cookieFrom(rec, tfCookieName) != "" {
		t.Fatalf("locked user: %d %s", rec.Code, rec.Body)
	}
	// After the lock a right code works again.
	th.now = th.now.Add(tfLockFor + time.Second)
	code := twofactor.CodeAt(secret, twofactor.StepAt(th.now))
	if rec := th.verify(th.password(), code); rec.Code != 200 {
		t.Fatalf("after the lock: %d %s", rec.Code, rec.Body)
	}
}

func TestEnrolmentStoresNothingUntilACodeVerifiesAndSealsTheSecret(t *testing.T) {
	th := newTFHarness(t)
	sid := th.signIn()
	if rec := th.do("POST", "/api/account/2fa/totp/begin", `{"password":"wrong"}`, sid); rec.Code != http.StatusUnauthorized {
		t.Fatalf("begin without the password: %d", rec.Code)
	}
	rec := th.do("POST", "/api/account/2fa/totp/begin", `{"password":"`+tfPassword+`"}`, sid)
	b := decode(t, rec)
	key := strings.ReplaceAll(b["key"].(string), " ", "")
	rec = th.do("POST", "/api/account/2fa/totp/confirm",
		`{"enrolId":"`+b["enrolId"].(string)+`","code":"000000"}`, sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a wrong confirming code: %d", rec.Code)
	}
	if _, has, _ := th.db.TOTPFor("u-1"); has {
		t.Fatal("a secret was stored before any code verified")
	}
	secret, _ := twofactor.DecodeSecret(key)
	rec = th.do("POST", "/api/account/2fa/totp/confirm",
		`{"enrolId":"`+b["enrolId"].(string)+`","code":"`+
			twofactor.CodeAt(secret, twofactor.StepAt(th.now))+`"}`, sid)
	if rec.Code != 200 {
		t.Fatalf("confirm: %d %s", rec.Code, rec.Body)
	}
	row, has, _ := th.db.TOTPFor("u-1")
	if !has || row.SecretEnc == "" || strings.Contains(row.SecretEnc, key) {
		t.Fatalf("the stored secret is not sealed: %+v", row)
	}
}

func TestRemovingTheLastFactorTakesTheRecoveryCodesAndRestoresThePasswordOnlySignIn(t *testing.T) {
	th := newTFHarness(t)
	sid := th.signIn()
	th.enrol(sid)
	if rec := th.do("POST", "/api/account/2fa/totp/remove", `{"password":"wrong"}`, sid); rec.Code != http.StatusUnauthorized {
		t.Fatalf("remove without the password: %d", rec.Code)
	}
	if rec := th.do("POST", "/api/account/2fa/totp/remove", `{"password":"`+tfPassword+`"}`, sid); rec.Code != 200 {
		t.Fatalf("remove: %d %s", rec.Code, rec.Body)
	}
	if left, _ := th.db.RecoveryCodesLeft("u-1"); left != 0 {
		t.Errorf("%d recovery codes outlived the last factor", left)
	}
	th.signIn()
}

func TestAPendingSignInExpires(t *testing.T) {
	th := newTFHarness(t)
	secret, _ := th.enrol(th.signIn())
	pending := th.password()
	th.now = th.now.Add(tfPendingTTL + time.Second)
	rec := th.verify(pending, twofactor.CodeAt(secret, twofactor.StepAt(th.now)))
	if rec.Code == 200 || decode(t, rec)["restart"] != true {
		t.Fatalf("an expired pending sign-in: %d %s", rec.Code, rec.Body)
	}
}

// The trail names who a second-step row is about, and a wrong code is one row:
// the refused-write middleware once wrote a second, anonymous copy of it.
func TestTheSecondStepsAuditRowsNameTheAccountOnce(t *testing.T) {
	th := newTFHarness(t)
	_, codes := th.enrol(th.signIn())
	pending := th.password()
	if rec := th.verify(pending, "000000"); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a wrong code answered %d", rec.Code)
	}
	if rec := th.verify(pending, codes[0]); rec.Code != 200 {
		t.Fatalf("a recovery code was refused: %d %s", rec.Code, rec.Body)
	}
	page, err := th.db.QueryAuditEvents(db.Query{IncludeApp: true, Limit: 200})
	if err != nil {
		t.Fatal(err)
	}
	wrong, generic := 0, 0
	for _, row := range page.Rows {
		switch row.Action {
		case "auth.2fa":
			wrong++
		case "POST /api/auth/2fa/verify":
			generic++
		case "auth.2fa.recovery.used":
			if row.ActorName != "someone" || row.TargetName == nil || *row.TargetName != "someone" {
				t.Errorf("recovery row: actor %q target %v", row.ActorName, row.TargetName)
			}
		}
	}
	if wrong != 1 || generic != 0 {
		t.Errorf("one wrong code wrote %d auth.2fa rows and %d generic refusals", wrong, generic)
	}
}

// Wrong codes sent all at once are counted as strictly as ones sent in turn:
// an attempt is claimed before its code is checked, so forty parallel
// requests against one pending sign-in get five tries between them, not forty.
func TestParallelWrongCodesGetNoMoreTriesThanTheLimit(t *testing.T) {
	th := newTFHarness(t)
	th.enrol(th.signIn())
	pending := th.password()
	const n = 40
	var wg sync.WaitGroup
	var mu sync.Mutex
	checked := 0
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest("POST", "/api/auth/2fa/verify", strings.NewReader(`{"code":"000000"}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Cookie", pending)
			req.RemoteAddr = fmt.Sprintf("203.0.113.%d:40000", i+1)
			rec := httptest.NewRecorder()
			th.h.ServeHTTP(rec, req)
			body := rec.Body.String()
			// A code that was looked at says so; a refused attempt says sign in again.
			if strings.Contains(body, "That code is not right") || strings.Contains(body, "Too many wrong codes. Please") {
				mu.Lock()
				checked++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	rows, err := th.db.QueryAuditEvents(db.Query{IncludeApp: true, Action: "auth.2fa", Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	wrong := 0
	for _, row := range rows.Rows {
		if row.Action == "auth.2fa" {
			wrong++
		}
	}
	if wrong != tfPendingTries {
		t.Errorf("%d parallel wrong codes were checked %d times; the limit is %d (answers that looked checked: %d)",
			n, wrong, tfPendingTries, checked)
	}
}
