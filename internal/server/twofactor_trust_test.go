package server

// Trusted devices (#175, phase 5).

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"mikrodash/internal/db"
	"mikrodash/internal/twofactor"
	"mikrodash/internal/websession"
)

// trustHarness has a user with an authenticator app and returns its secret.
func trustHarness(t *testing.T) (*tfHarness, []byte) {
	th := newTFHarness(t)
	secret, _ := th.enrol(th.signIn())
	return th, secret
}

// passWithTrust passes the second step, asking to trust this browser or not,
// and returns the trust cookie it was given ("" for none).
func (th *tfHarness) passWithTrust(secret []byte, trust bool) string {
	th.t.Helper()
	th.now = th.now.Add(time.Minute) // a fresh step: codes are single use
	pending := th.password()
	body := `{"code":"` + twofactor.CodeAt(secret, twofactor.StepAt(th.now)) + `","trust":` +
		map[bool]string{true: "true", false: "false"}[trust] + `}`
	rec := th.do("POST", "/api/auth/2fa/verify", body, pending)
	if rec.Code != 200 {
		th.t.Fatalf("verify: %d %s", rec.Code, rec.Body)
	}
	return cookieFrom(rec, tfTrustCookie)
}

// loginWith signs in with the password and the given cookies; true when it
// made a session without a second step.
func (th *tfHarness) loginWith(cookies ...string) bool {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"`+tfPassword+`"}`, cookies...)
	return cookieFrom(rec, websession.CookieName) != ""
}

// signIn2 signs in through a trusted browser and returns the session cookie.
func (th *tfHarness) signIn2(trust string) string {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"`+tfPassword+`"}`, trust)
	sid := cookieFrom(rec, websession.CookieName)
	if sid == "" {
		th.t.Fatalf("the trusted browser did not sign in: %d %s", rec.Code, rec.Body)
	}
	return sid
}

func TestATrustedBrowserSkipsTheCodeButNotThePassword(t *testing.T) {
	th, secret := trustHarness(t)
	if c := th.passWithTrust(secret, false); c != "" {
		t.Fatal("a browser was trusted without being asked to be")
	}
	trust := th.passWithTrust(secret, true)
	if trust == "" {
		t.Fatal("no trust cookie after asking for one")
	}
	if !th.loginWith(trust) {
		t.Fatal("the trusted browser was asked for the code again")
	}
	if th.loginWith() {
		t.Fatal("a browser without the cookie skipped the code")
	}
	rec := th.do("POST", "/api/auth/login", `{"username":"someone","password":"wrong"}`, trust)
	if cookieFrom(rec, websession.CookieName) != "" || rec.Code == 200 {
		t.Fatal("a trusted browser signed in with a wrong password")
	}
	rows, _ := th.db.TrustedDevicesFor("u-1")
	if len(rows) != 1 || rows[0].LastUsedAt == nil {
		t.Fatalf("the device and its last use were not recorded: %+v", rows)
	}
	if rows[0].TokenHash == strings.TrimPrefix(trust, tfTrustCookie+"=") {
		t.Error("the token itself is stored")
	}
}

