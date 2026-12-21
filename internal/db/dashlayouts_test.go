package db

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func dashLayoutDB(t *testing.T) *DB {
	t.Helper()
	dir := newDB(t, MinSchema, false)
	h, err := sql.Open("sqlite", filepath.Join(dir, "mikrodash.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = h.Close() }()
	if _, err := h.Exec(dashLayoutsDDL + layoutsDDLForTest); err != nil {
		t.Fatal(err)
	}
	d, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

// TestNamedLayoutsRoundTripAndNamesAreUnique: create, rename, update, delete;
// a second "router" (any case) is refused as taken, on create and on rename.
func TestNamedLayoutsRoundTripAndNamesAreUnique(t *testing.T) {
	d := dashLayoutDB(t)
	cards := map[string]any{"cards": []any{map[string]any{"id": "cpu"}}}
	id, err := d.CreateDashLayout("Router", cards, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.CreateDashLayout("router", cards, "u1"); !errors.Is(err, ErrLayoutNameTaken) {
		t.Fatalf("a duplicate name was %v, want ErrLayoutNameTaken", err)
	}
	sw, err := d.CreateDashLayout("Switch", cards, "u2")
	if err != nil {
		t.Fatal(err)
	}
	taken := "ROUTER"
	if _, err := d.UpdateDashLayout(sw, &taken, nil, "u2"); !errors.Is(err, ErrLayoutNameTaken) {
		t.Fatalf("a rename onto a taken name was %v", err)
	}
	name := "Edge router"
	if ok, err := d.UpdateDashLayout(id, &name, map[string]any{"cards": []any{}}, "u2"); !ok || err != nil {
		t.Fatalf("update: %v %v", ok, err)
	}
	l, err := d.DashLayoutByID(id)
	if err != nil || l == nil || l.Name != "Edge router" || string(l.Data) != `{"cards":[]}` ||
		l.CreatedBy != "u1" || l.UpdatedBy != "u2" {
		t.Fatalf("read back %+v, %v", l, err)
	}
	all, _ := d.DashLayouts()
	if len(all) != 2 || all[0].Name != "Edge router" || all[1].Name != "Switch" {
		t.Fatalf("list %+v", all)
	}
	if ok, _ := d.DeleteDashLayout(id); !ok {
		t.Fatal("delete reported nothing deleted")
	}
	if l, _ := d.DashLayoutByID(id); l != nil {
		t.Fatal("deleted layout still reads")
	}
	if ok, _ := d.UpdateDashLayout(id, &name, nil, "u2"); ok {
		t.Fatal("updating a deleted layout reported success")
	}
}

// TestDeviceLayoutsAreKeyedOnPersonAndDevice, and go with either: a device's
// deletion sweeps everybody's rows for it, a user's deletion sweeps theirs.
func TestDeviceLayoutsAreKeyedOnPersonAndDevice(t *testing.T) {
	d := dashLayoutDB(t)
	for _, k := range [][2]string{{"u1", "r1"}, {"u1", "r2"}, {"u2", "r1"}} {
		if err := d.SetDeviceLayout(k[0], k[1], map[string]any{"cards": []any{k[0] + k[1]}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.SetDeviceLayout("u1", "r1", map[string]any{"cards": []any{"again"}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := d.DeviceLayout("u1", "r1"); string(got) != `{"cards":["again"]}` {
		t.Errorf("u1/r1 = %s", got)
	}
	if got, _ := d.DeviceLayout("u2", "r2"); got != nil {
		t.Errorf("u2/r2 should be nothing, got %s", got)
	}
	if n, _ := d.DeleteDeviceLayoutsForRouter("r1"); n != 2 {
		t.Errorf("deleting r1 swept %d rows, want 2", n)
	}
	if got, _ := d.DeviceLayout("u1", "r2"); got == nil {
		t.Error("deleting r1 took u1's r2 arrangement")
	}
	if _, err := d.DeleteLayouts("u1"); err != nil {
		t.Fatal(err)
	}
	if got, _ := d.DeviceLayout("u1", "r2"); got != nil {
		t.Error("deleting u1's layouts left their per-device arrangement")
	}
	if ok, _ := d.DeleteDeviceLayout("u9", "r9"); ok {
		t.Error("Reset of nothing reported a deletion")
	}
}

// layoutsDDLForTest is user_layouts as the fresh schema creates it, so
// DeleteLayouts can run against it.
const layoutsDDLForTest = `
CREATE TABLE IF NOT EXISTS user_layouts (
          user_id    TEXT NOT NULL,
          kind       TEXT NOT NULL CHECK (kind IN ('dashboard','topology','nav')),
          data       TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, kind)
        );
`

// TestADeletedLayoutsIdIsNeverGivenToAnother: devices name a layout by id and
// keep the name after a delete, so the next layout must not inherit it.
func TestADeletedLayoutsIdIsNeverGivenToAnother(t *testing.T) {
	d := dashLayoutDB(t)
	a, err := d.CreateDashLayout("A", map[string]any{"cards": []any{}}, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.DeleteDashLayout(a); err != nil {
		t.Fatal(err)
	}
	b, err := d.CreateDashLayout("B", map[string]any{"cards": []any{}}, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if b == a {
		t.Fatalf("the new layout was given the deleted one's id %d", a)
	}
}
