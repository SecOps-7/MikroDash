package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mikrodash/internal/db"
)

// dashLayoutServer is grantedServer with the grant chosen by the test: a role
// and, when scope is not empty, the one router it is held on.
func dashLayoutServer(t *testing.T, role, scope string) (*Server, http.Handler, string, *db.DB, string) {
	t.Helper()
	st := authFixtureWithRouters(t, "a-dash-layout-password")
	dbDir := t.TempDir()
	h, err := sql.Open("sqlite", filepath.Join(dbDir, "mikrodash.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.Exec(layoutDDL); err != nil {
		t.Fatal(err)
	}
	scopeType := "global"
	var scopeID any
	if scope != "" {
		scopeType, scopeID = "router", scope
	}
	if _, err := h.Exec(`INSERT INTO grants (principal_type, principal_id, scope_type, scope_id, role_id)
		VALUES ('user', 'u-1', ?, ?, ?)`, scopeType, scopeID, role); err != nil {
		t.Fatal(err)
	}
	_ = h.Close()
	d, err := db.Open(dbDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	navDBPath = filepath.Join(dbDir, "mikrodash.db")
	srv, err := New(st, Options{WebDir: t.TempDir(), AuditDB: d})
	if err != nil {
		t.Fatal(err)
	}
	handler := srv.Handler()
	rec := postLogin(handler, "someone", "a-dash-layout-password")
	if rec.Code != http.StatusOK {
		t.Fatalf("the fixture could not sign in: %d", rec.Code)
	}
	token := strings.SplitN(strings.TrimPrefix(rec.Header().Get("Set-Cookie"), "mikrodash_sid="), ";", 2)[0]
	return srv, handler, token, d, st.Dir
}

// assignLayout rewrites routers.json so r-A names layout id (0 for none).
func assignLayout(t *testing.T, dir string, id int64) {
	t.Helper()
	routers := []map[string]any{
		{"id": "r-A", "label": "A", "host": "10.0.0.1"},
		{"id": "r-B", "label": "B", "host": "10.0.0.2"},
		{"id": "r-lonely", "label": "C", "host": "10.0.0.3"},
	}
	if id > 0 {
		routers[0]["dashboardLayout"] = id
	}
	b, _ := json.Marshal(routers)
	if err := os.WriteFile(filepath.Join(dir, "routers.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

type layoutAnswer struct {
	Cards  []string   `json:"cards"`
	Source string     `json:"source"`
	Layout *layoutRef `json:"layout"`
}

func getLayout(t *testing.T, h http.Handler, token, rid string) layoutAnswer {
	t.Helper()
	rec := layoutReq(t, h, "GET", "/api/dashboard-layout?routerId="+rid, "", token)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET for %s answered %d %s", rid, rec.Code, rec.Body.String())
	}
	var a layoutAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	return a
}

// TestADeviceShowsTheFirstLayoutThatExists walks the resolution order up from
// nothing, one step at a time, and back down: own, assigned, default, shared,
// built-in. r-B, never assigned and never arranged, is the control throughout.
func TestADeviceShowsTheFirstLayoutThatExists(t *testing.T) {
	_, h, token, d, dir := dashLayoutServer(t, "viewer", "")
	want := func(rid, source, card string) {
		t.Helper()
		a := getLayout(t, h, token, rid)
		got := ""
		if len(a.Cards) > 0 {
			got = a.Cards[0]
		}
		if a.Source != source || got != card {
			t.Errorf("%s shows %s %q, want %s %q", rid, a.Source, got, source, card)
		}
	}
	want("r-A", "builtin", "")

	if err := d.SetLayout(db.SharedLayoutUser, "dashboard", map[string]any{"cards": []string{"shared"}}); err != nil {
		t.Fatal(err)
	}
	want("r-A", "shared", "shared")

	if rec := layoutReq(t, h, "PUT", "/api/dashboard-layout/default", `{"cards":["mine"]}`, token); rec.Code != http.StatusOK {
		t.Fatalf("save as default answered %d", rec.Code)
	}
	want("r-A", "default", "mine")

	id, err := d.CreateDashLayout("Switch", map[string]any{"cards": []string{"switch"}}, "u-9")
	if err != nil {
		t.Fatal(err)
	}
	assignLayout(t, dir, id)
	want("r-A", "assigned", "switch")
	want("r-B", "default", "mine")
	if a := getLayout(t, h, token, "r-A"); a.Layout == nil || a.Layout.Name != "Switch" {
		t.Errorf("the assigned layout was not named: %+v", a.Layout)
	}

	if rec := layoutReq(t, h, "POST", "/api/dashboard-layout", `{"routerId":"r-A","cards":["arranged"]}`, token); rec.Code != http.StatusOK {
		t.Fatalf("save answered %d", rec.Code)
	}
	want("r-A", "own", "arranged")
	want("r-B", "default", "mine")
	if a := getLayout(t, h, token, "r-A"); a.Layout == nil {
		t.Error("an own arrangement hid which layout the device is assigned")
	}

	if rec := layoutReq(t, h, "DELETE", "/api/dashboard-layout?routerId=r-A", "", token); rec.Code != http.StatusOK {
		t.Fatalf("reset answered %d", rec.Code)
	}
	want("r-A", "assigned", "switch")

	// A DELETED LAYOUT IS NO LAYOUT, though r-A still names it.
	if _, err := d.DeleteDashLayout(id); err != nil {
		t.Fatal(err)
	}
	want("r-A", "default", "mine")
}

// TestTheDeviceLayoutIsScopedToTheDevice: dashboard read on r-A only. r-B is
// refused for read, save and reset, and a malformed id is refused the same way,
// so the answer says nothing about which devices exist (#108).
func TestTheDeviceLayoutIsScopedToTheDevice(t *testing.T) {
	_, h, token, _, _ := dashLayoutServer(t, "viewer", "r-A")
	if rec := layoutReq(t, h, "GET", "/api/dashboard-layout?routerId=r-A", "", token); rec.Code != http.StatusOK {
		t.Fatalf("the granted device answered %d", rec.Code)
	}
	for _, c := range []struct{ method, url, body string }{
		{"GET", "/api/dashboard-layout?routerId=r-B", ""},
		{"GET", "/api/dashboard-layout?routerId=../etc", ""},
		{"POST", "/api/dashboard-layout", `{"routerId":"r-B","cards":[]}`},
		{"POST", "/api/dashboard-layout", `{"routerId":"../etc","cards":[]}`},
		{"DELETE", "/api/dashboard-layout?routerId=r-B", ""},
	} {
		if rec := layoutReq(t, h, c.method, c.url, c.body, token); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s answered %d, want 403", c.method, c.url, rec.Code)
		}
	}
}

// TestTheLibraryIsWrittenByDeviceManagersOnly: a viewer reads the list and may
// not write it; a person who may manage one device may.
func TestTheLibraryIsWrittenByDeviceManagersOnly(t *testing.T) {
	_, h, token, _, _ := dashLayoutServer(t, "viewer", "")
	rec := layoutReq(t, h, "GET", "/api/dashboard-layouts", "", token)
	if rec.Code != http.StatusOK || !bytes.Contains(rec.Body.Bytes(), []byte(`"mayManage":false`)) {
		t.Errorf("a viewer's list: %d %s", rec.Code, rec.Body.String())
	}
	if rec := layoutReq(t, h, "POST", "/api/dashboard-layouts", `{"name":"Mine","cards":[]}`, token); rec.Code != http.StatusForbidden {
		t.Errorf("a viewer created a layout: %d", rec.Code)
	}

	_, h, token, _, dir := dashLayoutServer(t, "devmgr", "r-A")
	rec = layoutReq(t, h, "POST", "/api/dashboard-layouts", `{"name":" Switch ","cards":["a"]}`, token)
	if rec.Code != http.StatusOK {
		t.Fatalf("a device manager could not create: %d %s", rec.Code, rec.Body.String())
	}
	var made struct{ ID int64 }
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	if rec := layoutReq(t, h, "POST", "/api/dashboard-layouts", `{"name":"switch","cards":[]}`, token); rec.Code != http.StatusConflict {
		t.Errorf("a duplicate name answered %d, want 409", rec.Code)
	}
	for _, bad := range []string{`{"name":"","cards":[]}`, `{"name":"x","cards":"a"}`, `{"name":"a\u0007b","cards":[]}`} {
		if rec := layoutReq(t, h, "POST", "/api/dashboard-layouts", bad, token); rec.Code != http.StatusBadRequest {
			t.Errorf("%s answered %d, want 400", bad, rec.Code)
		}
	}
	assignLayout(t, dir, made.ID)
	rec = layoutReq(t, h, "GET", "/api/dashboard-layouts", "", token)
	if !bytes.Contains(rec.Body.Bytes(), []byte(`"devices":1`)) ||
		!bytes.Contains(rec.Body.Bytes(), []byte(`"name":"Switch"`)) ||
		!bytes.Contains(rec.Body.Bytes(), []byte(`"mayManage":true`)) {
		t.Errorf("the list: %s", rec.Body.String())
	}
	url := "/api/dashboard-layouts/" + jsonNum(made.ID)
	if rec := layoutReq(t, h, "PUT", url, `{"name":"Switches"}`, token); rec.Code != http.StatusOK {
		t.Errorf("rename answered %d", rec.Code)
	}
	if rec := layoutReq(t, h, "DELETE", url, "", token); rec.Code != http.StatusOK {
		t.Errorf("delete answered %d", rec.Code)
	}
	if rec := layoutReq(t, h, "DELETE", url, "", token); rec.Code != http.StatusNotFound {
		t.Errorf("a second delete answered %d, want 404", rec.Code)
	}
}

func jsonNum(n int64) string { b, _ := json.Marshal(n); return string(b) }

// TestAShareCarriesTheSharedDevicesLayout: a dashboard share snapshots what
// the creator sees ON THAT DEVICE, so a share of a switch does not carry the
// router's arrangement (#181).
func TestAShareCarriesTheSharedDevicesLayout(t *testing.T) {
	srv, h, token, _, _ := dashLayoutServer(t, "viewer", "")
	for _, c := range []struct{ method, url, body string }{
		{"PUT", "/api/dashboard-layout/default", `{"cards":["default"]}`},
		{"POST", "/api/dashboard-layout", `{"routerId":"r-B","cards":["switch"]}`},
	} {
		if rec := layoutReq(t, h, c.method, c.url, c.body, token); rec.Code != http.StatusOK {
			t.Fatalf("%s %s answered %d", c.method, c.url, rec.Code)
		}
	}
	sess := &Session{Username: "someone"}
	if got := srv.shareLayout("mine", sess, "r-B"); !strings.Contains(got, "switch") {
		t.Errorf("a share of r-B carried %q", got)
	}
	if got := srv.shareLayout("mine", sess, "r-A"); !strings.Contains(got, "default") {
		t.Errorf("a share of r-A carried %q", got)
	}
}

// TestALayoutUsedOutsideYourScopeIsNotYoursToChange: a manager of r-A alone
// may create layouts, but may not rename, update or delete one that r-B uses,
// since that would change what r-B shows people they cannot manage. And the
// device count covers only devices the caller can read.
func TestALayoutUsedOutsideYourScopeIsNotYoursToChange(t *testing.T) {
	_, h, token, d, dir := dashLayoutServer(t, "devmgr", "r-A")
	id, err := d.CreateDashLayout("Switch", map[string]any{"cards": []string{}}, "u-9")
	if err != nil {
		t.Fatal(err)
	}
	routers := `[{"id":"r-A","label":"A","host":"10.0.0.1"},
	  {"id":"r-B","label":"B","host":"10.0.0.2","dashboardLayout":` + jsonNum(id) + `},
	  {"id":"r-lonely","label":"C","host":"10.0.0.3"}]`
	if err := os.WriteFile(filepath.Join(dir, "routers.json"), []byte(routers), 0o600); err != nil {
		t.Fatal(err)
	}
	url := "/api/dashboard-layouts/" + jsonNum(id)
	for _, c := range []struct{ method, body string }{{"PUT", `{"name":"Mine now"}`}, {"DELETE", ""}} {
		if rec := layoutReq(t, h, c.method, url, c.body, token); rec.Code != http.StatusForbidden {
			t.Errorf("%s of a layout r-B uses answered %d, want 403", c.method, rec.Code)
		}
	}
	if l, _ := d.DashLayoutByID(id); l == nil || l.Name != "Switch" {
		t.Errorf("the layout changed anyway: %+v", l)
	}
	rec := layoutReq(t, h, "GET", "/api/dashboard-layouts", "", token)
	if !bytes.Contains(rec.Body.Bytes(), []byte(`"devices":0`)) {
		t.Errorf("the count included a device outside the caller's scope: %s", rec.Body.String())
	}
}
