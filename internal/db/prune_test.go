package db

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type pruneCorpus struct {
	Cutoffs map[string]struct {
		Arg          string `json:"arg"`
		FallbackDays int    `json:"fallbackDays"`
		MsPerDay     int64  `json:"msPerDay"`
	} `json:"cutoffs"`
	Tables []struct {
		Table  string `json:"table"`
		Column string `json:"column"`
		Cutoff string `json:"cutoff"`
	} `json:"tables"`
	IntervalMs      int64 `json:"intervalMs"`
	RunsImmediately bool  `json:"runsImmediately"`
}

func loadPruneCorpus(t *testing.T) pruneCorpus {
	t.Helper()
	b, err := os.ReadFile("../../testdata/db-prune-cases.json")
	if err != nil {
		t.Fatalf("reading the lifted prune mapping: %v", err)
	}
	var c pruneCorpus
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	if len(c.Tables) == 0 {
		t.Fatal("the corpus is empty, so this test measures nothing")
	}
	return c
}

// THE PORT DELETES FROM THE SAME TABLES, ON THE SAME COLUMNS, AT THE SAME AGE.
//
// A behavioural test cannot say this. A port that pruned six tables of its own
// invention, on columns of its own choosing, would satisfy every "rows older
// than the cutoff are gone" assertion it wrote for itself. So the mapping is
// lifted from `src/db.js` and compared here.
func TestThePruneMappingMatchesLive(t *testing.T) {
	c := loadPruneCorpus(t)

	// ── ONLY THE LIFTED RULES ARE COMPARED ──────────────────────────────────
	//
	// This corpus is a RECORDING of an app that no longer exists, and it is
	// compared positionally. A rule this port added has nothing in it to compare
	// against, so appending one would fail the length check below before a single
	// table was examined — and widening the corpus to accommodate it would stop
	// it answering "does the port prune what live pruned", which is the only
	// question it can answer. Port-added rules are held by
	// TestPortAddedPruneRulesAreRecorded instead.
	lifted := []pruneRule{}
	for _, r := range pruneRules {
		if !r.portAdded {
			lifted = append(lifted, r)
		}
	}
	if len(lifted) != len(c.Tables) {
		t.Fatalf("the port prunes %d lifted tables, live prunes %d", len(lifted), len(c.Tables))
	}
	// The cutoff each lifted name resolves to, so "which policy" is compared
	// rather than just "which table".
	days := PruneDays{Metric: 11, Alert: 22, Audit: 33}
	byArg := map[string]int{}
	for name, cut := range c.Cutoffs {
		switch cut.Arg {
		case "retentionDays":
			byArg[name] = days.Metric
		case "alertRetentionDays":
			byArg[name] = days.Alert
		case "auditRetentionDays":
			byArg[name] = days.Audit
		default:
			t.Fatalf("the corpus names a cutoff argument this test does not know: %q", cut.Arg)
		}
	}

	for i, want := range c.Tables {
		got := lifted[i]
		if got.table != want.Table {
			t.Errorf("rule %d prunes %q, live prunes %q", i, got.table, want.Table)
			continue
		}
		if got.column != want.Column {
			t.Errorf("%s ages on %q here and %q in live. `alert_events` keys on "+
				"fired_at while the other five use ts, and getting that wrong deletes "+
				"either everything or nothing", want.Table, got.column, want.Column)
		}
		if n := got.days(days); n != byArg[want.Cutoff] {
			t.Errorf("%s uses a %d-day policy here; live uses %s (%d days). "+
				"connectivity_events shares the ALERT retention despite its column "+
				"being ts — aging it with the metrics throws away a year of outage "+
				"history under a 90-day metric policy",
				want.Table, n, want.Cutoff, byArg[want.Cutoff])
		}
	}

	// The fallbacks, which are a DELETE path's most dangerous detail.
	for name, cut := range c.Cutoffs {
		var got int
		switch cut.Arg {
		case "retentionDays":
			got = PruneDays{}.MetricDays()
		case "alertRetentionDays":
			got = PruneDays{}.AlertDays()
		case "auditRetentionDays":
			got = PruneDays{}.AuditDays()
		}
		if got != cut.FallbackDays {
			t.Errorf("%s falls back to %d days here and %d in live", name, got, cut.FallbackDays)
		}
	}
	if msPerDay != c.Cutoffs["metricCutoff"].MsPerDay {
		t.Errorf("a day is %d ms here and %d in live", msPerDay, c.Cutoffs["metricCutoff"].MsPerDay)
	}
}

