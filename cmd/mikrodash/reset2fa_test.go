package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mikrodash/internal/db"
)

func TestTheHostResetRemovesEverySecondFactorForOneUser(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{
		".secret":       "test-secret",
		"settings.json": `{"collectionMigrated":true}`,
		"routers.json":  `[]`,
		"users.json":    `[{"id":"u-1","username":"ops","role":"admin"},{"id":"u-2","username":"other","role":"admin"}]`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	d, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	_ = d.SetTOTP("u-1", "sealed")
	_ = d.ReplaceRecoveryCodes("u-1", []string{"a", "b"})
	_ = d.SetTOTP("u-2", "sealed")
	_ = d.Close()

	var out bytes.Buffer
	if code := resetTwoFactor([]string{"-data", dir, "-list"}, &out); code != 0 ||
		!strings.Contains(out.String(), "ops") || !strings.Contains(out.String(), "other") {
		t.Fatalf("-list: %d %q", code, out.String())
	}
	out.Reset()
	if code := resetTwoFactor([]string{"-data", dir, "-user", "nobody"}, &out); code == 0 {
		t.Fatal("an unknown user reported success")
	}
	out.Reset()
	if code := resetTwoFactor([]string{"-data", dir, "-user", "ops"}, &out); code != 0 {
		t.Fatalf("reset: %d %q", code, out.String())
	}

	d, err = db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if st, _ := d.TwoFactorStatusFor("u-1"); st.Any() || st.RecoveryLeft != 0 {
		t.Errorf("ops still has %+v", st)
	}
	if st, _ := d.TwoFactorStatusFor("u-2"); !st.TOTP {
		t.Error("another user's factor went too")
	}
}
