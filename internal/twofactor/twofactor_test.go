package twofactor

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

// RFC 6238 Appendix B, the SHA-1 rows. The RFC prints eight digits; six digits
// are the same value mod 10^6, which is its last six.
func TestTheCodesMatchRFC6238(t *testing.T) {
	secret := []byte("12345678901234567890")
	cases := []struct {
		unix int64
		want string
	}{
		{59, "287082"},
		{1111111109, "081804"},
		{1111111111, "050471"},
		{1234567890, "005924"},
		{2000000000, "279037"},
		{20000000000, "353130"},
	}
	for _, c := range cases {
		if got := CodeAt(secret, StepAt(time.Unix(c.unix, 0))); got != c.want {
			t.Errorf("t=%d: code %s, want %s", c.unix, got, c.want)
		}
	}
}

func TestACodeIsAcceptedOneStepEitherSideAndNoFurther(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	cur := StepAt(now)
	for d, want := range map[int64]bool{-2: false, -1: true, 0: true, 1: true, 2: false} {
		code := CodeAt(secret, cur+d)
		step, ok := Verify(secret, code, now, 0)
		if ok != want {
			t.Errorf("step %+d: accepted=%v, want %v", d, ok, want)
		}
		if ok && step != cur+d {
			t.Errorf("step %+d: matched step %d, want %d", d, step, cur+d)
		}
	}
}

func TestACodeFromAnAcceptedStepIsAReplay(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	code := CodeAt(secret, StepAt(now))
	step, ok := Verify(secret, code, now, 0)
	if !ok {
		t.Fatal("a fresh code was refused")
	}
	if _, ok := Verify(secret, code, now, step); ok {
		t.Fatal("the same code was accepted twice")
	}
	// And a code from BEFORE the last accepted step is a replay too.
	old := CodeAt(secret, StepAt(now)-1)
	if _, ok := Verify(secret, old, now, step); ok {
		t.Fatal("an older code was accepted after a newer one")
	}
}

func TestOnlySixDigitsAreACode(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	code := CodeAt(secret, StepAt(now))
	if _, ok := Verify(secret, code[:3]+" "+code[3:], now, 0); !ok {
		t.Error("a code typed with a space was refused")
	}
	for _, bad := range []string{"", "12345", "1234567", "abcdef", code + "0"} {
		if _, ok := Verify(secret, bad, now, 0); ok {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestTheURIIsWhatAnAuthenticatorScans(t *testing.T) {
	secret := []byte("12345678901234567890")
	u, err := url.Parse(URI("MikroDash", "ops admin", secret))
	if err != nil {
		t.Fatal(err)
	}
	if u.Scheme != "otpauth" || u.Host != "totp" {
		t.Fatalf("scheme/host %s/%s", u.Scheme, u.Host)
	}
	if u.Path != "/MikroDash:ops admin" {
		t.Errorf("label %q", u.Path)
	}
	q := u.Query()
	if q.Get("secret") != EncodeSecret(secret) || q.Get("issuer") != "MikroDash" ||
		q.Get("digits") != "6" || q.Get("period") != "30" {
		t.Errorf("query %v", q)
	}
	back, err := DecodeSecret(q.Get("secret"))
	if err != nil || string(back) != string(secret) {
		t.Errorf("the secret does not round-trip: %v", err)
	}
}

func TestRecoveryCodesAreDistinctReadableAndHashedByShape(t *testing.T) {
	codes, err := NewRecoveryCodes()
	if err != nil {
		t.Fatal(err)
	}
	if len(codes) != RecoveryCount {
		t.Fatalf("%d codes", len(codes))
	}
	seen := map[string]bool{}
	for _, c := range codes {
		if seen[c] {
			t.Errorf("duplicate %s", c)
		}
		seen[c] = true
		if len(c) != 11 || c[5] != '-' || strings.ContainsAny(c, "01lIoO") {
			t.Errorf("bad shape %q", c)
		}
		if !LooksLikeRecovery(c) {
			t.Errorf("%q does not look like a recovery code", c)
		}
		typed := strings.ToUpper(strings.Replace(c, "-", " ", 1))
		if HashRecovery(typed) != HashRecovery(c) {
			t.Errorf("%q typed as %q hashes differently", c, typed)
		}
	}
	if LooksLikeRecovery("123456") {
		t.Error("a six-digit code looks like a recovery code")
	}
}
