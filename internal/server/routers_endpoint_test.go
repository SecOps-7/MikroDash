package server

import (
	"net/http"
	"testing"
)

// A DELEGATE CANNOT MOVE A DEVICE OR CHANGE ITS LOGIN (GHSA-mcwr-rm79-fr4h).
//
// carol holds write on the Devices page scoped to r1, which confers
// `router:manage` there and nothing else. That let her point r1, a device with
// its own credential (no login profile: the default), at a host she ran;
// MikroDash reconnected and sent her its RouterOS password, which every
// response shows only as a mask. Each field that decides where the password
// goes, or which account MikroDash signs in as, is now refused as a change.
func TestADelegateCannotMoveADeviceOrChangeItsLogin(t *testing.T) {
	for _, body := range []string{
		`{"host":"127.0.0.1"}`,
		`{"port":9902}`,
		`{"tls":true}`,
		`{"tlsInsecure":true}`,
		`{"username":"admin"}`,
		`{"password":"a-new-one"}`,
		`{"label":"Renamed","host":"203.0.113.9","port":8728}`,
	} {
		_, mux, dir := scopedRoutersServer(t)
		w := routerPut(mux, "r1", body, authed)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: answered %d %s, want 403", body, w.Code, w.Body.String())
		}
		got := routerByID(t, dir, "r1")
		if got["host"] != "198.51.100.1" || got["port"] != float64(8728) || got["username"] != "u" ||
			got["label"] != "One" || got["tls"] == true || got["tlsInsecure"] == true || got["password"] != "" {
			t.Errorf("%s: the record changed anyway: %v", body, got)
		}
	}
}

// TestADelegatesOrdinaryEditStillApplies. The device dialog sends the whole
// form, connection fields included, so values equal to the stored ones are not
// a change: a delegate renaming the device is not refused for the host it
// echoed back.
func TestADelegatesOrdinaryEditStillApplies(t *testing.T) {
	_, mux, dir := scopedRoutersServer(t)
	w := routerPut(mux, "r1", `{"label":"Renamed","host":"198.51.100.1","port":8728,`+
		`"tls":false,"tlsInsecure":false,"username":"u","password":"••••••••"}`, authed)
	if w.Code != http.StatusOK {
		t.Fatalf("answered %d %s: echoing the stored endpoint is not a change", w.Code, w.Body.String())
	}
	if got := routerByID(t, dir, "r1"); got["label"] != "Renamed" || got["host"] != "198.51.100.1" {
		t.Errorf("the edit did not apply as it should: %v", got)
	}
}

// TestAnAdministratorMayStillMoveADevice: the refusal is the delegate's, not
// everybody's. Control for the test above it.
func TestAnAdministratorMayStillMoveADevice(t *testing.T) {
	adminSess := &Session{Username: "admin"}
	adminSrv, mux, dir := routersServer(t, adminSess, "")
	signedInAdmin(t, adminSrv, adminSess)
	w := routerPut(mux, "r1", `{"host":"203.0.113.9","port":8729,"tls":true}`, authed)
	if w.Code != http.StatusOK {
		t.Fatalf("answered %d %s", w.Code, w.Body.String())
	}
	if got := routerByID(t, dir, "r1"); got["host"] != "203.0.113.9" || got["port"] != float64(8729) {
		t.Errorf("an administrator's move did not apply: %v", got)
	}
}

// A LOOK-ALIKE KEY IS NOT A WAY ROUND THE REFUSAL (GHSA-pc5f-rxwc-x66p).
//
// encoding/json reads `"hoſt"` (U+017F, long s) and `"HOST"` as `host`, and
// the Kelvin sign in `"\u212Aind"` as `kind`; every check above compared keys
// exactly. The report's three bodies and two more: none may reach the record,
// whatever the route answers, and none may be stored to win a later decode.
func TestADelegateCannotMoveADeviceWithALookalikeKey(t *testing.T) {
	for _, body := range []string{
		`{"ho\u017ft":"127.0.0.1"}`,
		`{"u\u017fername":"evil-user"}`,
		`{"tl\u017f":true}`,
		`{"HOST":"127.0.0.1"}`,
		`{"\u212aind":"swos"}`,
	} {
		_, mux, dir := scopedRoutersServer(t)
		w := routerPut(mux, "r1", body, authed)
		if w.Code >= 500 {
			t.Errorf("%s: answered %d %s", body, w.Code, w.Body.String())
		}
		got := routerByID(t, dir, "r1")
		for k := range got {
			switch k {
			case "ho\u017ft", "u\u017fername", "tl\u017f", "HOST", "\u212aind":
				t.Errorf("%s: the look-alike key %q was stored", body, k)
			}
		}
		if got["host"] != "198.51.100.1" || got["username"] != "u" || got["tls"] == true {
			t.Errorf("%s: the record changed: %v", body, got)
		}
	}
}

