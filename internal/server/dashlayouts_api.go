package server

// The dashboard's layout, per person and per device (#181).
//
// What a person P sees on device D is the first of
//
//  1. P's own arrangement for D      (user_device_layouts)       source "own"
//  2. the named layout D is assigned (dashboard_layouts, by id) source "assigned"
//  3. P's default                    (user_layouts 'dashboard')  source "default"
//  4. the shared row                 (user_layouts '_shared')    source "shared"
//  5. the page's built-in layout     (no cards in the answer)    source "builtin"
//
// Every drag saves step 1, so arranging a device never changes anybody else's
// view. Named layouts change only through the library routes below, for people
// who may manage at least one device.
//
// ── SCOPED TO THE DEVICE, AS THE TOPOLOGY LAYOUT IS ─────────────────────────
//
// A read or write naming a router asks `CanPage(dashboard, read, router)`, not
// `CanPageAnywhere`: these rows carry a router, and an unscoped check would be
// the cross-router probe #108 closed for Topology. The check comes before the
// router id is validated, so a refusal says nothing about whether the device
// exists.

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"mikrodash/internal/audit"
	"mikrodash/internal/db"
	"mikrodash/internal/safe"
	"mikrodash/internal/topology"
)

func (s *Server) registerDashLayouts(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/dashboard-layout", s.dashboardLayoutGet)
	mux.HandleFunc("POST /api/dashboard-layout", s.dashboardLayoutSave)
	mux.HandleFunc("DELETE /api/dashboard-layout", s.dashboardLayoutReset)
	mux.HandleFunc("PUT /api/dashboard-layout/default", s.dashboardLayoutDefault)
	mux.HandleFunc("GET /api/dashboard-layouts", s.dashLayoutsList)
	mux.HandleFunc("POST /api/dashboard-layouts", s.dashLayoutsCreate)
	mux.HandleFunc("PUT /api/dashboard-layouts/{id}", s.dashLayoutsUpdate)
	mux.HandleFunc("DELETE /api/dashboard-layouts/{id}", s.dashLayoutsDelete)
}

// layoutRef names the layout assigned to a device.
type layoutRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// resolvedLayout is what a device shows a person, and why.
type resolvedLayout struct {
	Blob   json.RawMessage // {"cards": [...]}, nil for the built-in layout
	Source string
	Layout *layoutRef // the device's assigned layout, whichever step won
}

// resolveDashLayout walks the order in the file header. An empty routerID
// skips the two device steps: a dashboard with no device yet.
func (s *Server) resolveDashLayout(userID, routerID string) resolvedLayout {
	var out resolvedLayout
	var assigned json.RawMessage
	if routerID != "" {
		if rec := s.deviceRecord(routerID); rec != nil && rec.DashboardLayout > 0 {
			l, err := s.auditDB.DashLayoutByID(rec.DashboardLayout)
			if err != nil {
				log.Printf("[layouts] layout %d for %s: %v", rec.DashboardLayout, routerID, err)
			}
			// A DELETED LAYOUT IS NO LAYOUT: the device reads as unassigned
			// until somebody picks another.
			if l != nil && l.Data != nil {
				out.Layout = &layoutRef{ID: l.ID, Name: l.Name}
				assigned = l.Data
			}
		}
		if userID != "" {
			if own, _ := s.auditDB.DeviceLayout(userID, routerID); own != nil {
				out.Blob, out.Source = own, "own"
				return out
			}
		}
		if assigned != nil {
			out.Blob, out.Source = assigned, "assigned"
			return out
		}
	}
	if userID != "" {
		if def, _ := s.auditDB.Layout(userID, "dashboard"); def != nil {
			out.Blob, out.Source = def, "default"
			return out
		}
	}
	if shared, _ := s.auditDB.Layout(db.SharedLayoutUser, "dashboard"); shared != nil {
		out.Blob, out.Source = shared, "shared"
		return out
	}
	out.Source = "builtin"
	return out
}

