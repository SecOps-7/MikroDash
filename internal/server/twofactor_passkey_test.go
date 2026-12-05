package server

// Passkeys, driven end to end through go-webauthn by a software authenticator
// written here: an ES256 key, "none" attestation, and the few CBOR shapes
// WebAuthn needs, encoded by hand so the test takes no dependency of its own.

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// ── A minimal CBOR encoder: unsigned and negative ints, bytes, text, maps ───

type cborKV struct{ k, v any }

func cborHead(major byte, n uint64) []byte {
	switch {
	case n < 24:
		return []byte{major<<5 | byte(n)}
	case n < 256:
		return []byte{major<<5 | 24, byte(n)}
	default:
		return []byte{major<<5 | 25, byte(n >> 8), byte(n)}
	}
}

func cborEnc(v any) []byte {
	switch x := v.(type) {
	case int:
		if x >= 0 {
			return cborHead(0, uint64(x))
		}
		return cborHead(1, uint64(-1-x))
	case []byte:
		return append(cborHead(2, uint64(len(x))), x...)
	case string:
		return append(cborHead(3, uint64(len(x))), x...)
	case []cborKV:
		out := cborHead(5, uint64(len(x)))
		for _, kv := range x {
			out = append(out, cborEnc(kv.k)...)
			out = append(out, cborEnc(kv.v)...)
		}
		return out
	}
	panic("cborEnc: unsupported type")
}

// ── The authenticator ───────────────────────────────────────────────────────

type softKey struct {
	id    []byte
	key   *ecdsa.PrivateKey
	count uint32
	// noUV answers with presence only: a security key touched, no PIN.
	noUV bool
}

func newSoftKey(t *testing.T) *softKey {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	return &softKey{id: id, key: k, count: 1}
}

var b64u = base64.RawURLEncoding

func pad32(b []byte) []byte { return append(make([]byte, 32-len(b)), b...) }

func (k *softKey) authData(rpID string, flags byte, attested bool) []byte {
	h := sha256.Sum256([]byte(rpID))
	out := append([]byte{}, h[:]...)
	out = append(out, flags)
	out = binary.BigEndian.AppendUint32(out, k.count)
	if attested {
		out = append(out, make([]byte, 16)...) // AAGUID: none
		out = binary.BigEndian.AppendUint16(out, uint16(len(k.id)))
		out = append(out, k.id...)
		pub, err := k.key.PublicKey.ECDH()
		if err != nil {
			panic(err)
		}
		raw := pub.Bytes() // 0x04 || X || Y
		out = append(out, cborEnc([]cborKV{
			{1, 2}, {3, -7}, {-1, 1}, {-2, raw[1:33]}, {-3, raw[33:65]},
		})...)
	}
	return out
}

func clientData(typ, challenge, origin string) []byte {
	b, _ := json.Marshal(map[string]any{"type": typ, "challenge": challenge, "origin": origin})
	return b
}

// create answers a registration's options.
func (k *softKey) create(rpID, challenge, origin string) json.RawMessage {
	att := cborEnc([]cborKV{
		{"fmt", "none"}, {"attStmt", []cborKV{}},
		{"authData", k.authData(rpID, 0x45, true)}, // UP, UV, AT
	})
	out, _ := json.Marshal(map[string]any{
		"id": b64u.EncodeToString(k.id), "rawId": b64u.EncodeToString(k.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64u.EncodeToString(clientData("webauthn.create", challenge, origin)),
			"attestationObject": b64u.EncodeToString(att),
			"transports":        []string{"internal"},
		},
	})
	return out
}

// get answers a sign-in challenge, signed with `signer` (the key's own, or a
// wrong one).
func (k *softKey) get(t *testing.T, rpID, challenge, origin string, signer *ecdsa.PrivateKey) json.RawMessage {
	t.Helper()
	return k.getAs(t, rpID, challenge, origin, signer, "")
}

