package db

// The Unnamed traffic's detail, kept past the last hour (#176), and the
// ledger of which minutes app usage was recorded in. Migration 49.
//
//	app_unnamed_usage    each client's unnamed traffic by destination address,
//	                     protocol and port, per hour, rolled up to one row per
//	                     destination per day once it is a week old
//	app_recording_hours  per router and hour, the minutes the app usage and
//	                     the per-client history were recorded in (bitmaps)
//
// Shared by `freshSchemaDDL` and `portMigrations[49]`, the rule
// monitorruns_schema.go gives.
//
// ── WHAT IS STORED, AND UNDER WHICH SWITCH ──────────────────────────────────
//
// A row names a device (collect.ClientKey) and an address it reached, so it is
// recorded only for a router with Reporting AND its Per-client app history
// switch on (the operator's decision 1, 2026-12-09): the switch that already
// means "this router keeps per-device data". The destination ADDRESS is kept
// (decision 2), the network owner only as its AS number (the name is looked up
// again when shown, so a newer DB-IP table renames old rows), and the reason it
// went unnamed as decided at the time. Never any name from the DNS cache.
//
// ── IT ADDS UP TO THE TOTALS, EXACTLY ───────────────────────────────────────
//
// A client's rows for an hour sum to its `app_client_usage` row for
// apps.UnnamedID in that hour, byte for byte: a minute keeps at most so many
// destinations and an hour at most AppUnnamedPerHour, and what did not fit is
// one `rest` row per client (dst '', port 0, reason AppUnnamedRest). The
// recorder makes the integers agree (internal/server/apps_history.go).
//
// ── HOURLY FOR A WEEK, DAILY TO THIRTY DAYS (decision 3) ────────────────────
//
// RollUpAppUnnamed folds each display-timezone day whose hours are older than
// AppUnnamedHourlyDays into one row per destination per day (span = a day),
// keeping each client's AppUnnamedDailyKeep busiest destinations and folding
// the rest into its rest row; the prune rule then removes rows past
// AppUnnamedDays, or the metric retention when that is shorter. Hourly and
// daily rows never cover the same time, so a period's rows can be summed
// whatever their span.
//
// ── THE LEDGER (decision 8) ─────────────────────────────────────────────────
//
// An hour with no app usage rows is either an hour with no traffic or an hour
// nothing was recorded in, and only the ledger tells them apart: bit i of
// `minutes` is set when minute i of the hour was recorded for the router, and
// of `client_minutes` when it was recorded per client too (which is also when
// the unnamed detail was). Two writes OR, so a repeated minute counts once.
// It starts at migration 49: before it, gaps cannot be told from quiet.

import (
	"database/sql"
	"errors"
	"sort"
	"time"
)

const appUnnamedDDL = `
CREATE TABLE IF NOT EXISTS app_unnamed_usage (
          router_id TEXT    NOT NULL,
          client    TEXT    NOT NULL,
          dst       TEXT    NOT NULL,
          proto     TEXT    NOT NULL,
          port      INTEGER NOT NULL,
          asn       INTEGER NOT NULL DEFAULT 0,
          reason    TEXT    NOT NULL,
          span      INTEGER NOT NULL,
          start     INTEGER NOT NULL,
          rx_bytes  INTEGER NOT NULL DEFAULT 0,
          tx_bytes  INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (router_id, client, dst, proto, port, reason, span, start)
        );
CREATE INDEX IF NOT EXISTS idx_app_unnamed_router_start ON app_unnamed_usage(router_id, start);
CREATE INDEX IF NOT EXISTS idx_app_unnamed_client_start ON app_unnamed_usage(router_id, client, start);
CREATE INDEX IF NOT EXISTS idx_app_unnamed_start ON app_unnamed_usage(start);
CREATE TABLE IF NOT EXISTS app_recording_hours (
          router_id      TEXT    NOT NULL,
          hour           INTEGER NOT NULL,
          minutes        INTEGER NOT NULL DEFAULT 0,
          client_minutes INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (router_id, hour)
        );
CREATE INDEX IF NOT EXISTS idx_app_recording_hours_hour ON app_recording_hours(hour);
`