// cardsOf is the `cards` array inside a stored blob, or nil.
func cardsOf(blob json.RawMessage) json.RawMessage {
	var b struct {
		Cards json.RawMessage `json:"cards"`
	}
	if json.Unmarshal(blob, &b) != nil || !isJSONArray(b.Cards) {
		return nil
	}
	return b.Cards
}

// mayUseDashboardOn is the scoped check. An empty router id falls back to the
// unscoped one, which is all a device-less dashboard can ask.
func (s *Server) mayUseDashboardOn(w http.ResponseWriter, sess *Session, routerID string) bool {
	if routerID == "" {
		return s.mayUseDashboard(w, sess)
	}
	if !permitted(s.rbac.CanPage(s.userIDFor(sess.Username), "dashboard", "read", routerID)) {
		writeJSONErr(w, http.StatusForbidden, "Not permitted")
		return false
	}
	return true
}

// readCards decodes a body with the limit the dashboard route has always had.
func readCards(w http.ResponseWriter, r *http.Request, body any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(body); err != nil {
		writeJSON400OK(w)
		return false
	}
	return true
}

func (s *Server) dashboardLayoutGet(w http.ResponseWriter, r *http.Request) {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return
	}
	rid := r.URL.Query().Get("routerId")
	if !s.mayUseDashboardOn(w, sess, rid) {
		return
	}
	if rid != "" && !topology.IsValidRouterID(rid) {
		writeJSON400OK(w)
		return
	}
	// A READ FAILURE IS THE BUILT-IN LAYOUT, never a 500: the dashboard renders
	// its default arrangement and says nothing, as it always has.
	res := s.resolveDashLayout(s.layoutUser(sess), rid)
	writeJSON(w, map[string]any{"cards": cardsOf(res.Blob), "source": res.Source, "layout": res.Layout})
}

// dashboardLayoutSave stores what the person left the device looking like.
// `cards` must be an array and is the only field kept. Without a router it is
// refused rather than writing their default by accident: "Save as my default"
// is its own route.
func (s *Server) dashboardLayoutSave(w http.ResponseWriter, r *http.Request) {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return
	}
	var body struct {
		RouterID string          `json:"routerId"`
		Cards    json.RawMessage `json:"cards"`
	}
	if !readCards(w, r, &body) {
		return
	}
	// PERMISSION FIRST, then the shape: a caller with no dashboard at all is
	// told 403 whatever it sent.
	if !s.mayUseDashboardOn(w, sess, body.RouterID) {
		return
	}
	if body.RouterID == "" {
		writeJSON400OK(w)
		return
	}
	if !topology.IsValidRouterID(body.RouterID) || !isJSONArray(body.Cards) {
		writeJSON400OK(w)
		return
	}
	user := s.layoutUser(sess)
	if user == "" {
		writeJSONErr(w, http.StatusUnauthorized, "not signed in")
		return
	}
	if err := s.auditDB.SetDeviceLayout(user, body.RouterID, map[string]any{"cards": body.Cards}); err != nil {
		writeJSON500OK(w)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "layout.update", TargetType: "layout", TargetName: "dashboard",
		RouterID: body.RouterID,
	})
	writeJSON(w, map[string]any{"ok": true})
}

// dashboardLayoutReset is Reset: the person's arrangement for the device goes,
// and the device shows its assigned layout or their default again.
func (s *Server) dashboardLayoutReset(w http.ResponseWriter, r *http.Request) {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return
	}
	rid := r.URL.Query().Get("routerId")
	if !s.mayUseDashboardOn(w, sess, rid) {
		return
	}
	if rid == "" || !topology.IsValidRouterID(rid) {
		writeJSON400OK(w)
		return
	}
	user := s.layoutUser(sess)
	if user == "" {
		writeJSONErr(w, http.StatusUnauthorized, "not signed in")
		return
	}
	if _, err := s.auditDB.DeleteDeviceLayout(user, rid); err != nil {
		writeJSON500OK(w)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "layout.reset", TargetType: "layout", TargetName: "dashboard", RouterID: rid,
	})
	writeJSON(w, map[string]any{"ok": true})
}

