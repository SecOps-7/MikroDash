package rbac

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// TestEveryAIAndZeroTouchSettingIsAdministratorOnly: the rule is the prefix,
// so a setting added later is covered, and a word that only begins with the
// same letters is not.
func TestEveryAIAndZeroTouchSettingIsAdministratorOnly(t *testing.T) {
	body := map[string]any{"aiBaseUrl": "x", "aiNewThing": 1, "ztpEndpoint": "x", "ztpFuture": true,
		"topN": 30, "aim": "x", "ztp": "x", "dbAiRetentionDays": 30}
	got := StripPrivilegedSettingsFields(body, false)
	if want := []string{"aiBaseUrl", "aiNewThing", "ztpEndpoint", "ztpFuture"}; !reflect.DeepEqual(got, want) {
		t.Errorf("dropped %v, want %v", got, want)
	}
	for _, k := range []string{"topN", "aim", "ztp", "dbAiRetentionDays"} {
		if _, ok := body[k]; !ok {
			t.Errorf("%s was dropped, and it is not an AI or zero-touch setting", k)
		}
	}
}

// TestTheRestoreAddressIsAdministratorOnly: backupBaseUrl is where a restore
// tells the ROUTER to fetch the backup it then loads, token URL included. A
// delegate who could move it could have the next restore load a backup of
// their own making.
func TestTheRestoreAddressIsAdministratorOnly(t *testing.T) {
	body := map[string]any{"backupBaseUrl": "http://attacker.example", "topN": 30}
	got := StripPrivilegedSettingsFields(body, false)
	if want := []string{"backupBaseUrl"}; !reflect.DeepEqual(got, want) {
		t.Errorf("dropped %v, want %v", got, want)
	}
	if _, ok := body["topN"]; !ok {
		t.Error("topN was dropped with it")
	}
}

// TestEveryNamedAdministratorSettingIsARealSetting: the named list is the one
// place a renamed key would silently stop being protected, so each name must
// still be a setting the store knows.
func TestEveryNamedAdministratorSettingIsARealSetting(t *testing.T) {
	raw, err := os.ReadFile("../store/settings_tables.json")
	if err != nil {
		t.Fatal(err)
	}
	var tables struct {
		DefaultsOrder []string `json:"defaultsOrder"`
	}
	if err := json.Unmarshal(raw, &tables); err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{}
	for _, k := range tables.DefaultsOrder {
		known[k] = true
	}
	for k := range adminOnlySettings {
		if !known[k] {
			t.Errorf("%s is named administrator-only but is not a setting", k)
		}
		if privilegedPrefix(k) {
			t.Errorf("%s is already covered by the ai/ztp prefix; naming it too is a second rule for one key", k)
		}
	}
}

func TestAnAdministratorKeepsEverySetting(t *testing.T) {
	body := map[string]any{"aiBaseUrl": "x", "ztpEnabled": true, "backupBaseUrl": "x"}
	if got := StripPrivilegedSettingsFields(body, true); got != nil || len(body) != 3 {
		t.Errorf("dropped %v from an administrator's save", got)
	}
}