const (
	// UnnamedAppID is apps.UnnamedID, the app id unnamed traffic is stored
	// under; this package does not import the catalogue, and a server test
	// holds the two equal.
	UnnamedAppID = "_unnamed"
	// AppUnnamedRest is the reason of a rest row: a client's unnamed bytes
	// that were not kept by destination.
	AppUnnamedRest = "rest"
	// AppUnnamedPerHour caps the destination rows one router keeps per hour.
	AppUnnamedPerHour = 2000
	// AppUnnamedHourlyDays is how long the hourly rows are kept before a day
	// of them is rolled up.
	AppUnnamedHourlyDays = 7
	// AppUnnamedDailyKeep is how many destinations a client keeps per day once
	// rolled up.
	AppUnnamedDailyKeep = 200
	// AppUnnamedDays is the longest the detail is kept: the longest tab.
	AppUnnamedDays = 30

	hourSpan = int64(time.Hour / time.Millisecond)
	daySpan  = 24 * hourSpan
)

// unnamedDetailDays is the detail's retention: AppUnnamedDays, or the metric
// policy when that is shorter, so a shorter retention shortens it too.
func unnamedDetailDays(p PruneDays) int { return min(AppUnnamedDays, p.MetricDays()) }

// AppUnnamedRow is one client's unnamed traffic to one destination over one
// hour or one day (Span), or with Reason AppUnnamedRest its traffic not kept
// by destination.
type AppUnnamedRow struct {
	RouterID string
	Client   string
	Dst      string
	Proto    string
	Port     int
	ASN      uint
	Reason   string
	Span     int64
	Start    int64
	RxBytes  int64
	TxBytes  int64
}

// AddAppUnnamed adds each row's bytes to what its key already holds, in one
// transaction. A row with no bytes is skipped.
func (d *DB) AddAppUnnamed(rows []AppUnnamedRow) error {
	if len(rows) == 0 {
		return nil
	}
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := addUnnamedTx(tx, rows); err != nil {
		return err
	}
	return tx.Commit()
}

func addUnnamedTx(tx *sql.Tx, rows []AppUnnamedRow) error {
	st, err := tx.Prepare(`INSERT INTO app_unnamed_usage
	   (router_id, client, dst, proto, port, asn, reason, span, start, rx_bytes, tx_bytes)
	   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	   ON CONFLICT(router_id, client, dst, proto, port, reason, span, start) DO UPDATE SET
	     rx_bytes = rx_bytes + excluded.rx_bytes, tx_bytes = tx_bytes + excluded.tx_bytes,
	     asn = CASE WHEN excluded.asn != 0 THEN excluded.asn ELSE asn END`)
	if err != nil {
		return err
	}
	defer st.Close()
	for _, r := range rows {
		rx, txb := max(r.RxBytes, 0), max(r.TxBytes, 0)
		if rx == 0 && txb == 0 {
			continue
		}
		if r.Span != hourSpan && r.Span != daySpan {
			return errors.New("db: an unnamed row spans an hour or a day")
		}
		if _, err := st.Exec(r.RouterID, r.Client, r.Dst, r.Proto, r.Port, int64(r.ASN), r.Reason,
			r.Span, r.Start, rx, txb); err != nil {
			return err
		}
	}
	return nil
}

// AppUnnamedQuery is what AppUnnamedDetail reads.
type AppUnnamedQuery struct {
	RouterID string
	// Client limits it to one client; "" is every client.
	Client   string
	From, To int64
	// Group: "" lists by client and destination; "dest" by destination,
	// every client summed (no client in the answer); "owner" sums by AS
	// number; "port" sums by protocol and port.
	Group string
	Limit int
}

// AppUnnamedGroup is one line of the detail: a destination (Group ""), a
// network owner or a port, over the period.
type AppUnnamedGroup struct {
	Client  string
	Dst     string
	Proto   string
	Port    int
	ASN     uint
	Reason  string
	RxBytes int64
	TxBytes int64
	// First and Last bound the intervals it was seen in; Span is the widest of
	// them (an hour, or a day for a rolled-up row).
	First, Last, Span int64
	// Clients and Dests are how many it covers (grouped views).
	Clients, Dests int
}

// AppUnnamedDailyBefore is the start of the first display-timezone day whose
// rows RollUpAppUnnamed has not folded: anything older is daily.
func AppUnnamedDailyBefore(now time.Time, loc *time.Location) int64 {
	if loc == nil {
		loc = time.UTC
	}
	edge := now.In(loc).AddDate(0, 0, -AppUnnamedHourlyDays)
	return time.Date(edge.Year(), edge.Month(), edge.Day(), 0, 0, 0, 0, loc).UnixMilli()
}