// getAs is get with a user handle, as a discoverable passkey answers.
func (k *softKey) getAs(t *testing.T, rpID, challenge, origin string, signer *ecdsa.PrivateKey,
	userHandle string) json.RawMessage {
	t.Helper()
	flags := byte(0x05) // UP, UV
	if k.noUV {
		flags = 0x01
	}
	ad := k.authData(rpID, flags, false)
	cd := clientData("webauthn.get", challenge, origin)
	cdh := sha256.Sum256(cd)
	digest := sha256.Sum256(append(append([]byte{}, ad...), cdh[:]...))
	sig, err := ecdsa.SignASN1(rand.Reader, signer, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(map[string]any{
		"id": b64u.EncodeToString(k.id), "rawId": b64u.EncodeToString(k.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64u.EncodeToString(cd),
			"authenticatorData": b64u.EncodeToString(ad),
			"signature":         b64u.EncodeToString(sig),
			"userHandle":        b64u.EncodeToString([]byte(userHandle)),
		},
	})
	return out
}

// ── Helpers over the harness ────────────────────────────────────────────────

func challengeOf(t *testing.T, b map[string]any) string {
	t.Helper()
	pk, _ := b["publicKey"].(map[string]any)
	c, _ := pk["challenge"].(string)
	if c == "" {
		t.Fatalf("no challenge in %v", b)
	}
	return c
}

func postJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// addPasskey registers k on the signed-in account and returns the response.
func (th *tfHarness) addPasskey(sid string, k *softKey, name string) map[string]any {
	th.t.Helper()
	rec := th.do("POST", "/api/account/2fa/passkey/begin", `{"password":"`+tfPassword+`"}`, sid)
	if rec.Code != 200 {
		th.t.Fatalf("passkey begin: %d %s", rec.Code, rec.Body)
	}
	b := decode(th.t, rec)
	cred := k.create("localhost", challengeOf(th.t, b), "http://localhost")
	rec = th.do("POST", "/api/account/2fa/passkey/finish", postJSON(map[string]any{
		"ceremony": b["ceremony"], "name": name, "credential": cred}), sid)
	if rec.Code != 200 {
		th.t.Fatalf("passkey finish: %d %s", rec.Code, rec.Body)
	}
	return decode(th.t, rec)
}

// signInWithPasskey answers the second step with k, signed by signer.
func (th *tfHarness) signInWithPasskey(pending string, k *softKey, signer *ecdsa.PrivateKey) *httptest.ResponseRecorder {
	th.t.Helper()
	rec := th.do("POST", "/api/auth/2fa/passkey/begin", "", pending)
	if rec.Code != 200 {
		th.t.Fatalf("second-step passkey begin: %d %s", rec.Code, rec.Body)
	}
	answer := k.get(th.t, "localhost", challengeOf(th.t, decode(th.t, rec)), "http://localhost", signer)
	return th.do("POST", "/api/auth/2fa/passkey/finish", postJSON(map[string]any{"credential": answer}), pending)
}

func TestAPasskeyIsAddedAndThenSignsIn(t *testing.T) {
	th := newTFHarness(t)
	th.host = "localhost"
	k := newSoftKey(t)
	added := th.addPasskey(th.signIn(), k, "  My   laptop  ")
	if codes, _ := added["recoveryCodes"].([]any); len(codes) == 0 {
		t.Error("a first factor brought no recovery codes")
	}
	rows, err := th.db.PasskeysFor("u-1")
	if err != nil || len(rows) != 1 {
		t.Fatalf("passkeys stored: %v %v", rows, err)
	}
	if rows[0].RPID != "localhost" || rows[0].Name != "My laptop" {
		t.Errorf("stored as %+v", rows[0])
	}

	pending := th.password()
	b := decode(t, th.do("GET", "/api/auth/2fa/state", "", pending))
	if !strings.Contains(postJSON(b["methods"]), "passkey") {
		t.Errorf("the second step does not offer the passkey: %v", b)
	}
	k.count = 5
	rec := th.signInWithPasskey(pending, k, k.key)
	if rec.Code != 200 || cookieFrom(rec, "mikrodash_sid") == "" {
		t.Fatalf("a right passkey did not sign in: %d %s", rec.Code, rec.Body)
	}
	if rows, _ := th.db.PasskeysFor("u-1"); rows[0].LastUsedAt == nil ||
		!strings.Contains(rows[0].Credential, `"signCount":5`) {
		t.Errorf("the counter and last use were not written back: %+v", rows[0])
	}
}

func TestAPasskeySignedByAnotherKeyIsRefusedAndCounted(t *testing.T) {
	th := newTFHarness(t)
	th.host = "localhost"
	k := newSoftKey(t)
	th.addPasskey(th.signIn(), k, "key")
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	pending := th.password()
	k.count = 2
	rec := th.signInWithPasskey(pending, k, other)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("a forged signature answered %d %s", rec.Code, rec.Body)
	}
	id := strings.TrimPrefix(pending, tfCookieName+"=")
	th.srv.tf.mu.Lock()
	p := th.srv.tf.pending[id]
	th.srv.tf.mu.Unlock()
	if p == nil || p.tries != 1 {
		t.Errorf("the refused passkey did not count as one try: %+v", p)
	}
}

func TestAPasskeyWhoseCounterWentBackwardsIsRefused(t *testing.T) {
	th := newTFHarness(t)
	th.host = "localhost"
	k := newSoftKey(t)
	th.addPasskey(th.signIn(), k, "key")
	k.count = 9
	if rec := th.signInWithPasskey(th.password(), k, k.key); rec.Code != 200 {
		t.Fatalf("first use refused: %d %s", rec.Code, rec.Body)
	}
	k.count = 4
	if rec := th.signInWithPasskey(th.password(), k, k.key); rec.Code == 200 {
		t.Fatal("a passkey whose counter went backwards signed in")
	}
}

func TestPasskeysAreNotOfferedOnAnIPOrPlainHTTPHost(t *testing.T) {
	for _, host := range []string{"192.168.1.10:3081", "dash.example.com"} {
		th := newTFHarness(t)
		th.host = host
		sid := th.signIn()
		b := decode(t, th.do("GET", "/api/account/2fa", "", sid))
		if b["passkeyWhyNot"] == "" || b["passkeyHost"] != "" {
			t.Errorf("%s: passkeys offered: %v", host, b)
		}
		rec := th.do("POST", "/api/account/2fa/passkey/begin", `{"password":"`+tfPassword+`"}`, sid)
		if rec.Code == 200 {
			t.Errorf("%s: a passkey could be started", host)
		}
	}
}

func TestRemovingTheOnlyPasskeyRestoresThePasswordOnlySignIn(t *testing.T) {
	th := newTFHarness(t)
	th.host = "localhost"
	k := newSoftKey(t)
	sid := th.signIn()
	th.addPasskey(sid, k, "key")
	rows, _ := th.db.PasskeysFor("u-1")
	rec := th.do("POST", "/api/account/2fa/passkey/remove",
		postJSON(map[string]any{"password": tfPassword, "id": rows[0].CredID}), sid)
	if rec.Code != 200 {
		t.Fatalf("remove: %d %s", rec.Code, rec.Body)
	}
	if st, _ := th.db.TwoFactorStatusFor("u-1"); st.Any() || st.RecoveryLeft != 0 {
		t.Errorf("left behind: %+v", st)
	}
	if rec := th.do("POST", "/api/auth/login",
		`{"username":"someone","password":"`+tfPassword+`"}`); cookieFrom(rec, "mikrodash_sid") == "" {
		t.Errorf("the password alone does not sign in again: %s", rec.Body)
	}
}
