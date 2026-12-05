package db

import "testing"

func TestTheTOTPStepOnlyMovesForward(t *testing.T) {
	d := openTest(t, t.TempDir())
	if _, ok, err := d.TOTPFor("u1"); err != nil || ok {
		t.Fatalf("a user with nothing set up has a TOTP row: %v %v", ok, err)
	}
	if err := d.SetTOTP("u1", "sealed"); err != nil {
		t.Fatal(err)
	}
	if ok, err := d.AdvanceTOTPStep("u1", 100); err != nil || !ok {
		t.Fatalf("first step refused: %v %v", ok, err)
	}
	for _, step := range []int64{100, 99} {
		if ok, _ := d.AdvanceTOTPStep("u1", step); ok {
			t.Errorf("step %d accepted after 100: a replay", step)
		}
	}
	if ok, _ := d.AdvanceTOTPStep("u1", 101); !ok {
		t.Error("the next step was refused")
	}
	// A new secret is a new sequence, so its guard starts again.
	if err := d.SetTOTP("u1", "sealed2"); err != nil {
		t.Fatal(err)
	}
	row, ok, _ := d.TOTPFor("u1")
	if !ok || row.SecretEnc != "sealed2" || row.LastStep != 0 {
		t.Errorf("after re-enrolment: %+v", row)
	}
}

func TestARecoveryCodeIsSpentOnceAndARegenerationRetiresTheOldSet(t *testing.T) {
	d := openTest(t, t.TempDir())
	if err := d.ReplaceRecoveryCodes("u1", []string{"h1", "h2", "h3"}); err != nil {
		t.Fatal(err)
	}
	if ok, _ := d.UseRecoveryCode("u1", "h2", "198.51.100.7"); !ok {
		t.Fatal("a fresh code was refused")
	}
	if ok, _ := d.UseRecoveryCode("u1", "h2", "198.51.100.7"); ok {
		t.Fatal("a spent code was accepted again")
	}
	if ok, _ := d.UseRecoveryCode("u2", "h1", ""); ok {
		t.Fatal("another user's code was accepted")
	}
	if n, _ := d.RecoveryCodesLeft("u1"); n != 2 {
		t.Errorf("%d left, want 2", n)
	}
	if err := d.ReplaceRecoveryCodes("u1", []string{"h9"}); err != nil {
		t.Fatal(err)
	}
	if ok, _ := d.UseRecoveryCode("u1", "h1", ""); ok {
		t.Error("a code from the retired set still works")
	}
}

func TestDeletingTwoFactorLeavesNothingBehind(t *testing.T) {
	d := openTest(t, t.TempDir())
	_ = d.SetTOTP("u1", "sealed")
	_ = d.ReplaceRecoveryCodes("u1", []string{"a", "b"})
	_ = d.SetTOTP("u2", "other")
	removed, err := d.DeleteTwoFactor("u1")
	if err != nil {
		t.Fatal(err)
	}
	if removed["user_totp"] != 1 || removed["user_recovery_codes"] != 2 {
		t.Errorf("removed %v", removed)
	}
	// Read every table the list names, not the status helper, so a table
	// added later and forgotten here fails this test rather than hiding.
	for _, table := range twoFactorUserTables {
		var n int
		if err := d.sql.QueryRow(`SELECT COUNT(*) FROM ` + table + ` WHERE user_id = 'u1'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Errorf("%s still holds %d rows for u1", table, n)
		}
	}
	if st, _ := d.TwoFactorStatusFor("u2"); !st.TOTP {
		t.Error("another user's factor went with it")
	}
}

func TestTwoFactorSettingsRoundTrip(t *testing.T) {
	d := openTest(t, t.TempDir())
	if v, err := d.TwoFactorSetting("required"); err != nil || v != "" {
		t.Fatalf("unset: %q %v", v, err)
	}
	_ = d.SetTwoFactorSetting("required", "1")
	_ = d.SetTwoFactorSetting("required", "0")
	if v, _ := d.TwoFactorSetting("required"); v != "0" {
		t.Errorf("got %q", v)
	}
}
