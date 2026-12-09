package server

// The Unnamed detail the recorder keeps (#176).

import (
	"fmt"
	"testing"

	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
)

// unnamedMinute is one minute of one client's unnamed traffic: two
// destinations and a rest row, adding up to its unnamed bytes, with fractions
// so the rounding is exercised.
func unnamedMinute(start int64) collect.AppMinute {
	return collect.AppMinute{
		Start:   start,
		Apps:    map[string]collect.AppBytes{},
		Unnamed: collect.AppBytes{Rx: 3000.9, Tx: 300.6},
		Clients: map[string]map[string]collect.AppBytes{
			"mac:02:00:00:00:00:0b": {apps.UnnamedID: {Rx: 3000.9, Tx: 300.6}},
		},
		Names: map[string]collect.ClientSeen{"mac:02:00:00:00:00:0b": {MAC: "02:00:00:00:00:0B"}},
		UnnamedRows: []collect.UnnamedBytes{
			{Client: "mac:02:00:00:00:00:0b", Dst: "203.0.113.5", Proto: "udp", Port: "3478", ASN: 64500,
				Reason: collect.UnnamedNoName, AppBytes: collect.AppBytes{Rx: 1500.7, Tx: 100.3}},
			{Client: "mac:02:00:00:00:00:0b", Dst: "198.51.100.9", Proto: "tcp", Port: "8443",
				Reason: collect.UnnamedUnknownName, AppBytes: collect.AppBytes{Rx: 1000.6, Tx: 100.2}},
			{Client: "mac:02:00:00:00:00:0b", Reason: collect.UnnamedRest, AppBytes: collect.AppBytes{Rx: 499.6, Tx: 100.1}},
		},
	}
}

// sumUnnamed is each (client, hour)'s detail rows summed, rest included.
func sumUnnamed(rows []db.AppUnnamedRow) map[string][2]int64 {
	out := map[string][2]int64{}
	for _, r := range rows {
		k := fmt.Sprintf("%s@%d", r.Client, r.Start)
		s := out[k]
		out[k] = [2]int64{s[0] + r.RxBytes, s[1] + r.TxBytes}
	}
	return out
}

// TestTheUnnamedDetailAddsUpToTheClientsTotalInIntegers: whatever the
// fractions, one flush's rows for a client's hour sum to exactly what the same
// flush adds to its unnamed row in app_client_usage. Fails if the rest row is
// taken from the minute instead of made up to the total.
func TestTheUnnamedDetailAddsUpToTheClientsTotalInIntegers(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.setClients("r1", true)
	for i := range int64(7) {
		r.add("r1", unnamedMinute(h+i*60_000))
	}
	f := r.takeAll()
	got := sumUnnamed(f.unnamed)
	checked := 0
	for _, c := range f.clients {
		if c.App != apps.UnnamedID {
			continue
		}
		checked++
		k := fmt.Sprintf("%s@%d", c.Client, c.Hour)
		if got[k] != [2]int64{c.RxBytes, c.TxBytes} {
			t.Errorf("%s: detail %v, total %d/%d", k, got[k], c.RxBytes, c.TxBytes)
		}
	}
	if checked != 1 {
		t.Fatalf("the control failed: %d unnamed client rows", checked)
	}
	var dests int
	for _, u := range f.unnamed {
		if u.Reason != db.AppUnnamedRest {
			dests++
			if u.Span != hourMs || u.Start != h {
				t.Errorf("a row is not the hour's: %+v", u)
			}
		}
		if u.Dst == "203.0.113.5" && (u.ASN != 64500 || u.Port != 3478) {
			t.Errorf("the owner or the port was lost: %+v", u)
		}
	}
	if dests != 2 {
		t.Errorf("%d destination rows, want 2", dests)
	}
}

// TestAnHourKeepsAtMostSoManyDestinations: past db.AppUnnamedPerHour a new
// destination's bytes go to the rest row, and the rows still add up.
func TestAnHourKeepsAtMostSoManyDestinations(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.setClients("r1", true)
	m := collect.AppMinute{Start: h, Apps: map[string]collect.AppBytes{},
		Clients: map[string]map[string]collect.AppBytes{"ip:192.168.88.40": {}}}
	var total float64
	for i := range db.AppUnnamedPerHour + 30 {
		m.UnnamedRows = append(m.UnnamedRows, collect.UnnamedBytes{Client: "ip:192.168.88.40",
			Dst: fmt.Sprintf("203.0.%d.%d", i/250, i%250+1), Proto: "udp", Port: "5000",
			Reason: collect.UnnamedNoName, AppBytes: collect.AppBytes{Rx: 100}})
		total += 100
	}
	m.Unnamed = collect.AppBytes{Rx: total}
	m.Clients["ip:192.168.88.40"][apps.UnnamedID] = collect.AppBytes{Rx: total}
	r.add("r1", m)
	f := r.takeAll()
	var dests int
	var rest int64
	for _, u := range f.unnamed {
		if u.Reason == db.AppUnnamedRest {
			rest += u.RxBytes
		} else {
			dests++
		}
	}
	if dests != db.AppUnnamedPerHour || rest != 30*100 {
		t.Errorf("%d destinations and %d rest bytes, want %d and %d", dests, rest, db.AppUnnamedPerHour, 30*100)
	}
}