// dashboardLayoutDefault is "Save as my default": today's user_layouts row.
func (s *Server) dashboardLayoutDefault(w http.ResponseWriter, r *http.Request) {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return
	}
	if !s.mayUseDashboard(w, sess) {
		return
	}
	var body struct {
		Cards json.RawMessage `json:"cards"`
	}
	if !readCards(w, r, &body) {
		return
	}
	if !isJSONArray(body.Cards) {
		writeJSON400OK(w)
		return
	}
	user := s.layoutUser(sess)
	if user == "" {
		writeJSONErr(w, http.StatusUnauthorized, "not signed in")
		return
	}
	if err := s.auditDB.SetLayout(user, "dashboard", map[string]any{"cards": body.Cards}); err != nil {
		writeJSON500OK(w)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "layout.update", TargetType: "layout", TargetName: "dashboard default",
	})
	writeJSON(w, map[string]any{"ok": true})
}

// ── the library ─────────────────────────────────────────────────────────────

// mayManageAnyDevice: the library is written by somebody who may edit at least
// one device's settings, the permission that assigns a layout in the first
// place. Fails closed with the per-device check it is made of.
func (s *Server) mayManageAnyDevice(sess *Session) bool {
	if s.store == nil {
		return false
	}
	devs, _ := s.store.Devices()
	for _, d := range devs {
		if s.mayManageRouter(sess, d.ID) {
			return true
		}
	}
	return false
}

func (s *Server) dashLayoutsList(w http.ResponseWriter, r *http.Request) {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return
	}
	if !s.mayUseDashboard(w, sess) {
		return
	}
	all, err := s.auditDB.DashLayouts()
	if err != nil {
		writeJSON500OK(w)
		return
	}
	// HOW MANY DEVICES USE EACH, so a delete can say what it will unassign.
	// Only devices this person can see: a count over the whole fleet would
	// tell a scoped viewer about devices outside their scope.
	uses := map[int64]int{}
	if s.store != nil {
		devs, _ := s.store.Devices()
		for _, d := range devs {
			if d.DashboardLayout > 0 && sess.CanReadRouter(d.ID) {
				uses[d.DashboardLayout]++
			}
		}
	}
	out := make([]map[string]any, 0, len(all))
	for _, l := range all {
		out = append(out, map[string]any{"id": l.ID, "name": l.Name, "devices": uses[l.ID]})
	}
	writeJSON(w, map[string]any{"layouts": out, "mayManage": s.mayManageAnyDevice(sess)})
}

// checkLayoutName trims a name and refuses an empty, long or control-bearing one.
func checkLayoutName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", errors.New("give the layout a name")
	}
	if len([]rune(name)) > 64 {
		return "", errors.New("a layout name is at most 64 characters")
	}
	if strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", errors.New("a layout name cannot hold control characters")
	}
	return name, nil
}

// libraryWriter resolves a library write's caller, or writes the refusal.
func (s *Server) libraryWriter(w http.ResponseWriter, r *http.Request) *Session {
	sess := s.layoutSession(w, r)
	if sess == nil {
		return nil
	}
	if !s.mayManageAnyDevice(sess) {
		writeJSONErr(w, http.StatusForbidden, "Not permitted")
		return nil
	}
	return sess
}

// mayManageEveryUser: changing or deleting a named layout changes what every
// device using it shows, so it needs `router:manage` on each of them, not
// just on one device somewhere. A layout nobody uses needs only the library
// right libraryWriter already checked.
func (s *Server) mayManageEveryUser(w http.ResponseWriter, sess *Session, id int64) bool {
	devs, _ := s.store.Devices()
	for _, d := range devs {
		if d.DashboardLayout == id && !s.mayManageRouter(sess, d.ID) {
			// THE SAME 403 AS EVERY OTHER REFUSAL: saying why would tell the
			// caller a device outside their scope uses this layout.
			writeJSONErr(w, http.StatusForbidden, "Not permitted")
			return false
		}
	}
	return true
}