// AppUnnamedDetail is the detail for a period: its lines, busiest first, at
// most q.Limit; how many there were; and the bytes not kept by destination.
// A row counts when its start is in [From, To].
func (d *DB) AppUnnamedDetail(q AppUnnamedQuery) (lines []AppUnnamedGroup, total int, restRx, restTx int64, err error) {
	where := `router_id = ? AND start >= ? AND start <= ?`
	args := []any{q.RouterID, q.From, q.To}
	if q.Client != "" {
		where += ` AND client = ?`
		args = append(args, q.Client)
	}
	var sel, group string
	switch q.Group {
	case "owner":
		// Dst is one of the owner's addresses, which is how its name is
		// looked up when shown: the AS number alone names nothing.
		sel = `'', MAX(dst), '', 0, asn, '', COUNT(DISTINCT client), COUNT(DISTINCT dst || '|' || proto || '|' || port)`
		group = `asn`
	case "port":
		sel = `'', '', proto, port, 0, '', COUNT(DISTINCT client), COUNT(DISTINCT dst)`
		group = `proto, port`
	case "dest":
		sel = `'', dst, proto, port, MAX(asn), reason, COUNT(DISTINCT client), 1`
		group = `dst, proto, port, reason`
	default:
		sel = `client, dst, proto, port, MAX(asn), reason, 1, 1`
		group = `client, dst, proto, port, reason`
	}
	inner := `SELECT ` + sel + `, SUM(rx_bytes) AS rx, SUM(tx_bytes) AS tx, MIN(start), MAX(start + span), MAX(span)
	  FROM app_unnamed_usage WHERE ` + where + ` AND reason != '` + AppUnnamedRest + `' GROUP BY ` + group
	if err = d.sql.QueryRow(`SELECT COUNT(*) FROM (`+inner+`)`, args...).Scan(&total); err != nil {
		return nil, 0, 0, 0, err
	}
	limit := q.Limit
	if limit <= 0 {
		limit = 200
	}
	rows, err := d.sql.Query(inner+` ORDER BY rx + tx DESC LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil, 0, 0, 0, err
	}
	defer rows.Close()
	lines = []AppUnnamedGroup{}
	for rows.Next() {
		var g AppUnnamedGroup
		var asn int64
		if err = rows.Scan(&g.Client, &g.Dst, &g.Proto, &g.Port, &asn, &g.Reason, &g.Clients, &g.Dests,
			&g.RxBytes, &g.TxBytes, &g.First, &g.Last, &g.Span); err != nil {
			return nil, 0, 0, 0, err
		}
		g.ASN = uint(asn)
		lines = append(lines, g)
	}
	if err = rows.Err(); err != nil {
		return nil, 0, 0, 0, err
	}
	var rx, tx sql.NullInt64
	if err = d.sql.QueryRow(`SELECT SUM(rx_bytes), SUM(tx_bytes) FROM app_unnamed_usage WHERE `+where+
		` AND reason = '`+AppUnnamedRest+`'`, args...).Scan(&rx, &tx); err != nil {
		return nil, 0, 0, 0, err
	}
	return lines, total, rx.Int64, tx.Int64, nil
}

// RollUpAppUnnamed folds the hourly rows of every display-timezone day that
// ended before `now` minus AppUnnamedHourlyDays into daily rows: per client
// its AppUnnamedDailyKeep busiest destinations, the rest into its rest row.
// One transaction per day, so a crash leaves whole days. It returns the daily
// rows written and the hourly rows removed. Running it twice changes nothing
// the second time: the hours it folds are gone.
func (d *DB) RollUpAppUnnamed(now time.Time, loc *time.Location) (written, removed int, err error) {
	if loc == nil {
		loc = time.UTC
	}
	cutoff := AppUnnamedDailyBefore(now, loc)
	for {
		var first sql.NullInt64
		if err = d.sql.QueryRow(`SELECT MIN(start) FROM app_unnamed_usage WHERE span = ? AND start < ?`,
			hourSpan, cutoff).Scan(&first); err != nil || !first.Valid {
			return written, removed, err
		}
		t := time.UnixMilli(first.Int64).In(loc)
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		from, to := day.UnixMilli(), day.AddDate(0, 0, 1).UnixMilli()
		w, r, e := d.rollUpDay(from, min(to, cutoff))
		written, removed = written+w, removed+r
		if e != nil {
			return written, removed, e
		}
	}
}

// rollUpDay folds the hourly rows in [from, to) into daily rows at `from`.
func (d *DB) rollUpDay(from, to int64) (int, int, error) {
	type key struct {
		router, client, dst, proto string
		port                       int
		reason                     string
	}
	type sum struct {
		asn    uint
		rx, tx int64
	}
	rows, err := d.sql.Query(`SELECT router_id, client, dst, proto, port, MAX(asn), reason, SUM(rx_bytes), SUM(tx_bytes)
	  FROM app_unnamed_usage WHERE span = ? AND start >= ? AND start < ?
	  GROUP BY router_id, client, dst, proto, port, reason`, hourSpan, from, to)
	if err != nil {
		return 0, 0, err
	}
	byClient := map[[2]string][]key{}
	sums := map[key]*sum{}
	for rows.Next() {
		var k key
		var s sum
		var asn int64
		if err := rows.Scan(&k.router, &k.client, &k.dst, &k.proto, &k.port, &asn, &k.reason, &s.rx, &s.tx); err != nil {
			rows.Close()
			return 0, 0, err
		}
		s.asn = uint(asn)
		sums[k] = &s
		c := [2]string{k.router, k.client}
		byClient[c] = append(byClient[c], k)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}
	out := []AppUnnamedRow{}
	for c, keys := range byClient {
		sort.Slice(keys, func(i, j int) bool {
			a, b := sums[keys[i]], sums[keys[j]]
			if a.rx+a.tx != b.rx+b.tx {
				return a.rx+a.tx > b.rx+b.tx
			}
			return keys[i].dst+keys[i].proto < keys[j].dst+keys[j].proto
		})
		rest := AppUnnamedRow{RouterID: c[0], Client: c[1], Reason: AppUnnamedRest, Span: daySpan, Start: from}
		kept := 0
		for _, k := range keys {
			s := sums[k]
			if k.reason == AppUnnamedRest || kept >= AppUnnamedDailyKeep {
				rest.RxBytes += s.rx
				rest.TxBytes += s.tx
				continue
			}
			kept++
			out = append(out, AppUnnamedRow{RouterID: k.router, Client: k.client, Dst: k.dst, Proto: k.proto,
				Port: k.port, ASN: s.asn, Reason: k.reason, Span: daySpan, Start: from, RxBytes: s.rx, TxBytes: s.tx})
		}
		if rest.RxBytes > 0 || rest.TxBytes > 0 {
			out = append(out, rest)
		}
	}
	tx, err := d.sql.Begin()
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := addUnnamedTx(tx, out); err != nil {
		return 0, 0, err
	}
	res, err := tx.Exec(`DELETE FROM app_unnamed_usage WHERE span = ? AND start >= ? AND start < ?`, hourSpan, from, to)
	if err != nil {
		return 0, 0, err
	}
	n, _ := res.RowsAffected()
	return len(out), int(n), tx.Commit()
}

// RecordingHour is the minutes of one hour a router's app usage was recorded
// in, and those it was recorded per client in.
type RecordingHour struct {
	RouterID      string
	Hour          int64
	Minutes       uint64
	ClientMinutes uint64
}

// AddRecordingHours ORs each row's minutes into its hour.
func (d *DB) AddRecordingHours(rows []RecordingHour) error {
	if len(rows) == 0 {
		return nil
	}
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	st, err := tx.Prepare(`INSERT INTO app_recording_hours (router_id, hour, minutes, client_minutes) VALUES (?, ?, ?, ?)
	   ON CONFLICT(router_id, hour) DO UPDATE SET minutes = minutes | excluded.minutes,
	     client_minutes = client_minutes | excluded.client_minutes`)
	if err != nil {
		return err
	}
	defer st.Close()
	for _, r := range rows {
		if _, err := st.Exec(r.RouterID, r.Hour, int64(r.Minutes&activeMask), int64(r.ClientMinutes&activeMask)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RecordingHours is a router's ledger for the hours in [from, to], oldest first.
func (d *DB) RecordingHours(routerID string, from, to int64) ([]RecordingHour, error) {
	rows, err := d.sql.Query(`SELECT hour, minutes, client_minutes FROM app_recording_hours
	  WHERE router_id = ? AND hour >= ? AND hour <= ? ORDER BY hour`, routerID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RecordingHour{}
	for rows.Next() {
		r := RecordingHour{RouterID: routerID}
		var m, c int64
		if err := rows.Scan(&r.Hour, &m, &c); err != nil {
			return nil, err
		}
		r.Minutes, r.ClientMinutes = uint64(m), uint64(c)
		out = append(out, r)
	}
	return out, rows.Err()
}

// RecordingSince is the first hour of a router's ledger, and the first hour
// it recorded per client in (which is when its unnamed detail began); 0 for
// none.
func (d *DB) RecordingSince(routerID string) (ledger, detail int64, err error) {
	var a, b sql.NullInt64
	err = d.sql.QueryRow(`SELECT MIN(hour), MIN(CASE WHEN client_minutes != 0 THEN hour END)
	  FROM app_recording_hours WHERE router_id = ?`, routerID).Scan(&a, &b)
	return a.Int64, b.Int64, err
}
