package server

// Signing in with a passkey alone (#175, phase 4), through go-webauthn with
// the software authenticator in twofactor_passkey_test.go.

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"mikrodash/internal/websession"
)

// passwordless runs one passwordless sign-in: begin, the authenticator's
// answer for `handle` signed by `signer`, finish. It returns finish's answer
// and the ceremony id.
func (th *tfHarness) passwordless(k *softKey, handle string, signer *ecdsa.PrivateKey) (*httptest.ResponseRecorder, string) {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/passkey/begin", "")
	if rec.Code != 200 {
		th.t.Fatalf("begin: %d %s", rec.Code, rec.Body)
	}
	b := decode(th.t, rec)
	ceremony, _ := b["ceremony"].(string)
	answer := k.getAs(th.t, "localhost", challengeOf(th.t, b), "http://localhost", signer, handle)
	return th.do("POST", "/api/auth/passkey/finish",
		postJSON(map[string]any{"ceremony": ceremony, "credential": answer})), ceremony
}

func passwordlessHarness(t *testing.T) (*tfHarness, *softKey) {
	th := newTFHarness(t)
	th.host = "localhost"
	k := newSoftKey(t)
	th.addPasskey(th.signIn(), k, "Laptop")
	return th, k
}

func TestAPasskeyAloneSignsIn(t *testing.T) {
	th, k := passwordlessHarness(t)
	k.count = 3
	rec, _ := th.passwordless(k, "u-1", k.key)
	if rec.Code != 200 || cookieFrom(rec, websession.CookieName) == "" {
		t.Fatalf("a passkey alone did not sign in: %d %s", rec.Code, rec.Body)
	}
	if b := decode(t, rec); b["username"] != "someone" {
		t.Errorf("signed in as %v", b["username"])
	}
	if rows, _ := th.db.PasskeysFor("u-1"); rows[0].LastUsedAt == nil {
		t.Error("the last use was not written back")
	}
}

func TestAPasskeyAloneNeedsUserVerification(t *testing.T) {
	th, k := passwordlessHarness(t)
	k.noUV, k.count = true, 3
	if rec, _ := th.passwordless(k, "u-1", k.key); rec.Code == 200 {
		t.Fatal("a passkey with presence only signed in without a password")
	}
	// The same passkey without UV is still a second factor after the password.
	k.count = 4
	if rec := th.signInWithPasskey(th.password(), k, k.key); rec.Code != 200 {
		t.Errorf("presence-only refused as a second factor: %d %s", rec.Code, rec.Body)
	}
}

func TestAPasskeyAloneCannotBeForged(t *testing.T) {
	th, k := passwordlessHarness(t)
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	k.count = 3
	if rec, _ := th.passwordless(k, "u-1", other); rec.Code != http.StatusUnauthorized {
		t.Errorf("another key's signature answered %d", rec.Code)
	}
	k.count = 4
	if rec, _ := th.passwordless(k, "u-9", k.key); rec.Code != http.StatusUnauthorized {
		t.Errorf("a handle naming no account answered %d", rec.Code)
	}
	if n := th.auditActions()["auth.login"]; n < 3 { // the harness sign-in and two refusals
		t.Errorf("%d auth.login rows: the refusals were not recorded", n)
	}
}

func TestAPasswordlessChallengeIsAnsweredOnce(t *testing.T) {
	th, k := passwordlessHarness(t)
	k.count = 3
	rec, ceremony := th.passwordless(k, "u-1", k.key)
	if rec.Code != 200 {
		t.Fatalf("first: %d %s", rec.Code, rec.Body)
	}
	k.count = 4
	again := th.do("POST", "/api/auth/passkey/finish", postJSON(map[string]any{"ceremony": ceremony,
		"credential": k.getAs(t, "localhost", "AAAA", "http://localhost", k.key, "u-1")}))
	if again.Code == 200 {
		t.Fatal("a challenge was answered twice")
	}
}

func TestALockedAccountCannotSignInWithAPasskeyAlone(t *testing.T) {
	th, k := passwordlessHarness(t)
	th.srv.tf.mu.Lock()
	if th.srv.tf.locked == nil {
		th.srv.tf.locked = map[string]time.Time{}
	}
	th.srv.tf.locked["u-1"] = th.now.Add(tfLockFor)
	th.srv.tf.mu.Unlock()
	if th.srv.tf.lockedFor("u-1") <= 0 {
		t.Fatal("the control failed: the lock did not take")
	}
	k.count = 3
	if rec, _ := th.passwordless(k, "u-1", k.key); rec.Code != http.StatusTooManyRequests {
		t.Errorf("a locked account answered %d", rec.Code)
	}
}

func TestPasswordlessIsNotOfferedOnAnIP(t *testing.T) {
	th := newTFHarness(t)
	th.host = "192.168.1.10:3081"
	if rec := th.do("POST", "/api/auth/passkey/begin", ""); rec.Code == 200 {
		t.Error("a passwordless challenge was made on an IP address")
	}
}

func TestPasswordlessChallengesCannotCrowdOthersOut(t *testing.T) {
	var st twoFactorState
	add := func(client string) string {
		id, err := st.addLoginCeremony(&waCeremony{client: client})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	victim := add("192.0.2.1")
	first := add("198.51.100.7")
	for i := 0; i < 50; i++ {
		add("198.51.100.7")
	}
	n := 0
	for _, c := range st.loginCeremonies {
		if c.client == "198.51.100.7" {
			n++
		}
	}
	if n != pkLoginPerClient {
		t.Errorf("one client holds %d challenges, want %d", n, pkLoginPerClient)
	}
	if st.loginCeremonies[first] != nil {
		t.Error("the client's oldest challenge was not the one evicted")
	}
	if st.takeLoginCeremony(victim) == nil {
		t.Error("another client's challenges evicted somebody else's")
	}
	// My Account's ceremonies are a different map entirely.
	if _, err := st.addCeremony(&waCeremony{userID: "u-1"}); err != nil || len(st.ceremonies) != 1 {
		t.Errorf("an account ceremony: %v, %d held", err, len(st.ceremonies))
	}
}
