package rbac

import (
	"sort"
	"strings"
)

// Which settings only an administrator may change (GHSA-qj76-gf4p-xr3r).
//
// `POST /api/settings` is gated on `system:settings`, which a role can grant
// to a non-administrator. These settings are not preferences:
//
//   - THE AI AGENT (`ai…`). aiBaseUrl and aiTlsPin decide which host receives
//     the stored AI key as `Authorization: Bearer`: a delegate who could set
//     them could point the next AI request at a host they run and receive a
//     key no response shows them. aiConfirmWrites, aiAllowRawCommands and the
//     two prompts decide what the agent does on routers; the model, token cap
//     and overview interval decide what is spent on the administrator's key.
//   - ZERO-TOUCH PROVISIONING (`ztp…`). ztpEnabled opens a UDP port, and the
//     endpoints are written into every bootstrap script issued afterwards.
//   - THE RESTORE ADDRESS (backupBaseUrl), named in adminOnlySettings below.
//
// A PREFIX FIRST, AND A SHORT NAMED LIST ONLY FOR WHAT NO PREFIX FITS. The
// hand-kept masked list missed ztpPrivateKey for three months
// (GHSA-5v3x-5xv4-m49f); a new ai or ztp setting is covered here without
// anyone remembering to add it. The named list is held to real setting names
// by a test, because a rename is the way it would go stale.
//
// The fields are DROPPED rather than the request refused, as router writes
// do (StripPrivilegedRouterFields, GHSA-mcwr-rm79-fr4h): the Settings page
// saves the whole form and the rest of a delegate's save is legitimate.

// adminOnlySettings names the administrator-only settings that no prefix
// covers. Each one says why; TestEveryNamedAdministratorSettingIsARealSetting
// fails on a name the store no longer has, which is how a rename would
// otherwise drop the protection without a sound.
//
//   - backupBaseUrl. Where a restore tells the ROUTER to fetch the backup it
//     then loads with /system/backup/load, one-time token URL included. A
//     delegate who could move it could have the next restore load a backup of
//     their own making: every user, password and firewall rule on that router.
//     No page offers it, so dropping it costs a delegate nothing they could
//     see. Reported by Ugur Celik (ucsurf).
var adminOnlySettings = map[string]bool{
	"backupBaseUrl": true,
}

// privilegedSetting reports whether only an administrator may change `k`: a
// name in adminOnlySettings, or one the prefix rule catches.
func privilegedSetting(k string) bool {
	return adminOnlySettings[k] || privilegedPrefix(k)
}

// privilegedPrefix: `ai` or `ztp` followed by an upper-case letter, so a word
// that merely begins with those letters is not caught.
func privilegedPrefix(k string) bool {
	for _, p := range []string{"ai", "ztp"} {
		if rest, ok := strings.CutPrefix(k, p); ok && rest != "" && rest[0] >= 'A' && rest[0] <= 'Z' {
			return true
		}
	}
	return false
}

// StripPrivilegedSettingsFields removes the settings only a principal who can
// manage principals may change. It mutates `body` and reports which keys it
// dropped, sorted, so the caller can audit the attempt.
func StripPrivilegedSettingsFields(body map[string]any, mayManagePrincipals bool) []string {
	if body == nil || mayManagePrincipals {
		return nil
	}
	var dropped []string
	for k := range body {
		if privilegedSetting(k) {
			delete(body, k)
			dropped = append(dropped, k)
		}
	}
	sort.Strings(dropped)
	return dropped
}