func layoutWriteErr(w http.ResponseWriter, err error) {
	if errors.Is(err, db.ErrLayoutNameTaken) {
		writeJSONErr(w, http.StatusConflict, safe.Message(err.Error()))
		return
	}
	writeJSON500OK(w)
}

func (s *Server) dashLayoutsCreate(w http.ResponseWriter, r *http.Request) {
	sess := s.libraryWriter(w, r)
	if sess == nil {
		return
	}
	var body struct {
		Name  string          `json:"name"`
		Cards json.RawMessage `json:"cards"`
	}
	if !readCards(w, r, &body) {
		return
	}
	name, err := checkLayoutName(body.Name)
	if err != nil {
		writeJSONErr(w, http.StatusBadRequest, safe.Message(err.Error()))
		return
	}
	if !isJSONArray(body.Cards) {
		writeJSON400OK(w)
		return
	}
	id, err := s.auditDB.CreateDashLayout(name, map[string]any{"cards": body.Cards}, s.layoutUser(sess))
	if err != nil {
		layoutWriteErr(w, err)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{
		Action: "layout.create", TargetType: "dashboard-layout",
		TargetID: strconv.FormatInt(id, 10), TargetName: name,
	})
	writeJSON(w, map[string]any{"ok": true, "id": id})
}

func layoutIDOf(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeJSON400OK(w)
		return 0, false
	}
	return id, true
}

func (s *Server) dashLayoutsUpdate(w http.ResponseWriter, r *http.Request) {
	sess := s.libraryWriter(w, r)
	if sess == nil {
		return
	}
	id, ok := layoutIDOf(w, r)
	if !ok {
		return
	}
	if !s.mayManageEveryUser(w, sess, id) {
		return
	}
	var body struct {
		Name  *string         `json:"name"`
		Cards json.RawMessage `json:"cards"`
	}
	if !readCards(w, r, &body) {
		return
	}
	var name *string
	if body.Name != nil {
		n, err := checkLayoutName(*body.Name)
		if err != nil {
			writeJSONErr(w, http.StatusBadRequest, safe.Message(err.Error()))
			return
		}
		name = &n
	}
	var data any
	if body.Cards != nil {
		if !isJSONArray(body.Cards) {
			writeJSON400OK(w)
			return
		}
		data = map[string]any{"cards": body.Cards}
	}
	if name == nil && data == nil {
		writeJSON400OK(w)
		return
	}
	found, err := s.auditDB.UpdateDashLayout(id, name, data, s.layoutUser(sess))
	if err != nil {
		layoutWriteErr(w, err)
		return
	}
	if !found {
		writeJSONErr(w, http.StatusNotFound, "no such layout")
		return
	}
	ev := audit.Event{Action: "layout.update", TargetType: "dashboard-layout",
		TargetID: strconv.FormatInt(id, 10)}
	if name != nil {
		ev.TargetName = *name
	}
	s.httpRecorder(r, sess).Record(ev)
	writeJSON(w, map[string]any{"ok": true})
}

func (s *Server) dashLayoutsDelete(w http.ResponseWriter, r *http.Request) {
	sess := s.libraryWriter(w, r)
	if sess == nil {
		return
	}
	id, ok := layoutIDOf(w, r)
	if !ok {
		return
	}
	if !s.mayManageEveryUser(w, sess, id) {
		return
	}
	l, _ := s.auditDB.DashLayoutByID(id)
	found, err := s.auditDB.DeleteDashLayout(id)
	if err != nil {
		writeJSON500OK(w)
		return
	}
	if !found {
		writeJSONErr(w, http.StatusNotFound, "no such layout")
		return
	}
	ev := audit.Event{Action: "layout.delete", TargetType: "dashboard-layout",
		TargetID: strconv.FormatInt(id, 10)}
	if l != nil {
		ev.TargetName = l.Name
	}
	s.httpRecorder(r, sess).Record(ev)
	writeJSON(w, map[string]any{"ok": true})
}
