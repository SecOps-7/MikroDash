package server

// The administrator's half of two-factor sign-in (#175, phase 3): the
// requirement, the forced set-up at sign-in, the reset, the Users card's
// flag, and the single sign-on rules.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"mikrodash/internal/db"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

// admin makes the harness user a global administrator, as the admin routes
// require.
func (th *tfHarness) admin() {
	th.t.Helper()
	if err := th.db.UpsertGrant(db.GrantSpec{PrincipalType: "user", PrincipalID: "u-1",
		RoleID: "administrator", ScopeType: "global"}); err != nil {
		th.t.Fatal(err)
	}
}

func (th *tfHarness) auditActions() map[string]int {
	th.t.Helper()
	page, err := th.db.QueryAuditEvents(db.Query{IncludeApp: true, Limit: 500})
	if err != nil {
		th.t.Fatal(err)
	}
	out := map[string]int{}
	for _, row := range page.Rows {
		out[row.Action]++
	}
	return out
}

func TestRequiredTwoFactorForcesSetUpAtTheNextSignIn(t *testing.T) {
	th := newTFHarness(t)
	if err := th.db.SetTwoFactorSetting(tfRequireKey, "1"); err != nil {
		t.Fatal(err)
	}
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"`+tfPassword+`"}`)
	if cookieFrom(rec, websession.CookieName) != "" {
		t.Fatal("a password alone made a session while two-factor sign-in is required")
	}
	b := decode(t, rec)
	if b["second"] != true || b["setup"] != true {
		t.Fatalf("no set-up asked: %v", b)
	}
	pending := cookieFrom(rec, tfCookieName)
	if st := decode(t, th.do("GET", "/api/auth/2fa/state", "", pending)); st["setup"] != true {
		t.Errorf("the state does not say set-up: %v", st)
	}
	// The second step's own answers cannot get round it.
	if rec := th.verify(pending, "123456"); cookieFrom(rec, websession.CookieName) != "" {
		t.Fatal("a code made a session for an account with no factor")
	}

	begin := decode(t, th.do("POST", "/api/auth/2fa/setup/begin", "", pending))
	secret, err := twofactor.DecodeSecret(strings.ReplaceAll(begin["key"].(string), " ", ""))
	if err != nil {
		t.Fatalf("no key in %v: %v", begin, err)
	}
	enrolID := begin["enrolId"].(string)
	if rec := th.do("POST", "/api/auth/2fa/setup/confirm",
		`{"enrolId":"`+enrolID+`","code":"000000"}`, pending); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a wrong first code answered %d %s", rec.Code, rec.Body)
	}
	if st, _ := th.db.TwoFactorStatusFor("u-1"); st.Any() {
		t.Fatal("a wrong first code stored the factor")
	}
	code := twofactor.CodeAt(secret, twofactor.StepAt(th.now))
	rec = th.do("POST", "/api/auth/2fa/setup/confirm",
		`{"enrolId":"`+enrolID+`","code":"`+code+`"}`, pending)
	if rec.Code != 200 || cookieFrom(rec, websession.CookieName) == "" {
		t.Fatalf("a right first code did not sign in: %d %s", rec.Code, rec.Body)
	}
	if codes, _ := decode(t, rec)["recoveryCodes"].([]any); len(codes) != 10 {
		t.Errorf("the set-up brought %d recovery codes, want 10", len(codes))
	}
	if st, _ := th.db.TwoFactorStatusFor("u-1"); !st.TOTP {
		t.Error("the factor set up at sign-in was not stored")
	}
	// From now on it is an ordinary second step.
	th.password()
	if n := th.auditActions()["auth.2fa"]; n != 2 {
		t.Errorf("%d refused answers recorded, want 2 (the code and the first set-up code)", n)
	}
}

func TestSetUpIsOnlyForASignInThatMustSetUp(t *testing.T) {
	th := newTFHarness(t)
	th.enrol(th.signIn())
	pending := th.password()
	if rec := th.do("POST", "/api/auth/2fa/setup/begin", "", pending); rec.Code == 200 {
		t.Fatal("an account with a factor could start a second one from the sign-in page")
	}
	if rec := th.do("POST", "/api/auth/2fa/setup/begin", ""); rec.Code == 200 {
		t.Fatal("set-up started with no pending sign-in")
	}
}

func TestTheRequirementIsSetByAnAdministratorAndAudited(t *testing.T) {
	th := newTFHarness(t)
	th.admin()
	sid := th.signIn()
	if rec := th.do("PUT", "/api/twofactor/policy", `{"require":true}`, sid); rec.Code != 200 {
		t.Fatalf("put: %d %s", rec.Code, rec.Body)
	}
	if b := decode(t, th.do("GET", "/api/twofactor/policy", "", sid)); b["require"] != true {
		t.Errorf("read back: %v", b)
	}
	if rec := th.do("PUT", "/api/twofactor/policy", `{}`, sid); rec.Code != http.StatusBadRequest {
		t.Errorf("a body without require answered %d", rec.Code)
	}
	if rec := th.do("PUT", "/api/twofactor/policy", `{"require":false}`); rec.Code == 200 {
		t.Error("the switch changed without a session")
	}
	if n := th.auditActions()["settings.2fa.require"]; n != 1 {
		t.Errorf("%d settings.2fa.require rows, want 1", n)
	}
}

func TestAnAdministratorResetClearsEveryFactorAndSignsTheUserOut(t *testing.T) {
	th := newTFHarness(t)
	th.admin()
	admin := th.signIn()
	th.enrol(admin)
	other := th.verify(th.password(), twofactor.CodeAt(mustSecret(t, th), twofactor.StepAt(th.now)+1))
	otherSid := cookieFrom(other, websession.CookieName)
	if otherSid == "" {
		t.Fatalf("second session: %d %s", other.Code, other.Body)
	}
	if rec := th.do("POST", "/api/users/u-1/2fa/reset", "", admin); rec.Code != 200 {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body)
	}
	if st, _ := th.db.TwoFactorStatusFor("u-1"); st.Any() || st.RecoveryLeft != 0 {
		t.Errorf("left behind: %+v", st)
	}
	if rec := th.do("GET", "/api/account/2fa", "", otherSid); rec.Code == 200 {
		t.Error("the user's other session survived the reset")
	}
	if rec := th.do("GET", "/api/account/2fa", "", admin); rec.Code != 200 {
		t.Error("the administrator's own session was ended by resetting themselves")
	}
	if n := th.auditActions()["users.2fa.reset"]; n != 1 {
		t.Errorf("%d users.2fa.reset rows, want 1", n)
	}
	if rec := th.do("POST", "/api/users/nobody/2fa/reset", "", admin); rec.Code != http.StatusNotFound {
		t.Errorf("an unknown user answered %d", rec.Code)
	}
}

// mustSecret reads the user's stored authenticator secret back.
func mustSecret(t *testing.T, th *tfHarness) []byte {
	t.Helper()
	row, ok, err := th.db.TOTPFor("u-1")
	if err != nil || !ok {
		t.Fatalf("no secret: %v", err)
	}
	secret, err := th.srv.openTOTPSecret(row.SecretEnc)
	if err != nil {
		t.Fatal(err)
	}
	return secret
}

func TestTheUsersListSaysWhoHasASecondFactor(t *testing.T) {
	th := newTFHarness(t)
	th.admin()
	sid := th.signIn()
	flag := func() any {
		b := decode(t, th.do("GET", "/api/users", "", sid))
		users, _ := b["users"].([]any)
		if len(users) != 1 {
			t.Fatalf("users: %v", b)
		}
		return users[0].(map[string]any)["twoFactor"]
	}
	if got := flag(); got != false {
		t.Errorf("before: twoFactor %v", got)
	}
	th.enrol(sid)
	if got := flag(); got != true {
		t.Errorf("after: twoFactor %v", got)
	}
}

func TestSingleSignOnAsksForALocalFactorAndForSetUpWhenRequired(t *testing.T) {
	cases := []struct {
		name               string
		enrolled, required bool
		claims             string
		wantPark, wantSet  bool
	}{
		{"nothing set up, nothing required", false, false, "", false, false},
		{"a local factor is asked for", true, false, "", true, false},
		{"a local factor is asked for even with the claim check", true, false, "mfa", true, false},
		{"required, no factor: set up", false, true, "", true, true},
		{"required, but the provider's claim is checked", false, true, "mfa", false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			th := newTFHarness(t)
			if c.enrolled {
				th.enrol(th.signIn())
			}
			if c.required {
				_ = th.db.SetTwoFactorSetting(tfRequireKey, "1")
			}
			rec := httptest.NewRecorder()
			req := httptest.NewRequest("GET", "/api/auth/sso/callback", nil)
			parked := th.srv.ssoSecondStep(rec, req, db.SSOProvider{Name: "Entra", MFAClaims: c.claims},
				"u-1", "someone", "admin", "/home", "sub-1")
			if parked != c.wantPark {
				t.Fatalf("parked %v, want %v (%d %s)", parked, c.wantPark, rec.Code, rec.Body)
			}
			if !parked {
				return
			}
			if loc := rec.Header().Get("Location"); !strings.HasPrefix(loc, "/login?second=1&next=") {
				t.Errorf("sent to %q", loc)
			}
			id := strings.TrimPrefix(cookieFrom(rec, tfCookieName), tfCookieName+"=")
			p := th.srv.tf.getPending(id)
			if p == nil || p.via != "sso" || p.provider != "Entra" || p.enrol != c.wantSet {
				t.Errorf("pending sign-in %+v", p)
			}
		})
	}
}

func TestTheProvidersSecondFactorClaim(t *testing.T) {
	cases := []struct {
		claims map[string]any
		want   string
		met    bool
	}{
		{map[string]any{"amr": []any{"pwd", "mfa"}}, "mfa", true},
		{map[string]any{"amr": []any{"pwd"}}, "mfa", false},
		{map[string]any{"amr": "otp"}, "mfa,otp", true},
		{map[string]any{"acr": "urn:example:loa:2"}, "urn:example:loa:2", true},
		{map[string]any{"acr": "urn:example:loa:1"}, "urn:example:loa:2", false},
		{map[string]any{"amr": []any{"MFA"}}, "mfa", false},
		{map[string]any{}, "mfa", false},
	}
	for _, c := range cases {
		if got := mfaClaimMet(c.claims, c.want); got != c.met {
			t.Errorf("%v against %q: %v, want %v", c.claims, c.want, got, c.met)
		}
	}
	if got := normMFAClaims(" mfa, otp mfa,,hwk "); got != "mfa,otp,hwk" {
		t.Errorf("normalised to %q", got)
	}
}

func TestTheAdministratorRoutesRefuseEveryoneElse(t *testing.T) {
	th := newTFHarness(t)
	sid := th.signIn() // no administrator grant
	for _, c := range [][3]string{
		{"GET", "/api/twofactor/policy", ""},
		{"PUT", "/api/twofactor/policy", `{"require":true}`},
		{"POST", "/api/users/u-1/2fa/reset", ""},
	} {
		if rec := th.do(c[0], c[1], c[2], sid); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s by a non-administrator answered %d", c[0], c[1], rec.Code)
		}
	}
	if req, _ := th.srv.twoFactorRequired(); req {
		t.Error("a non-administrator switched the requirement on")
	}
}