// TestTheDetailNeedsPerClientHistory: Reporting alone keeps no destination,
// and turning per-client history off drops what was summed (the operator's
// decision 1).
func TestTheDetailNeedsPerClientHistory(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.add("r1", unnamedMinute(h))
	if f := r.takeAll(); len(f.unnamed) != 0 {
		t.Fatalf("Reporting alone kept %d unnamed rows", len(f.unnamed))
	}
	r.setClients("r1", true)
	r.add("r1", unnamedMinute(h))
	r.setClients("r1", false)
	if f := r.takeAll(); len(f.unnamed) != 0 {
		t.Errorf("turning per-client history off kept %d unnamed rows", len(f.unnamed))
	}
}

// TestTheLedgerSaysWhichMinutesWereRecorded: a minute sets its bit, per
// client only when it carried its clients; Reporting off records nothing.
func TestTheLedgerSaysWhichMinutesWereRecorded(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.add("r1", unnamedMinute(h))
	if f := r.takeAll(); len(f.ledger) != 0 {
		t.Fatalf("a router without Reporting was recorded: %+v", f.ledger)
	}
	r.setReporting("r1", true)
	r.add("r1", collect.AppMinute{Start: h})
	r.setClients("r1", true)
	r.add("r1", unnamedMinute(h+2*60_000))
	f := r.takeAll()
	if len(f.ledger) != 1 || f.ledger[0].Minutes != 0b101 || f.ledger[0].ClientMinutes != 0b100 {
		t.Errorf("ledger %+v, want minutes 101 and client minutes 100", f.ledger)
	}
}

// The database keeps unnamed traffic under the catalogue's id without
// importing the catalogue; the two must not drift.
func TestTheDatabaseKnowsTheUnnamedID(t *testing.T) {
	if db.UnnamedAppID != apps.UnnamedID {
		t.Errorf("db.UnnamedAppID %q, apps.UnnamedID %q", db.UnnamedAppID, apps.UnnamedID)
	}
}

// TestNoRestRowIsInventedByRounding: a client whose destinations are all of
// its unnamed bytes, each with a fraction that rounds up. Rounded rather than
// floored, the rows would come to more than the total, and no rest row could
// take the difference back.
func TestNoRestRowIsInventedByRounding(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.setClients("r1", true)
	const c = "ip:192.168.88.41"
	r.add("r1", collect.AppMinute{Start: h, Apps: map[string]collect.AppBytes{},
		Unnamed: collect.AppBytes{Rx: 2001.2},
		Clients: map[string]map[string]collect.AppBytes{c: {apps.UnnamedID: {Rx: 2001.2}}},
		UnnamedRows: []collect.UnnamedBytes{
			{Client: c, Dst: "203.0.113.1", Proto: "udp", Port: "1", Reason: collect.UnnamedNoName, AppBytes: collect.AppBytes{Rx: 1000.6}},
			{Client: c, Dst: "203.0.113.2", Proto: "udp", Port: "1", Reason: collect.UnnamedNoName, AppBytes: collect.AppBytes{Rx: 1000.6}},
		}})
	f := r.takeAll()
	var rows int64
	for _, u := range f.unnamed {
		rows += u.RxBytes
	}
	if rows != 2001 {
		t.Errorf("the rows come to %d bytes, the total is 2001", rows)
	}
}

// TestTheLedgerFillsTheBuckets: each bucket counts the minutes recorded in
// its hours, the router's or per client.
func TestTheLedgerFillsTheBuckets(t *testing.T) {
	starts := []int64{0, hourMs, 2 * hourMs}
	h := AppHistory{Buckets: make([]AppHistoryBucket, 3)}
	hours := []db.RecordingHour{{Hour: 0, Minutes: 0b111, ClientMinutes: 0b1}, {Hour: 2 * hourMs, Minutes: 1<<60 - 1}, {Hour: -hourMs, Minutes: 1}}
	applyLedger(&h, hours, starts, false)
	if h.Buckets[0].Recorded != 3 || h.Buckets[1].Recorded != 0 || h.Buckets[2].Recorded != 60 {
		t.Errorf("router: %+v", h.Buckets)
	}
	c := AppHistory{Buckets: make([]AppHistoryBucket, 3)}
	applyLedger(&c, hours, starts, true)
	if c.Buckets[0].Recorded != 1 || c.Buckets[2].Recorded != 0 {
		t.Errorf("per client: %+v", c.Buckets)
	}
}
