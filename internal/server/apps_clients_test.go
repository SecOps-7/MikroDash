package server

import (
	"testing"

	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
)

// totalsOf is the router totals of a take.
func totalsOf(rows []db.AppUsageRow, _ []db.AppClientUsageRow, _ []db.AppClientRow) []db.AppUsageRow {
	return rows
}

// clientMinute is one minute of two clients, the TV by MAC and an address
// with none, adding up to the router's totals.
func clientMinute(start int64) collect.AppMinute {
	return collect.AppMinute{
		Start:   start,
		Apps:    map[string]collect.AppBytes{"netflix": {Rx: 900_000, Tx: 9_000}},
		Unnamed: collect.AppBytes{Rx: 4_000},
		Clients: map[string]map[string]collect.AppBytes{
			"mac:02:00:00:00:00:0a": {"netflix": {Rx: 600_000, Tx: 6_000}},
			"ip:192.168.88.12":      {"netflix": {Rx: 300_000, Tx: 3_000}, apps.UnnamedID: {Rx: 4_000}},
		},
		Names: map[string]collect.ClientSeen{
			"mac:02:00:00:00:00:0a": {MAC: "02:00:00:00:00:0A", IP: "192.168.88.10", Name: "Lounge TV"},
			"ip:192.168.88.12":      {IP: "192.168.88.12"},
		},
	}
}

// TestPerClientRowsAddUpToTheRoutersHour (#173): with per-client history on,
// a router's client rows for an hour sum to its app_usage rows for that hour,
// app by app, unnamed included; with it off (Reporting alone), no client row
// and no name is kept; turning it off drops what was summed. Fails on the code
// before #173, whose recorder kept no client.
func TestPerClientRowsAddUpToTheRoutersHour(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.add("r1", clientMinute(h))
	if _, crows, who := r.take(); len(crows) != 0 || len(who) != 0 {
		t.Fatalf("Reporting alone kept clients: %v %v", crows, who)
	}

	r.setClients("r1", true)
	r.add("r1", clientMinute(h))
	r.add("r1", clientMinute(h+60_000))
	totals, crows, who := r.take()
	sum := map[string][2]int64{}
	for _, c := range crows {
		if c.Hour != h || c.RouterID != "r1" {
			t.Errorf("a client row out of place: %+v", c)
		}
		v := sum[c.App]
		sum[c.App] = [2]int64{v[0] + c.RxBytes, v[1] + c.TxBytes}
	}
	if len(totals) != 2 {
		t.Fatalf("totals %v, want netflix and unnamed", totals)
	}
	for _, row := range totals {
		if got := sum[row.App]; got != [2]int64{row.RxBytes, row.TxBytes} {
			t.Errorf("%s: clients sum %v, the router's hour %d/%d", row.App, got, row.RxBytes, row.TxBytes)
		}
	}
	if len(who) != 2 {
		t.Errorf("names %v, want both clients", who)
	}
	for _, c := range who {
		if c.Client == "mac:02:00:00:00:00:0a" && (c.Name != "Lounge TV" || c.LastSeen != h+60_000) {
			t.Errorf("the TV is recorded as %+v", c)
		}
	}
	if !r.recordingClients("r1") {
		t.Error("recordingClients is false with the switch on")
	}

	r.add("r1", clientMinute(h+120_000))
	r.setClients("r1", false)
	if _, crows, who := r.take(); len(crows) != 0 || len(who) != 0 {
		t.Errorf("per-client history went off and %d rows, %d names were still written", len(crows), len(who))
	}
}
