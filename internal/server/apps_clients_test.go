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

// TestActiveMinutesAreABitmapOfTheHour (#173, decision 3): a client's minute
// with an app sets that minute's bit when it moved 8 KiB or more; parallel
// connections are already one figure, so they cannot add a minute; a minute
// seen twice is one bit; a quiet minute sets none; unnamed traffic has its own
// bits. Fails on the code before the rule, whose bitmaps stay zero.
func TestActiveMinutesAreABitmapOfTheHour(t *testing.T) {
	r := newAppUsageRecorder()
	r.setReporting("r1", true)
	r.setClients("r1", true)
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	at := func(min int64, nf, un float64) collect.AppMinute {
		return collect.AppMinute{Start: h + min*60_000,
			Apps: map[string]collect.AppBytes{"netflix": {Rx: nf}}, Unnamed: collect.AppBytes{Rx: un},
			Clients: map[string]map[string]collect.AppBytes{"c": {"netflix": {Rx: nf}, apps.UnnamedID: {Rx: un}}}}
	}
	r.add("r1", at(0, 9000, 100))  // netflix active, unnamed quiet
	r.add("r1", at(0, 9000, 100))  // the same minute again
	r.add("r1", at(2, 100, 20000)) // netflix quiet, unnamed active
	r.add("r1", at(59, 8192, 0))   // the hour's last minute, at the threshold
	_, crows, _ := r.take()
	got := map[string]uint64{}
	for _, c := range crows {
		got[c.App] = c.Active
	}
	if got["netflix"] != 1|1<<59 {
		t.Errorf("netflix minutes %b, want minutes 0 and 59", got["netflix"])
	}
	if got[apps.UnnamedID] != 1<<2 {
		t.Errorf("unnamed minutes %b, want minute 2", got[apps.UnnamedID])
	}
}