func TestATrustIsForOneAccountOnly(t *testing.T) {
	th, _ := trustHarness(t)
	token := "another-accounts-token"
	if err := th.db.AddTrustedDevice(db.TrustedDevice{ID: "d1", UserID: "u-2", TokenHash: trustHash(token),
		Label: "x", CreatedAt: th.now.UnixMilli(), ExpiresAt: th.now.Add(time.Hour).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	if th.loginWith(tfTrustCookie + "=" + token) {
		t.Fatal("another account's trusted device skipped this account's code")
	}
}

func TestATrustEndsWhenRevokedExpiredShortenedOrSwitchedOff(t *testing.T) {
	t.Run("revoked from My Account", func(t *testing.T) {
		th, secret := trustHarness(t)
		trust := th.passWithTrust(secret, true)
		sid := th.signIn2(trust)
		b := decode(t, th.do("GET", "/api/account/2fa", "", sid, trust))
		list, _ := b["trusted"].([]any)
		if len(list) != 1 || list[0].(map[string]any)["current"] != true {
			t.Fatalf("the list does not show this browser as current: %v", b["trusted"])
		}
		id := list[0].(map[string]any)["id"].(string)
		rec := th.do("POST", "/api/account/2fa/trusted/revoke", `{"id":"`+id+`"}`, sid, trust)
		if rec.Code != 200 {
			t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
		}
		if !strings.Contains(strings.Join(rec.Header().Values("Set-Cookie"), ";"), tfTrustCookie+"=;") {
			t.Error("revoking this browser left its cookie behind")
		}
		if th.loginWith(trust) {
			t.Error("a revoked device skipped the code")
		}
	})
	t.Run("expired", func(t *testing.T) {
		th, secret := trustHarness(t)
		trust := th.passWithTrust(secret, true)
		th.now = th.now.Add(31 * 24 * time.Hour)
		if th.loginWith(trust) {
			t.Error("a 30-day trust still worked after 31 days")
		}
	})
	t.Run("shortened by the setting", func(t *testing.T) {
		th, secret := trustHarness(t)
		trust := th.passWithTrust(secret, true)
		th.now = th.now.Add(8 * 24 * time.Hour)
		if !th.loginWith(trust) {
			t.Fatal("the control failed: an 8-day-old trust under 30 days did not work")
		}
		_ = th.db.SetTwoFactorSetting(tfTrustDaysKey, "7")
		if th.loginWith(trust) {
			t.Error("lowering the setting to 7 days did not end an 8-day-old trust")
		}
	})
	t.Run("switched off", func(t *testing.T) {
		th, secret := trustHarness(t)
		trust := th.passWithTrust(secret, true)
		_ = th.db.SetTwoFactorSetting(tfTrustDaysKey, "0")
		if th.loginWith(trust) {
			t.Error("trust still worked with trusted devices off")
		}
		if c := th.passWithTrust(secret, true); c != "" {
			t.Error("a browser was trusted with trusted devices off")
		}
	})
	t.Run("forgotten by a reset", func(t *testing.T) {
		th, secret := trustHarness(t)
		th.passWithTrust(secret, true)
		if _, err := th.db.DeleteTwoFactor("u-1"); err != nil {
			t.Fatal(err)
		}
		if rows, _ := th.db.TrustedDevicesFor("u-1"); len(rows) != 0 {
			t.Errorf("a reset left %d trusted devices", len(rows))
		}
	})
}

func TestTheTrustLengthIsOneOfTheChoices(t *testing.T) {
	th := newTFHarness(t)
	th.admin()
	sid := th.signIn()
	if rec := th.do("PUT", "/api/twofactor/policy", `{"trustDays":5}`, sid); rec.Code != http.StatusBadRequest {
		t.Errorf("5 days answered %d", rec.Code)
	}
	rec := th.do("PUT", "/api/twofactor/policy", `{"trustDays":7}`, sid)
	if rec.Code != 200 || decode(t, rec)["trustDays"] != float64(7) {
		t.Errorf("7 days: %d %s", rec.Code, rec.Body)
	}
	if b := decode(t, th.do("GET", "/api/twofactor/policy", "", sid)); b["require"] != false {
		t.Errorf("setting the length changed the requirement: %v", b)
	}
	if n := th.auditActions()["settings.2fa.trustDays"]; n != 1 {
		t.Errorf("%d settings.2fa.trustDays rows, want 1", n)
	}
}

func TestDeviceLabels(t *testing.T) {
	for ua, want := range map[string]string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0":                   "Edge on Windows",
		"Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0":                                                                  "Firefox on Linux",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1": "Safari on iOS",
		"Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36":                                "Chrome on Android",
		"curl/8.0": "A browser",
	} {
		if got := uaLabel(ua); got != want {
			t.Errorf("%q: %q, want %q", ua, got, want)
		}
	}
}

// A browser sends a cookie only to paths under its Path; httptest sends
// whatever a test attaches. So the Path is checked against every route that
// reads the cookie.
func TestTheTrustCookieReachesEveryRouteThatReadsIt(t *testing.T) {
	th := newTFHarness(t)
	c := th.srv.trustCookie("x", 60)
	i := strings.Index(c, "Path=")
	if i < 0 {
		t.Fatalf("no Path in %q", c)
	}
	path := strings.SplitN(c[i+len("Path="):], ";", 2)[0]
	for _, route := range []string{"/api/auth/login", "/api/auth/2fa/verify", ssoCallbackPath,
		"/api/account/2fa", "/api/account/2fa/trusted/revoke"} {
		if !strings.HasPrefix(route, path+"/") && route != path {
			t.Errorf("the trust cookie (Path=%s) is never sent to %s", path, route)
		}
	}
}
