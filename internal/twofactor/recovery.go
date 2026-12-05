package twofactor

// Recovery codes: the way back in when the phone is gone.
//
// ── HASHED WITH SHA-256, NOT SCRYPT, AND WHY THAT IS ENOUGH ────────────────
//
// A password is low-entropy and chosen by a person, so it needs a slow hash.
// A recovery code is ten characters drawn at random from 31, about 49 bits,
// and it can only be tried at the second step, which is capped at five tries
// per password entry and locked per user after ten failures. Nobody brute
// forces 2^49 through that. A slow hash would make every attempt cost ten
// scrypt runs (one per stored code) for no protection anybody needs.
//
// What the hash DOES protect against is a copy of the database: the codes are
// not readable from it.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"math/big"
	"strings"
)

// RecoveryCount is how many codes one set holds.
const RecoveryCount = 10

// recoveryAlphabet has no 0/O, 1/l/I: a code is read off paper and typed.
const recoveryAlphabet = "23456789abcdefghjkmnpqrstuvwxyz"

// recoveryLen is the number of characters, shown as two groups of five.
const recoveryLen = 10

// NewRecoveryCodes returns a fresh set, formatted for display (`abcde-fghjk`).
func NewRecoveryCodes() ([]string, error) {
	out := make([]string, 0, RecoveryCount)
	seen := map[string]bool{}
	max := big.NewInt(int64(len(recoveryAlphabet)))
	for len(out) < RecoveryCount {
		var b strings.Builder
		for i := range recoveryLen {
			if i == recoveryLen/2 {
				b.WriteByte('-')
			}
			n, err := rand.Int(rand.Reader, max)
			if err != nil {
				return nil, err
			}
			b.WriteByte(recoveryAlphabet[n.Int64()])
		}
		code := b.String()
		if seen[code] {
			continue
		}
		seen[code] = true
		out = append(out, code)
	}
	return out, nil
}

// NormalizeRecovery is what a typed code is hashed as: lower case, with the
// hyphen and any spaces gone, so `ABCDE FGHJK` and `abcde-fghjk` are one code.
func NormalizeRecovery(code string) string {
	return strings.ToLower(strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' || r == '\t' {
			return -1
		}
		return r
	}, code))
}

// HashRecovery is the stored form of a code.
func HashRecovery(code string) string {
	sum := sha256.Sum256([]byte(NormalizeRecovery(code)))
	return hex.EncodeToString(sum[:])
}

// LooksLikeRecovery reports whether typed input has a recovery code's shape,
// so the second step can tell a recovery code from a six-digit one.
func LooksLikeRecovery(code string) bool {
	n := NormalizeRecovery(code)
	if len(n) != recoveryLen {
		return false
	}
	for _, r := range n {
		if !strings.ContainsRune(recoveryAlphabet, r) {
			return false
		}
	}
	return true
}