// portAddedPrunes: every rule this port added, with why live has no counterpart.
//
// Named here rather than derived from the `portAdded` flag, so the flag alone
// cannot admit a rule. Marking one `portAdded` excuses it from the parity
// comparison above — and a flag that excused a rule from scrutiny AND recorded
// it would be a way to add a DELETE that nothing checks.
var portAddedPrunes = map[string]string{
	"share_links": "share links (#165 follow-up), which live never had: a link 90 days past its " +
		"revocation or its expiry. Two rules, one per column; an active never-expiring link has " +
		"neither set and is never pruned",
	"ai_messages": "the assistant's conversation history (#98). Live had no assistant, so the " +
		"recording holds nothing to compare against. It ages faster than everything else here " +
		"because a transcript is personal rather than operational: it is what somebody asked " +
		"about their own network, and it earns its keep only while it is still that conversation",
	"traffic_hourly": "the hourly traffic rollup (#59). Live recorded minutes and nothing else, " +
		"so the recording has no counterpart. It ages on the same policy as traffic_samples: " +
		"the rollups exist to keep the history at lower resolution, not to keep it longer",
	"bandwidth_hourly": "the hourly volume rollup (#59), the same arrangement as traffic_hourly",
	"wifi_samples": "the Wi-Fi client history, an optional feature live never had. It ages on its " +
		"own setting, a week by default, because a sample a minute per client is the largest table " +
		"here for its age and only recent history answers its question",
	"app_usage": "the Apps Usage history (2026-11-12), recorded with Reporting, which live never had. Hourly " +
		"byte counts per application are the same kind of series as the traffic rollups, so they " +
		"age on the same metric policy",
	"app_client_usage": "the per-client Apps Usage history (#173), an opt-in per router live never had. " +
		"The same hourly series as app_usage, split by client, so it ages on the same metric policy " +
		"(the operator's decision 5: no setting of its own)",
	"app_clients": "what was last known of each client in app_client_usage (#173). Keyed on last_seen " +
		"and on the same policy, so a device's name goes once none of its hours is left to name",
	"app_unnamed_usage": "the Unnamed traffic's destinations per client (#176), an opt-in live never " +
		"had. Thirty days at most, the longest tab, or the metric policy when that is shorter (the " +
		"operator's decision 3); hourly rows are rolled up to daily ones after a week before this runs",
	"app_recording_hours": "the minutes app usage was recorded in, per router and hour (#176), so a " +
		"period can show which hours went unrecorded. It qualifies the app history, so it ages with it",
	"monitor_runs": "when each router was being observed (2026-10-01), so the Devices page's " +
		"connectivity strip can draw time nobody was watching as not-monitored. Live had no such " +
		"record. It ages on the connectivity policy because a run only means anything beside the " +
		"connectivity rows it qualifies, and on last_seen_at so an open run is never pruned",
}

// TestPortAddedPruneRulesAreRecorded — BOTH DIRECTIONS.
//
// An unrecorded port-added rule is a DELETE nobody reviewed. A recorded one that
// has gone is a note describing a table that is no longer touched. And a rule
// recorded here that is ALSO in the lifted corpus would mean the same table was
// being checked two ways, one of which excuses it from the parity comparison.
func TestPortAddedPruneRulesAreRecorded(t *testing.T) {
	c := loadPruneCorpus(t)
	inCorpus := map[string]bool{}
	for _, tb := range c.Tables {
		inCorpus[tb.Table] = true
	}

	added := map[string]bool{}
	for _, r := range pruneRules {
		if !r.portAdded {
			continue
		}
		added[r.table] = true
		if _, ok := portAddedPrunes[r.table]; !ok {
			t.Errorf("%s is pruned by a port-added rule that nothing records — it is exempt "+
				"from the parity comparison, so this ledger is the only thing that reviews it",
				r.table)
		}
		if inCorpus[r.table] {
			t.Errorf("%s is marked portAdded but the live recording prunes it too; it should be "+
				"compared against the recording, not excused from it", r.table)
		}
	}
	for table := range portAddedPrunes {
		if !added[table] {
			t.Errorf("%s is recorded as a port-added prune rule, and no such rule exists — "+
				"either it was removed, or it lost its portAdded flag and is now being "+
				"compared positionally against a recording that does not contain it", table)
		}
	}
	if len(added) == 0 {
		t.Error("no port-added rules found; this ledger is measuring nothing")
	}
}