// TestADeviceManagerAssignsADashboardLayout (#181): `dashboardLayout` is a
// device setting under the same `router:manage` as the label. It is stored as
// a number whatever the form sent, and anything that is not a positive id
// clears it rather than storing something the typed decode would choke on.
func TestADeviceManagerAssignsADashboardLayout(t *testing.T) {
	_, mux, dir := scopedRoutersServer(t)
	for _, c := range []struct {
		body string
		want any
	}{
		{`{"dashboardLayout":3}`, float64(3)},
		{`{"dashboardLayout":"7"}`, float64(7)},
		{`{"dashboardLayout":"switch"}`, nil},
		{`{"dashboardLayout":4}`, float64(4)},
		{`{"dashboardLayout":0}`, nil},
	} {
		if w := routerPut(mux, "r1", c.body, authed); w.Code != http.StatusOK {
			t.Fatalf("%s: answered %d %s", c.body, w.Code, w.Body.String())
		}
		if got := routerByID(t, dir, "r1")["dashboardLayout"]; got != c.want {
			t.Errorf("%s: stored %v (%T), want %v", c.body, got, got, c.want)
		}
	}
}

// AN EDIT CANNOT CHANGE A DEVICE'S ID (GHSA-rq6x-66j7-jp8p).
//
// Grants, sessions and history are keyed by the id. carol may edit r1, and
// `{"id":"r2"}` on r1 left two records called r2: grants resolve the first
// one (hers, in her site) while the live connection under that id was the
// other site's router, so her role on her own device reached a device she
// may only read. The id is minted once and no edit, a delegate's or an
// administrator's, may change it; the rest of the edit still applies.
func TestAnEditCannotChangeADevicesID(t *testing.T) {
	adminSess := &Session{Username: "admin"}
	for _, c := range []struct {
		who string
		mux func(t *testing.T) (*http.ServeMux, string)
	}{
		{"a delegate", func(t *testing.T) (*http.ServeMux, string) {
			_, mux, dir := scopedRoutersServer(t)
			return mux, dir
		}},
		{"an administrator", func(t *testing.T) (*http.ServeMux, string) {
			srv, mux, dir := routersServer(t, adminSess, "")
			signedInAdmin(t, srv, adminSess)
			return mux, dir
		}},
	} {
		for _, body := range []string{
			`{"id":"r2","label":"Renamed"}`,
			`{"id":null,"label":"Renamed"}`,
			`{"label":"Renamed","id":"r-new"}`,
		} {
			mux, dir := c.mux(t)
			w := routerPut(mux, "r1", body, authed)
			if w.Code != http.StatusOK {
				t.Errorf("%s, %s: answered %d %s", c.who, body, w.Code, w.Body.String())
			}
			var ids []any
			for _, r := range routerFile(t, dir) {
				ids = append(ids, r["id"])
			}
			if len(ids) != 2 || ids[0] != "r1" || ids[1] != "r2" {
				t.Errorf("%s, %s: the ids are now %v, want [r1 r2]", c.who, body, ids)
			}
			if got := routerByID(t, dir, "r1"); got["label"] != "Renamed" {
				t.Errorf("%s, %s: the rest of the edit did not apply: %v", c.who, body, got)
			}
			if got := routerByID(t, dir, "r2"); got["label"] != "Two" {
				t.Errorf("%s, %s: the other device changed: %v", c.who, body, got)
			}
		}
	}
}
