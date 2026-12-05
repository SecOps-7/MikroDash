// Package twofactor is the pure half of two-factor sign-in (#175): one-time
// codes from an authenticator app (TOTP, RFC 6238), recovery codes, and the
// trusted-device tokens. No I/O, no clock of its own: the server passes the
// time in, so every rule here is testable against fixed vectors.
//
// ── SHA-1, SIX DIGITS, THIRTY SECONDS ─────────────────────────────────────
//
// What every authenticator app supports, and what an `otpauth://` URI with no
// parameters means. RFC 6238 allows SHA-256 and eight digits, and several
// popular apps silently ignore both and show a wrong code, so offering them
// would only offer a way to be locked out.
package twofactor

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	// Step is the TOTP time step.
	Step = 30 * time.Second
	// Digits is the code length.
	Digits = 6
	// Skew is how many steps either side of now a code may come from: one step
	// covers ordinary clock drift between a phone and the host. Two would give
	// a guesser five live codes instead of three, for little real gain.
	Skew = 1
	// SecretBytes is the secret's length: 160 bits, RFC 4226's recommendation
	// for HMAC-SHA-1.
	SecretBytes = 20
)

// b32 is unpadded Base32, which is what authenticator apps expect to be typed.
var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewSecret returns a fresh random secret. An error, never a weaker secret:
// a failed random read is a 500, as it is for a session token.
func NewSecret() ([]byte, error) {
	b := make([]byte, SecretBytes)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	return b, nil
}

// EncodeSecret is the Base32 form shown to a person and put in the URI.
func EncodeSecret(secret []byte) string { return b32.EncodeToString(secret) }

// DecodeSecret is the inverse of EncodeSecret.
func DecodeSecret(s string) ([]byte, error) { return b32.DecodeString(s) }

// GroupKey splits the Base32 key into groups of four for typing by hand.
func GroupKey(key string) string {
	var b strings.Builder
	for i, r := range key {
		if i > 0 && i%4 == 0 {
			b.WriteByte(' ')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// URI is the `otpauth://` URI an authenticator app scans.
//
// The label is `issuer:account`, and the issuer is ALSO a parameter: older
// apps read the prefix and newer ones the parameter, and an app that sees the
// two disagree may show neither.
func URI(issuer, account string, secret []byte) string {
	label := url.PathEscape(issuer) + ":" + url.PathEscape(account)
	q := url.Values{}
	q.Set("secret", EncodeSecret(secret))
	q.Set("issuer", issuer)
	q.Set("algorithm", "SHA1")
	q.Set("digits", fmt.Sprint(Digits))
	q.Set("period", fmt.Sprint(int(Step/time.Second)))
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// StepAt is the time-step counter for a moment.
func StepAt(t time.Time) int64 { return t.Unix() / int64(Step/time.Second) }

// CodeAt is the code for one time step, as a zero-padded decimal string.
func CodeAt(secret []byte, step int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	mac := hmac.New(sha1.New, secret)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	// RFC 4226 section 5.3, dynamic truncation.
	off := sum[len(sum)-1] & 0x0f
	bin := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%0*d", Digits, bin%1_000_000)
}

// NormalizeCode strips what people type around a code: spaces and hyphens.
func NormalizeCode(code string) string {
	return strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' {
			return -1
		}
		return r
	}, strings.TrimSpace(code))
}

// Verify checks a code against the steps within Skew of `now`.
//
// It returns the step the code matched, so the caller can store it and refuse
// that step (and every earlier one) next time: `lastStep` is the last step
// this secret accepted, and a code from it or before it is a REPLAY, refused
// even though the arithmetic says it is right. That is what stops a code read
// over somebody's shoulder being used again inside its thirty seconds.
//
// Every candidate is compared, in constant time, whatever matched first, so the
// time taken does not say which step was right.
func Verify(secret []byte, code string, now time.Time, lastStep int64) (int64, bool) {
	code = NormalizeCode(code)
	if len(code) != Digits {
		return 0, false
	}
	for _, r := range code {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	cur := StepAt(now)
	var matched int64
	ok := false
	for d := int64(-Skew); d <= Skew; d++ {
		s := cur + d
		eq := subtle.ConstantTimeCompare([]byte(CodeAt(secret, s)), []byte(code)) == 1
		if eq && s > lastStep && !ok {
			matched, ok = s, true
		}
	}
	return matched, ok
}
