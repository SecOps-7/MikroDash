package db

// The Unnamed detail and the recording ledger (#176, migration 49).

import (
	"fmt"
	"testing"
	"time"
)

// Migration 49 on a database that predates it: wound back to v48, migrated,
// then written and read through the real calls.
func TestMigrationFortyNineAddsTheUnnamedDetail(t *testing.T) {
	d := openTest(t, t.TempDir())
	for _, stmt := range []string{
		`DROP TABLE app_unnamed_usage`,
		`DROP TABLE app_recording_hours`,
		`DELETE FROM schema_version WHERE version >= 49`,
	} {
		if _, err := d.sql.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	if _, err := d.Migrate(); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if !tableExists(t, d, "app_unnamed_usage") || !tableExists(t, d, "app_recording_hours") {
		t.Fatal("migration 49 did not build both tables")
	}
	if _, err := d.sql.Exec(appUnnamedDDL); err != nil {
		t.Errorf("migration 49 is not safe to run twice: %v", err)
	}
	if err := d.AddAppUnnamed([]AppUnnamedRow{{RouterID: "r1", Client: "c", Dst: "203.0.113.5", Proto: "udp",
		Port: 3478, Reason: "no-name", Span: hourSpan, Start: 0, RxBytes: 5}}); err != nil {
		t.Fatalf("AddAppUnnamed after migrating: %v", err)
	}
}

// Two writes of one key add their bytes; the detail lists destinations busiest
// first, keeps the rest apart, filters by client, and groups by owner and port.
func TestTheUnnamedDetailReadsAndGroups(t *testing.T) {
	d := openTest(t, t.TempDir())
	h := hourSpan * 1000
	row := func(client, dst, proto string, port int, asn uint, reason string, start, rx int64) AppUnnamedRow {
		return AppUnnamedRow{RouterID: "r1", Client: client, Dst: dst, Proto: proto, Port: port, ASN: asn,
			Reason: reason, Span: hourSpan, Start: start, RxBytes: rx, TxBytes: 1}
	}
	if err := d.AddAppUnnamed([]AppUnnamedRow{
		row("a", "203.0.113.5", "udp", 3478, 64500, "no-name", h, 100),
		row("a", "203.0.113.5", "udp", 3478, 0, "no-name", h, 50), // adds, and keeps the AS number
		row("a", "203.0.113.6", "udp", 3478, 64500, "no-name", h+hourSpan, 400),
		row("b", "198.51.100.9", "tcp", 8443, 64501, "unknown-name", h, 20),
		row("a", "", "", 0, 0, AppUnnamedRest, h, 7),
		row("a", "203.0.113.7", "udp", 9, 64500, "no-name", h+50*hourSpan, 999), // outside the period
		{RouterID: "r2", Client: "a", Dst: "203.0.113.5", Proto: "udp", Port: 3478, Reason: "no-name", Span: hourSpan, Start: h, RxBytes: 999},
	}); err != nil {
		t.Fatal(err)
	}
	q := AppUnnamedQuery{RouterID: "r1", From: h, To: h + 2*hourSpan}
	lines, total, restRx, _, err := d.AppUnnamedDetail(q)
	if err != nil {
		t.Fatal(err)
	}
	if total != 3 || len(lines) != 3 || restRx != 7 {
		t.Fatalf("%d lines of %d, rest %d: %+v", len(lines), total, restRx, lines)
	}
	if lines[0].Dst != "203.0.113.6" || lines[1].Dst != "203.0.113.5" || lines[1].RxBytes != 150 || lines[1].ASN != 64500 {
		t.Errorf("not busiest first, or the bytes did not add: %+v", lines)
	}
	q.Client = "b"
	if lines, _, restRx, _, _ := d.AppUnnamedDetail(q); len(lines) != 1 || lines[0].Client != "b" || restRx != 0 {
		t.Errorf("client b: %+v, rest %d", lines, restRx)
	}
	q.Client, q.Group = "", "owner"
	lines, _, _, _, _ = d.AppUnnamedDetail(q)
	if len(lines) != 2 || lines[0].ASN != 64500 || lines[0].Dests != 2 || lines[0].RxBytes != 550 {
		t.Errorf("by owner: %+v", lines)
	}
	q.Group = "port"
	lines, _, _, _, _ = d.AppUnnamedDetail(q)
	if len(lines) != 2 || lines[0].Port != 3478 || lines[0].Dests != 2 || lines[0].Clients != 1 {
		t.Errorf("by port: %+v", lines)
	}
	q.Group, q.Limit = "", 1
	if lines, total, _, _, _ := d.AppUnnamedDetail(q); len(lines) != 1 || total != 3 {
		t.Errorf("a limit of 1 gave %d lines of %d", len(lines), total)
	}
}

// The roll-up: a week-old day becomes one row per destination per client, the
// busiest AppUnnamedDailyKeep kept and the rest folded into the rest row; the
// bytes per client are unchanged; recent hours are untouched; a second run
// does nothing.
func TestTheRollUpKeepsTheBytesAndTheBusiestDestinations(t *testing.T) {
	d := openTest(t, t.TempDir())
	loc := time.FixedZone("display", 2*3600)
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, loc)
	old := time.Date(2026, 12, 5, 0, 0, 0, 0, loc).UnixMilli()
	recent := now.Add(-2 * time.Hour).Truncate(time.Hour).UnixMilli()
	var rows []AppUnnamedRow
	var want int64
	for i := range AppUnnamedDailyKeep + 10 {
		for _, hr := range []int64{0, 5, 23} {
			rx := int64(1000 + i)
			rows = append(rows, AppUnnamedRow{RouterID: "r1", Client: "a", Dst: fmt.Sprintf("203.0.%d.%d", i/250, i%250+1),
				Proto: "udp", Port: 5000, Reason: "no-name", Span: hourSpan, Start: old + hr*hourSpan, RxBytes: rx})
			want += rx
		}
	}
	rows = append(rows,
		AppUnnamedRow{RouterID: "r1", Client: "a", Reason: AppUnnamedRest, Span: hourSpan, Start: old, RxBytes: 77},
		AppUnnamedRow{RouterID: "r1", Client: "a", Dst: "198.51.100.1", Proto: "tcp", Port: 1, Reason: "no-name", Span: hourSpan, Start: recent, RxBytes: 5})
	want += 77
	if err := d.AddAppUnnamed(rows); err != nil {
		t.Fatal(err)
	}
	written, removed, err := d.RollUpAppUnnamed(now, loc)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 3*(AppUnnamedDailyKeep+10)+1 || written != AppUnnamedDailyKeep+1 {
		t.Errorf("removed %d hour rows, wrote %d day rows", removed, written)
	}
	var got, rest, dests, hourly int64
	_ = d.sql.QueryRow(`SELECT SUM(rx_bytes) FROM app_unnamed_usage WHERE span = ? AND start = ?`, daySpan, old).Scan(&got)
	_ = d.sql.QueryRow(`SELECT rx_bytes FROM app_unnamed_usage WHERE span = ? AND reason = ?`, daySpan, AppUnnamedRest).Scan(&rest)
	_ = d.sql.QueryRow(`SELECT COUNT(*) FROM app_unnamed_usage WHERE span = ? AND reason != ?`, daySpan, AppUnnamedRest).Scan(&dests)
	_ = d.sql.QueryRow(`SELECT COUNT(*) FROM app_unnamed_usage WHERE span = ?`, hourSpan).Scan(&hourly)
	if got != want {
		t.Errorf("the day holds %d bytes, the hours held %d", got, want)
	}
	// The ten quietest destinations (1000..1009, three hours each) and the old rest.
	if wantRest := int64(77 + 3*(10*1000+45)); rest != wantRest {
		t.Errorf("rest %d, want %d", rest, wantRest)
	}
	if dests != AppUnnamedDailyKeep || hourly != 1 {
		t.Errorf("%d day destinations, %d hour rows left", dests, hourly)
	}
	if w, r, err := d.RollUpAppUnnamed(now, loc); err != nil || w != 0 || r != 0 {
		t.Errorf("a second run wrote %d and removed %d (%v)", w, r, err)
	}
}