// ZERO IS NOT "KEEP NOTHING". The live expression is `x || 90`, so a settings
// file that has never had the field written keeps ninety days rather than
// deleting the entire history. On a delete path this is the difference between
// a no-op and an unrecoverable one.
func TestZeroAndNegativeRetentionTakeTheDefault(t *testing.T) {
	for _, p := range []PruneDays{
		{},
		{Metric: 0, Alert: 0, Audit: 0, AI: 0},
		{Metric: -1, Alert: -7, Audit: -365, AI: -30},
	} {
		if p.MetricDays() != 90 || p.AlertDays() != 365 || p.AuditDays() != 365 || p.AIDays() != 30 {
			t.Errorf("%+v resolved to %d/%d/%d/%d, want 90/365/365/30",
				p, p.MetricDays(), p.AlertDays(), p.AuditDays(), p.AIDays())
		}
	}
	if (PruneDays{Metric: 7}).MetricDays() != 7 {
		t.Error("a real policy was overridden by the default")
	}
}

// AND IT ACTUALLY DELETES — against a real database, with rows either side of
// every cutoff, and each table checked separately so one working rule cannot
// cover for five broken ones.
//
// The three policies are deliberately FAR APART (10 / 100 / 200 days) so a rule
// reaching for the wrong cutoff deletes visibly too much or too little rather
// than landing inside the tolerance of a neighbouring one. That is what catches
// `connectivity_events` being aged with the metrics.
func TestPruneDeletesOnlyWhatIsOlderThanItsOwnPolicy(t *testing.T) {
	d := openTestDB(t)
	const now int64 = 1_800_000_000_000
	day := int64(msPerDay)
	p := PruneDays{Metric: 10, Alert: 100, Audit: 200, AI: 300, Wifi: 400}

	// Each table with the column the sweep ages it on, the policy that governs
	// it, and a full INSERT — the real schema has NOT NULL columns, so a
	// ts-only insert would fail rather than test anything.
	seeds := []struct {
		table  string
		days   int64
		insert string
		args   []any
	}{
		{"ping_samples", 10,
			`INSERT INTO ping_samples (router_id, target, loss_pct, ts) VALUES ('r1','198.51.100.1',0,?)`, nil},
		{"traffic_samples", 10,
			`INSERT INTO traffic_samples (router_id, interface, rx_mbps, tx_mbps, ts) VALUES ('r1','ether1',1,2,?)`, nil},
		{"bandwidth_usage", 10,
			`INSERT INTO bandwidth_usage (router_id, interface, rx_mb, tx_mb, ts) VALUES ('r1','ether1',1,2,?)`, nil},
		{"alert_events", 100,
			`INSERT INTO alert_events (router_id, alert_type, fired_at) VALUES ('r1','cpu',?)`, nil},
		{"connectivity_events", 100,
			`INSERT INTO connectivity_events (router_id, connected, ts) VALUES ('r1',1,?)`, nil},
		{"audit_events", 200,
			`INSERT INTO audit_events (ts, actor_id, actor_name, action, scope, outcome)
			 VALUES (?, 'u1', 'someone', 'test.action', 'app', 'ok')`, nil},
		{"ai_messages", 300,
			`INSERT INTO ai_messages (ts, user_id, router_id, role, text)
			 VALUES (?, 'u1', 'r1', 'user', 'which interface is my WAN?')`, nil},
		// The rollups age on the METRIC policy, like the minute rows they
		// summarise: they hold the same history at a lower resolution.
		{"traffic_hourly", 10,
			`INSERT INTO traffic_hourly (router_id, interface, ts, rx_mbps, tx_mbps, rx_max_mbps, tx_max_mbps, samples)
			 VALUES ('r1','ether1',?,1,2,3,4,60)`, nil},
		{"bandwidth_hourly", 10,
			`INSERT INTO bandwidth_hourly (router_id, interface, ts, rx_mb, tx_mb, samples)
			 VALUES ('r1','ether1',?,1,2,60)`, nil},
		// Monitoring coverage ages with the connectivity rows it qualifies, and
		// on the run's END. The start is placed far outside every window, so a
		// rule that aged on `started_at` would delete the run being kept and
		// fail the one-left count below.
		{"monitor_runs", 100,
			`INSERT INTO monitor_runs (router_id, started_at, last_seen_at) VALUES ('r1', 0, ?)`, nil},
		// Wi-Fi client history ages on its own setting.
		{"wifi_samples", 400,
			`INSERT INTO wifi_samples (router_id, ts, mac) VALUES ('r1', ?, '02:00:00:00:00:01')`, nil},
		// App usage ages on the metric policy, by the hour's start.
		{"app_usage", 10,
			`INSERT INTO app_usage (router_id, app, hour, rx_bytes, tx_bytes) VALUES ('r1', 'netflix', ?, 1, 1)`, nil},
		// And per client (#173), on the same policy.
		{"app_client_usage", 10,
			`INSERT INTO app_client_usage (router_id, client, app, hour, rx_bytes, tx_bytes, active) VALUES ('r1', 'mac:02:00:00:00:00:01', 'netflix', ?, 1, 1, 1)`, nil},
		{"app_clients", 10,
			`INSERT INTO app_clients (router_id, client, last_seen) VALUES ('r1', 'ip:' || ?1, ?1)`, nil},
		// The Unnamed detail (#176): at most thirty days, so the metric policy
		// (10 here) governs.
		{"app_unnamed_usage", 10,
			`INSERT INTO app_unnamed_usage (router_id, client, dst, proto, port, reason, span, start, rx_bytes, tx_bytes)
			 VALUES ('r1', 'mac:02:00:00:00:00:01', '198.51.100.7', 'tcp', 443, 'no-name', 3600000, ?, 1, 1)`, nil},
		{"app_recording_hours", 10,
			`INSERT INTO app_recording_hours (router_id, hour, minutes) VALUES ('r1', ?, 1)`, nil},
	}

	for _, s := range seeds {
		keep := now - (s.days-1)*day // inside its own window
		drop := now - (s.days+1)*day // outside it
		for _, ts := range []int64{keep, drop} {
			if _, err := d.sql.Exec(s.insert, ts); err != nil {
				t.Fatalf("seeding %s: %v", s.table, err)
			}
		}
	}

	n, err := d.Prune(p, now)
	if err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if n != len(seeds) {
		t.Errorf("pruned %d rows, want %d — exactly one per table", n, len(seeds))
	}
	for _, s := range seeds {
		var left int
		if err := d.sql.QueryRow("SELECT COUNT(*) FROM " + s.table).Scan(&left); err != nil {
			t.Fatalf("counting %s: %v", s.table, err)
		}
		if left != 1 {
			t.Errorf("%s has %d rows left, want 1 — the row inside its own policy", s.table, left)
		}
	}

	// A SECOND SWEEP DELETES NOTHING. The daily timer runs against an unchanged
	// database most days, and a sweep that kept finding work would mean the
	// cutoff was moving under it.
	again, err := d.Prune(p, now)
	if err != nil {
		t.Fatal(err)
	}
	if again != 0 {
		t.Errorf("a second identical sweep deleted %d more rows", again)
	}
}

// openTestDB is an empty database with this port's own schema applied.
//
// `Open` creates the tables, so the sweep runs against the real DDL rather than
// a hand-written approximation of it — which matters here, because the test
// inserts into six tables by name and a column that had been renamed would show
// up as a seeding failure rather than as a passing test on a fictional schema.
func openTestDB(t *testing.T) *DB {
	t.Helper()
	// `historyDDL` and `schemaDDL` are this package's EXISTING fixture schemas,
	// reused rather than copied: the schema audit validates every fixture
	// DDL against the real one, and a seventh copy of these tables is a seventh
	// thing that can drift from it.
	dir := newDB(t, MinSchema, true)
	h, err := sql.Open("sqlite", filepath.Join(dir, "mikrodash.db"))
	if err != nil {
		t.Fatal(err)
	}
	// AND THE REAL `monitorRunsDDL`, the constant itself rather than a retyped
	// copy, for the same reason as the line above.
	if _, err := h.Exec(historyDDL + monitorRunsDDL + clientWatchDDL + appUsageDDL + shareLinksDDL + appClientsDDL + appUnnamedDDL); err != nil {
		t.Fatal(err)
	}
	_ = h.Close()
	return openTest(t, dir)
}
