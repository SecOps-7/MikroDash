package rbac

import (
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

func TestAnAdministratorKeepsEverySetting(t *testing.T) {
	body := map[string]any{"aiBaseUrl": "x", "ztpEnabled": true}
	if got := StripPrivilegedSettingsFields(body, true); got != nil || len(body) != 2 {
		t.Errorf("dropped %v from an administrator's save", got)
	}
}
