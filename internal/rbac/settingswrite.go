package rbac

// Which settings only an administrator may change (GHSA-qj76-gf4p-xr3r).
//
// `POST /api/settings` is gated on `system:settings`, which a role can grant
// to a non-administrator. Most settings are preferences, but a few decide
// WHERE MikroDash sends a secret, or where routers are told to connect:
//
//   - aiBaseUrl and aiTlsPin decide which host receives the stored AI key as
//     `Authorization: Bearer`. A delegate who could set them could point the
//     next AI request at a host they run and receive a key no response shows
//     them. aiApiKey itself is the credential.
//   - ztpEndpoint and ztpLanUrl are written into every bootstrap script
//     issued after the change, so they decide where an enrolling router
//     connects.
//
// The rule is the router write's (StripPrivilegedRouterFields, and
// GHSA-mcwr-rm79-fr4h): whoever may not manage principals may not move a
// credential's destination. The fields are DROPPED rather than the request
// refused, because the Settings page saves the whole form and the rest of a
// delegate's save is legitimate.
var privilegedSettingsFields = []string{
	"aiBaseUrl", "aiTlsPin", "aiApiKey", "ztpEndpoint", "ztpLanUrl",
}

// StripPrivilegedSettingsFields removes the settings only a principal who can
// manage principals may change. It mutates `body` and reports which keys it
// dropped, so the caller can audit the attempt.
func StripPrivilegedSettingsFields(body map[string]any, mayManagePrincipals bool) []string {
	if body == nil || mayManagePrincipals {
		return nil
	}
	var dropped []string
	for _, k := range privilegedSettingsFields {
		if _, ok := body[k]; ok {
			delete(body, k)
			dropped = append(dropped, k)
		}
	}
	return dropped
}
