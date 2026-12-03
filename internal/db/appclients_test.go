package db

import (
	"math/bits"
	"testing"
)

// Migration 43 (#173): the per-client tables, on a database that predates
// them. Wound back to v42, migrated, then written and read through the real
// calls. Fails on the code before #173, which has neither table nor calls.
func TestMigrationFortyThreeAddsThePerClientTables(t *testing.T) {
	d := openTest(t, t.TempDir())
	for _, stmt := range []string{
		`DROP TABLE app_client_usage`,
		`DROP TABLE app_clients`,
		`DELETE FROM schema_version WHERE version >= 43`,
	} {
		if _, err := d.sql.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	if _, err := d.AppClientUsage("r1", "c", 0, 1); err == nil {
		t.Fatal("app_client_usage still answers after it was dropped; the wind-back did not take")
	}
	if _, err := d.Migrate(); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if v, _ := d.SchemaVersion(); v < 43 {
		t.Errorf("schema is v%d after Migrate, want at least 43", v)
	}
	if !tableExists(t, d, "app_client_usage") || !tableExists(t, d, "app_clients") {
		t.Fatal("migration 43 did not build both tables")
	}
	if _, err := d.sql.Exec(appClientsDDL); err != nil {
		t.Errorf("migration 43 is not safe to run twice: %v", err)
	}
}

// TestPerClientHoursAddBytesAndORMinutes: two flushes of one hour add their
// bytes and OR their active minutes, so a minute written twice counts once; a
// row with nothing in it is not written; another router and another client are
// not read.
func TestPerClientHoursAddBytesAndORMinutes(t *testing.T) {
	d := openTest(t, t.TempDir())
	const h = int64(3_600_000)
	const tv = "mac:02:00:00:00:00:0a"
	for _, batch := range [][]AppClientUsageRow{
		{{RouterID: "r1", Client: tv, App: "netflix", Hour: h, RxBytes: 100, TxBytes: 10, Active: 0b0011},
			{RouterID: "r1", Client: tv, App: "teams", Hour: h}},
		{{RouterID: "r1", Client: tv, App: "netflix", Hour: h, RxBytes: 50, TxBytes: 5, Active: 0b0110},
			{RouterID: "r2", Client: tv, App: "netflix", Hour: h, RxBytes: 7, Active: 1},
			{RouterID: "r1", Client: "ip:192.168.88.12", App: "netflix", Hour: h, RxBytes: 9, Active: 1}},
	} {
		if err := d.AddAppClientUsage(batch, nil); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := d.AppClientUsage("r1", tv, h, h)
	if err != nil {
		t.Fatal(err)
	}
	want := AppClientUsageRow{RouterID: "r1", Client: tv, App: "netflix", Hour: h, RxBytes: 150, TxBytes: 15, Active: 0b0111}
	if len(rows) != 1 || rows[0] != want {
		t.Fatalf("rows %+v, want %+v (bytes added, minutes OR-ed, an empty row not written)", rows, want)
	}
}

// TestAClientsHourIsTheUnionOfItsApps: AppClientHours ORs a client's apps'
// minutes in the query, so two apps used in the same minute are one active
// minute, and sums their bytes. Every one of the sixty bits survives.
func TestAClientsHourIsTheUnionOfItsApps(t *testing.T) {
	d := openTest(t, t.TempDir())
	const h = int64(3_600_000)
	const all = uint64(1)<<60 - 1
	if err := d.AddAppClientUsage([]AppClientUsageRow{
		{RouterID: "r1", Client: "a", App: "netflix", Hour: h, RxBytes: 10, Active: 0b1100 | 1<<59},
		{RouterID: "r1", Client: "a", App: "teams", Hour: h, RxBytes: 5, TxBytes: 1, Active: 0b0110},
		{RouterID: "r1", Client: "b", App: "netflix", Hour: h, RxBytes: 1, Active: all},
	}, nil); err != nil {
		t.Fatal(err)
	}
	got, err := d.AppClientHours("r1", 0, h)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("hours %+v, want one per client", got)
	}
	a, b := got[0], got[1]
	if a.Client != "a" || a.RxBytes != 15 || a.TxBytes != 1 || a.Active != 0b1110|1<<59 {
		t.Errorf("client a = %+v, want bytes summed and minutes 1,2,3,59 (the union, not the sum)", a)
	}
	if bits.OnesCount64(a.Active) != 4 {
		t.Errorf("client a is active %d minutes, want 4", bits.OnesCount64(a.Active))
	}
	if b.Active != all {
		t.Errorf("a bitmap with every minute set came back %b", b.Active)
	}
}

// TestAClientKeepsItsLastKnownName: a name, hostname, address or MAC is only
// replaced by one that is not empty (decision 2: a device that has left is
// still named), and last_seen only moves forward.
func TestAClientKeepsItsLastKnownName(t *testing.T) {
	d := openTest(t, t.TempDir())
	put := func(c AppClientRow) {
		t.Helper()
		if err := d.AddAppClientUsage(nil, []AppClientRow{c}); err != nil {
			t.Fatal(err)
		}
	}
	put(AppClientRow{RouterID: "r1", Client: "mac:02:00:00:00:00:0a", MAC: "02:00:00:00:00:0A", IP: "192.168.88.10",
		Name: "Lounge TV", Host: "tv", LastSeen: 200})
	put(AppClientRow{RouterID: "r1", Client: "mac:02:00:00:00:00:0a", MAC: "02:00:00:00:00:0A", IP: "192.168.88.20", LastSeen: 100})
	got, err := d.AppClients("r1")
	if err != nil {
		t.Fatal(err)
	}
	c := got["mac:02:00:00:00:00:0a"]
	if c.Name != "Lounge TV" || c.Host != "tv" || c.IP != "192.168.88.20" || c.LastSeen != 200 {
		t.Errorf("client = %+v, want its name kept, its new address taken, last_seen not moved back", c)
	}
	if since, _ := d.AppClientsSince("r1"); since != 0 {
		t.Errorf("since = %d with no usage rows, want 0", since)
	}
}

// TestFoldAppUsageFoldsTheClientRowsToo: deleting a custom app folds its
// per-client hours into the client's unnamed row, adding bytes and OR-ing
// minutes, so no client row names an app that is gone. Fails before #173,
// whose fold left app_client_usage alone.
func TestFoldAppUsageFoldsTheClientRowsToo(t *testing.T) {
	d := openTest(t, t.TempDir())
	const h = int64(3_600_000)
	if err := d.AddAppClientUsage([]AppClientUsageRow{
		{RouterID: "r1", Client: "a", App: "u_game", Hour: h, RxBytes: 10, Active: 0b01},
		{RouterID: "r1", Client: "a", App: "_unnamed", Hour: h, RxBytes: 5, Active: 0b10},
	}, nil); err != nil {
		t.Fatal(err)
	}
	if err := d.FoldAppUsage("u_game", "_unnamed"); err != nil {
		t.Fatal(err)
	}
	rows, _ := d.AppClientUsage("r1", "a", 0, h)
	if len(rows) != 1 || rows[0].App != "_unnamed" || rows[0].RxBytes != 15 || rows[0].Active != 0b11 {
		t.Errorf("after the fold: %+v, want one unnamed row of 15 bytes, minutes 0 and 1", rows)
	}
}