// A day is cut on the display timezone, not UTC: two hours either side of the
// display midnight land in two day rows.
func TestTheRollUpCutsOnTheDisplayTimezone(t *testing.T) {
	d := openTest(t, t.TempDir())
	loc := time.FixedZone("display", -5*3600)
	midnight := time.Date(2026, 12, 1, 0, 0, 0, 0, loc)
	if err := d.AddAppUnnamed([]AppUnnamedRow{
		{RouterID: "r1", Client: "a", Dst: "203.0.113.5", Proto: "udp", Port: 1, Reason: "no-name", Span: hourSpan, Start: midnight.Add(-time.Hour).UnixMilli(), RxBytes: 1},
		{RouterID: "r1", Client: "a", Dst: "203.0.113.5", Proto: "udp", Port: 1, Reason: "no-name", Span: hourSpan, Start: midnight.UnixMilli(), RxBytes: 1},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := d.RollUpAppUnnamed(midnight.AddDate(0, 0, 20), loc); err != nil {
		t.Fatal(err)
	}
	var starts []int64
	rows, err := d.sql.Query(`SELECT start FROM app_unnamed_usage WHERE span = ? ORDER BY start`, daySpan)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var s int64
		_ = rows.Scan(&s)
		starts = append(starts, s)
	}
	rows.Close()
	if len(starts) != 2 || starts[1] != midnight.UnixMilli() || starts[0] != midnight.AddDate(0, 0, -1).UnixMilli() {
		t.Errorf("day rows start at %v, want the display midnights either side", starts)
	}
}

// Folding a deleted custom app into Unnamed puts its per-client bytes in the
// clients' rest rows, so the detail still adds up to the total.
func TestFoldingIntoUnnamedKeepsTheDetailAddingUp(t *testing.T) {
	d := openTest(t, t.TempDir())
	const h = int64(3_600_000)
	if err := d.AddAppClientUsage([]AppClientUsageRow{
		{RouterID: "r1", Client: "a", App: "custom-x", Hour: h, RxBytes: 40, TxBytes: 4, Active: 1},
		{RouterID: "r1", Client: "a", App: UnnamedAppID, Hour: h, RxBytes: 10, TxBytes: 1, Active: 1},
	}, nil); err != nil {
		t.Fatal(err)
	}
	if err := d.AddAppUnnamed([]AppUnnamedRow{{RouterID: "r1", Client: "a", Dst: "203.0.113.5", Proto: "udp",
		Port: 1, Reason: "no-name", Span: hourSpan, Start: h, RxBytes: 10, TxBytes: 1}}); err != nil {
		t.Fatal(err)
	}
	if err := d.FoldAppUsage("custom-x", UnnamedAppID); err != nil {
		t.Fatal(err)
	}
	var total, detail [2]int64
	_ = d.sql.QueryRow(`SELECT rx_bytes, tx_bytes FROM app_client_usage WHERE app = ?`, UnnamedAppID).Scan(&total[0], &total[1])
	_ = d.sql.QueryRow(`SELECT SUM(rx_bytes), SUM(tx_bytes) FROM app_unnamed_usage WHERE client = 'a' AND start = ?`, h).Scan(&detail[0], &detail[1])
	if total != detail || total != [2]int64{50, 5} {
		t.Errorf("total %v, detail %v", total, detail)
	}
	// Folded into another app, the detail is not touched.
	if err := d.AddAppClientUsage([]AppClientUsageRow{{RouterID: "r1", Client: "a", App: "custom-y", Hour: h, RxBytes: 3, Active: 1}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := d.FoldAppUsage("custom-y", "netflix"); err != nil {
		t.Fatal(err)
	}
	var after int64
	_ = d.sql.QueryRow(`SELECT SUM(rx_bytes) FROM app_unnamed_usage`).Scan(&after)
	if after != 50 {
		t.Errorf("a fold into another app changed the detail: %d", after)
	}
}

// The ledger ORs, masks to sixty minutes, and says when it and the detail
// began.
func TestTheRecordingLedgerORsAndSaysWhenItBegan(t *testing.T) {
	d := openTest(t, t.TempDir())
	h := hourSpan * 10
	if err := d.AddRecordingHours([]RecordingHour{{RouterID: "r1", Hour: h, Minutes: 0b01}}); err != nil {
		t.Fatal(err)
	}
	if err := d.AddRecordingHours([]RecordingHour{
		{RouterID: "r1", Hour: h, Minutes: 0b10 | 1<<63},
		{RouterID: "r1", Hour: h + hourSpan, Minutes: 1, ClientMinutes: 1},
		{RouterID: "r2", Hour: 0, Minutes: 1},
	}); err != nil {
		t.Fatal(err)
	}
	got, err := d.RecordingHours("r1", h, h+hourSpan)
	if err != nil || len(got) != 2 || got[0].Minutes != 0b11 || got[1].ClientMinutes != 1 {
		t.Errorf("ledger %+v (%v)", got, err)
	}
	if ledger, detail, err := d.RecordingSince("r1"); err != nil || ledger != h || detail != h+hourSpan {
		t.Errorf("since %d, detail since %d (%v)", ledger, detail, err)
	}
	if ledger, detail, _ := d.RecordingSince("r9"); ledger != 0 || detail != 0 {
		t.Errorf("a router with no ledger: %d %d", ledger, detail)
	}
}
