package server

// The Apps Usage page's stored history, recorded for every router with
// Reporting on (the router's own setting, Devices -> edit -> Monitoring):
//
//	GET    /api/apps/history?routerId=&period=day|week|month[&client=]   per-app totals
//
// Gated on the Apps Usage page for that router. With `client` (a device key,
// collect.ClientKey), every figure is that client's, from the per-client
// history (#173), with its estimated active time.
//
// ── REPORTING IS THE SWITCH ─────────────────────────────────────────────────
//
// Until 2026-11-12 this was a feature of its own in Settings -> Features, on by
// default for every router. The operator asked for it to follow Reporting
// instead, the setting that already decides whether a router's traffic, ping
// and uptime are written to disk: one switch per router for "keep this
// router's history". So the session's `history` hold runs the apps collector
// (session.historyFeeds) and the recorder below keeps the minutes of exactly
// the routers declareReporting says are on. The cost, per router with
// Reporting on: its connection table read continuously (the read Connections
// and Bandwidth share, so a router whose pages are open pays nothing extra),
// its IPv6 connection table too where IPv6 is on (#172, so every recorded
// minute holds both families), and its DNS cache once a minute.
//
// ── WHERE THE BYTES COME FROM ───────────────────────────────────────────────
//
// The apps collector already turns its readings into bytes per one-minute
// bucket for the page's last hour (internal/collect/apps.go). Each minute it
// closes is handed here (OnMinute) and added to its hour: the page and the
// history sum the same bytes, computed once. The sums are written once a
// minute from the feature loop, one transaction, added to what the hour
// already holds, so the current hour is on the page a minute after it starts.
//
// The router's totals keep the app id and the byte counts only. The traffic no
// step could name is kept too, as one row per hour under apps.UnnamedID, so
// the Unnamed card has a figure on the stored tabs.
//
// ── PER CLIENT, WHEN THE ROUTER SAYS SO (#173) ──────────────────────────────
//
// A router with Reporting on AND its own "Per-client app history" switch on
// (store.AppClientsOn, off by default: the operator's decision 1) is also
// recorded per device: each client's bytes per app per hour, the minutes it
// was active (collect.ActiveMinute), and its last-known MAC, address, lease
// name and DHCP hostname (internal/db/appclients_schema.go). That is personal
// data about the people on the network, kept as long as the app history
// (decision 5), readable by anyone who may open Apps Usage for the router
// (decision 7) and by the AI agent's app usage tool (decision 8), and never
// through a shared link. Still never stored: a name the DNS cache gave.
//
// ── AND ITS UNNAMED TRAFFIC'S DESTINATIONS (#176) ───────────────────────────
//
// Under the same per-client switch (the operator's decision 1, 2026-12-09), a
// minute's unnamed traffic is kept by client and destination address,
// protocol and port, with the network owner's AS number and why it went
// unnamed (internal/db/appunnamed.go): hourly for a week, then daily, for
// thirty days at most. A router keeps at most db.AppUnnamedPerHour
// destinations an hour; the rest of each client's unnamed bytes is its rest
// row, and takeAll makes the integers agree, so a client's rows for an hour
// add up to its unnamed row in app_client_usage byte for byte.
//
// ── THE LEDGER (decision 8) ─────────────────────────────────────────────────
//
// Every closed minute of a router with Reporting on sets its bit in the hour's
// ledger, and in the per-client half too when that is recorded, so a period
// can say which hours were not recorded rather than drawing them as quiet.

import (
	"log"
	"math"
	"math/bits"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
)

const hourMs = int64(time.Hour / time.Millisecond)

type appUsageKey struct {
	router, app string
	hour        int64
}

type appUsageBytes struct{ rx, tx float64 }

// appClientKey is one client's use of one app in one hour (#173).
type appClientKey struct {
	router, client, app string
	hour                int64
}

// appClientBytes is that use: bytes, and the minutes it was active (bit i is
// minute i of the hour).
type appClientBytes struct {
	rx, tx float64
	active uint64
}

// appClientID is one client of one router.
type appClientID struct{ router, client string }

// appUsageRecorder sums closed minutes into hours in memory until the next
// flush.
type appUsageRecorder struct {
	mu sync.Mutex
	// reporting is the routers whose minutes are kept: those with Reporting
	// on, as declareReporting last said.
	reporting map[string]bool
	acc       map[appUsageKey]*appUsageBytes
	// clients is the routers whose minutes are kept per client too (#173):
	// Reporting on and the router's own per-client switch on
	// (store.AppClientsOn). Their minutes' clients are summed in accC, and
	// what was last known of each client in seen.
	clients map[string]bool
	accC    map[appClientKey]*appClientBytes
	seen    map[appClientID]db.AppClientRow
	// accU is the unnamed detail of the per-client routers (#176), and kept the
	// destinations each router's hour has admitted, at most
	// db.AppUnnamedPerHour; an hour that is over is forgotten.
	accU map[appUnnamedKey]*appUnnamedBytes
	kept map[appHourID]map[appUnnamedKey]bool
	// ledger is the minutes recorded per router and hour since the last flush.
	ledger map[appHourID]*db.RecordingHour
}

// appUnnamedKey is one client's unnamed traffic to one destination in one hour.
type appUnnamedKey struct {
	router, client, dst, proto, port, reason string
	hour                                     int64
}

type appUnnamedBytes struct {
	asn    uint
	rx, tx float64
}

// appHourID is one router's hour.
type appHourID struct {
	router string
	hour   int64
}

func newAppUsageRecorder() *appUsageRecorder {
	return &appUsageRecorder{reporting: map[string]bool{}, acc: map[appUsageKey]*appUsageBytes{},
		clients: map[string]bool{}, accC: map[appClientKey]*appClientBytes{}, seen: map[appClientID]db.AppClientRow{},
		accU: map[appUnnamedKey]*appUnnamedBytes{}, kept: map[appHourID]map[appUnnamedKey]bool{},
		ledger: map[appHourID]*db.RecordingHour{}}
}

// add takes one closed minute of one router. Called on the collector's
// goroutine, so it does arithmetic and nothing else.
func (r *appUsageRecorder) add(routerID string, m collect.AppMinute) {
	if r == nil || routerID == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.reporting[routerID] {
		return
	}
	hour := m.Start - m.Start%hourMs
	put := func(id string, b collect.AppBytes) {
		if b.Rx <= 0 && b.Tx <= 0 {
			return
		}
		k := appUsageKey{routerID, id, hour}
		a := r.acc[k]
		if a == nil {
			a = &appUsageBytes{}
			r.acc[k] = a
		}
		a.rx += max(b.Rx, 0)
		a.tx += max(b.Tx, 0)
	}
	for id, b := range m.Apps {
		put(id, b)
	}
	put(apps.UnnamedID, m.Unnamed)
	bit := uint64(1) << uint((m.Start-hour)/60_000)
	l := r.ledger[appHourID{routerID, hour}]
	if l == nil {
		l = &db.RecordingHour{RouterID: routerID, Hour: hour}
		r.ledger[appHourID{routerID, hour}] = l
	}
	l.Minutes |= bit
	if r.clients[routerID] {
		r.addClients(routerID, hour, m)
		r.addUnnamed(routerID, hour, m)
		// Only a minute that carried its clients counts as recorded per client:
		// one that closed before the switch reached the collector did not.
		if m.Clients != nil {
			l.ClientMinutes |= bit
		}
	}
}

// addUnnamed sums one minute's unnamed detail into its hour (#176). A
// destination the hour has not seen is admitted while the router's hour holds
// fewer than db.AppUnnamedPerHour; past that its bytes are left to the
// client's rest row, which takeAll fills to the client's total. The caller
// holds r.mu.
func (r *appUsageRecorder) addUnnamed(routerID string, hour int64, m collect.AppMinute) {
	id := appHourID{routerID, hour}
	set := r.kept[id]
	if set == nil {
		// A new hour: the previous hours of this router are closed, and their
		// admitted sets are not needed again.
		for k := range r.kept {
			if k.router == routerID && k.hour < hour {
				delete(r.kept, k)
			}
		}
		set = map[appUnnamedKey]bool{}
		r.kept[id] = set
	}
	for _, u := range m.UnnamedRows {
		if u.Rx <= 0 && u.Tx <= 0 || u.Reason == collect.UnnamedRest {
			continue
		}
		k := appUnnamedKey{routerID, u.Client, u.Dst, u.Proto, u.Port, u.Reason, hour}
		if !set[k] {
			if len(set) >= db.AppUnnamedPerHour {
				continue
			}
			set[k] = true
		}
		a := r.accU[k]
		if a == nil {
			a = &appUnnamedBytes{asn: u.ASN}
			r.accU[k] = a
		}
		a.rx += u.Rx
		a.tx += u.Tx
	}
}

// addClients sums one minute's clients into their hours (#173), and keeps
// what was known of each. The caller holds r.mu.
//
// Each (client, app) minute that passes collect.ActiveMinute sets that
// minute's bit in the hour's bitmap: OR, so a minute counts once however
// often it is seen.
func (r *appUsageRecorder) addClients(routerID string, hour int64, m collect.AppMinute) {
	bit := uint64(1) << uint((m.Start-hour)/60_000)
	for client, by := range m.Clients {
		for id, b := range by {
			if b.Rx <= 0 && b.Tx <= 0 {
				continue
			}
			k := appClientKey{routerID, client, id, hour}
			a := r.accC[k]
			if a == nil {
				a = &appClientBytes{}
				r.accC[k] = a
			}
			a.rx += max(b.Rx, 0)
			a.tx += max(b.Tx, 0)
			if collect.ActiveMinute(b) {
				a.active |= bit
			}
		}
	}
	for client, n := range m.Names {
		r.seen[appClientID{routerID, client}] = db.AppClientRow{RouterID: routerID, Client: client,
			MAC: n.MAC, IP: n.IP, Name: n.Name, Host: n.Host, LastSeen: m.Start}
	}
}

// setClients says whether a router's minutes are kept per client too. Off,
// what was summed for its clients since the last flush is dropped, as
// setReporting does for the router's totals.
func (r *appUsageRecorder) setClients(routerID string, on bool) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if on {
		r.clients[routerID] = true
		return
	}
	delete(r.clients, routerID)
	for k := range r.accC {
		if k.router == routerID {
			delete(r.accC, k)
		}
	}
	for k := range r.accU {
		if k.router == routerID {
			delete(r.accU, k)
		}
	}
	for k := range r.kept {
		if k.router == routerID {
			delete(r.kept, k)
		}
	}
	for k := range r.seen {
		if k.router == routerID {
			delete(r.seen, k)
		}
	}
}

// recordingClients is whether a router's app usage is being kept per client.
func (r *appUsageRecorder) recordingClients(routerID string) bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.clients[routerID]
}

// setReporting says whether a router's minutes are kept. Off, what was summed
// for it since the last flush is dropped, as Reporting off writes nothing.
func (r *appUsageRecorder) setReporting(routerID string, on bool) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if on {
		r.reporting[routerID] = true
		return
	}
	delete(r.reporting, routerID)
	for k := range r.acc {
		if k.router == routerID {
			delete(r.acc, k)
		}
	}
	for k := range r.ledger {
		if k.router == routerID {
			delete(r.ledger, k)
		}
	}
}

// recording is whether a router's app usage is being kept.
func (r *appUsageRecorder) recording(routerID string) bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.reporting[routerID]
}

// take is takeAll's first three: the routers' totals, their clients' (#173),
// and what was known of those clients.
func (r *appUsageRecorder) take() ([]db.AppUsageRow, []db.AppClientUsageRow, []db.AppClientRow) {
	f := r.takeAll()
	return f.totals, f.clients, f.seen
}

// appUsageFlush is everything summed since the last flush, as rows.
type appUsageFlush struct {
	totals  []db.AppUsageRow
	clients []db.AppClientUsageRow
	seen    []db.AppClientRow
	unnamed []db.AppUnnamedRow
	ledger  []db.RecordingHour
}

// takeAll empties the sums into rows.
//
// ── THE UNNAMED DETAIL ADDS UP IN INTEGERS ──────────────────────────────────
//
// Each client's unnamed bytes in an hour go to app_client_usage rounded, once
// per flush. Its destination rows are rounded DOWN and its rest row is the
// difference, so the rows written by one flush sum to exactly what that flush
// added to the total: round(x) - sum(floor(y_i)) is never negative while the
// y_i sum to at most x. Flush by flush, so the tables agree for good.
func (r *appUsageRecorder) takeAll() appUsageFlush {
	if r == nil {
		return appUsageFlush{}
	}
	r.mu.Lock()
	acc, accC, seen, accU, ledger := r.acc, r.accC, r.seen, r.accU, r.ledger
	r.acc = map[appUsageKey]*appUsageBytes{}
	r.accC = map[appClientKey]*appClientBytes{}
	r.seen = map[appClientID]db.AppClientRow{}
	r.accU = map[appUnnamedKey]*appUnnamedBytes{}
	r.ledger = map[appHourID]*db.RecordingHour{}
	r.mu.Unlock()
	rows := make([]db.AppUsageRow, 0, len(acc))
	for k, b := range acc {
		rows = append(rows, db.AppUsageRow{RouterID: k.router, App: k.app, Hour: k.hour,
			RxBytes: int64(math.Round(b.rx)), TxBytes: int64(math.Round(b.tx))})
	}
	crows := make([]db.AppClientUsageRow, 0, len(accC))
	for k, b := range accC {
		crows = append(crows, db.AppClientUsageRow{RouterID: k.router, Client: k.client, App: k.app, Hour: k.hour,
			RxBytes: int64(math.Round(b.rx)), TxBytes: int64(math.Round(b.tx)), Active: b.active})
	}
	who := make([]db.AppClientRow, 0, len(seen))
	for _, c := range seen {
		who = append(who, c)
	}
	led := make([]db.RecordingHour, 0, len(ledger))
	for _, l := range ledger {
		led = append(led, *l)
	}
	return appUsageFlush{totals: rows, clients: crows, seen: who, unnamed: unnamedRows(accC, accU), ledger: led}
}

// unnamedRows turns a flush's unnamed detail into rows that add up, client by
// client and hour by hour, to the unnamed bytes the same flush gives
// app_client_usage: destinations rounded down, the difference the rest row.
func unnamedRows(accC map[appClientKey]*appClientBytes, accU map[appUnnamedKey]*appUnnamedBytes) []db.AppUnnamedRow {
	type cid struct {
		router, client string
		hour           int64
	}
	listed := map[cid][2]int64{}
	out := make([]db.AppUnnamedRow, 0, len(accU))
	for k, b := range accU {
		port, _ := strconv.Atoi(k.port)
		rx, tx := int64(math.Floor(b.rx)), int64(math.Floor(b.tx))
		out = append(out, db.AppUnnamedRow{RouterID: k.router, Client: k.client, Dst: k.dst, Proto: k.proto,
			Port: port, ASN: b.asn, Reason: k.reason, Span: hourMs, Start: k.hour, RxBytes: rx, TxBytes: tx})
		c := cid{k.router, k.client, k.hour}
		l := listed[c]
		listed[c] = [2]int64{l[0] + rx, l[1] + tx}
	}
	for k, b := range accC {
		if k.app != apps.UnnamedID {
			continue
		}
		l := listed[cid{k.router, k.client, k.hour}]
		rx, tx := int64(math.Round(b.rx))-l[0], int64(math.Round(b.tx))-l[1]
		if rx > 0 || tx > 0 {
			out = append(out, db.AppUnnamedRow{RouterID: k.router, Client: k.client, Reason: db.AppUnnamedRest,
				Span: hourMs, Start: k.hour, RxBytes: max(rx, 0), TxBytes: max(tx, 0)})
		}
	}
	return out
}

// flushAppUsage writes what the recorder summed since the last flush. Called
// once a minute by the feature loop. Without a database the sums are dropped,
// so they cannot pile up.
func (s *Server) flushAppUsage() {
	f := s.appUsage.takeAll()
	if s.auditDB == nil {
		return
	}
	if err := s.auditDB.AddAppUsage(f.totals); err != nil {
		log.Printf("[app-history] %v", err)
	}
	if err := s.auditDB.AddAppClientUsage(f.clients, f.seen); err != nil {
		log.Printf("[app-history] per client: %v", err)
	}
	if err := s.auditDB.AddAppUnnamed(f.unnamed); err != nil {
		log.Printf("[app-history] unnamed detail: %v", err)
	}
	if err := s.auditDB.AddRecordingHours(f.ledger); err != nil {
		log.Printf("[app-history] recording ledger: %v", err)
	}
}

// rollUpAppUnnamed folds the Unnamed detail's week-old days into daily rows,
// cut on the display timezone's days so a day row lines up with a day bar (the
// operator's decision 10). Run by the daily prune, before it sweeps.
func (s *Server) rollUpAppUnnamed() {
	if s.auditDB == nil {
		return
	}
	loc, err := time.LoadLocation(s.displayTZ())
	if err != nil {
		loc = time.UTC
	}
	written, removed, err := s.auditDB.RollUpAppUnnamed(time.Now(), loc)
	if err != nil {
		log.Printf("[app-history] unnamed detail roll-up: %v (%d day row(s), %d hour row(s) before it stopped)", err, written, removed)
		return
	}
	if removed > 0 {
		log.Printf("[app-history] unnamed detail: %d hour row(s) folded into %d day row(s)", removed, written)
	}
}

// ── the API ─────────────────────────────────────────────────────────────────

func (s *Server) registerAppHistory(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/apps/history", s.appHistoryGet)
}

// AppHistoryApp is one application's total over the period.
type AppHistoryApp struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Color    string `json:"color"`
	Logo     string `json:"logo"`
	Dark     bool   `json:"dark"`
	Icon     string `json:"icon"`
	Custom   bool   `json:"custom"`
	RxBytes  int64  `json:"rxBytes"`
	TxBytes  int64  `json:"txBytes"`
	// ActiveMin is one client's estimated active time with the app over the
	// period (#173); 0 without a client.
	ActiveMin int `json:"activeMin"`
}

// AppHistoryBucket is one hour (period day) or one day (week, month): each
// app's bytes, both directions, and the unnamed bytes beside them.
type AppHistoryBucket struct {
	TS      int64            `json:"ts"`
	Apps    map[string]int64 `json:"apps"`
	Unnamed int64            `json:"unnamed"`
	// Recorded is how many of the bucket's minutes were recorded (#176, the
	// operator's decision 8): for the router, or per client with a client.
	// Only meaningful from AppHistory.LedgerSince on.
	Recorded int `json:"recorded"`
}

// AppHistory is what GET /api/apps/history answers.
type AppHistory struct {
	Apps    []AppHistoryApp    `json:"apps"`
	Buckets []AppHistoryBucket `json:"buckets"`
	// The traffic no step could name over the period. Recorded since
	// 2026-11-12: an hour stored before then counts none.
	UnnamedRxBytes int64 `json:"unnamedRxBytes"`
	UnnamedTxBytes int64 `json:"unnamedTxBytes"`
	From           int64 `json:"from"`
	To             int64 `json:"to"`
	// Recording is whether this router's app usage is being kept now, which
	// is its Reporting setting. Off, the page says so rather than showing an
	// empty period as if nothing had been used.
	Recording bool `json:"recording"`
	// ClientsRecording is whether it is being kept per client (#173), and
	// ClientsSince the first hour that was (0: never), so a client's period
	// that began before it says it is partial.
	ClientsRecording bool  `json:"clientsRecording"`
	ClientsSince     int64 `json:"clientsSince"`
	// ActiveMin is the client's estimated active time over the period, every
	// minute counted once whatever it used, and UnnamedActiveMin its unnamed
	// traffic's; both 0 without a client.
	ActiveMin        int `json:"activeMin"`
	UnnamedActiveMin int `json:"unnamedActiveMin"`
	// LedgerSince is the first hour of the recording ledger (0: none): from
	// it on, a bucket with nothing recorded was not recorded, rather than
	// quiet. Before it the two cannot be told apart.
	LedgerSince int64 `json:"ledgerSince"`
}

// applyLedger counts each bucket's recorded minutes from the ledger's hours:
// the router's, or with `client` the per-client ones. Pure.
func applyLedger(h *AppHistory, hours []db.RecordingHour, starts []int64, client bool) {
	for _, r := range hours {
		i := sort.Search(len(starts), func(i int) bool { return starts[i] > r.Hour }) - 1
		if i < 0 || i >= len(h.Buckets) {
			continue
		}
		m := r.Minutes
		if client {
			m = r.ClientMinutes
		}
		h.Buckets[i].Recorded += bits.OnesCount64(m)
	}
}

// withLedger adds the recording ledger to a history answer; a ledger that
// cannot be read leaves the answer as it was, which draws no gaps.
func (s *Server) withLedger(h *AppHistory, rid string, starts []int64, to int64, client bool) {
	hours, err := s.auditDB.RecordingHours(rid, starts[0], to)
	if err != nil {
		return
	}
	applyLedger(h, hours, starts, client)
	h.LedgerSince, _, _ = s.auditDB.RecordingSince(rid)
}

// appHistoryBuckets is where each period's buckets start: the last 24 hours by
// the hour, or the last 7 or 30 days by the day in the install's display
// timezone, the current one last. Pure.
func appHistoryBuckets(period string, now time.Time, loc *time.Location) []int64 {
	var out []int64
	switch period {
	case "week", "month":
		n := 7
		if period == "month" {
			n = 30
		}
		t := now.In(loc)
		today := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		for i := n - 1; i >= 0; i-- {
			out = append(out, today.AddDate(0, 0, -i).UnixMilli())
		}
	default:
		h := now.UnixMilli() - now.UnixMilli()%hourMs
		for i := int64(23); i >= 0; i-- {
			out = append(out, h-i*hourMs)
		}
	}
	return out
}

// buildAppHistory sums hourly rows into the buckets and the per-app totals,
// busiest app first. Pure apart from the catalogue it names apps from.
//
// A custom app's id the catalogue no longer has (deleted, #167) is counted
// as unnamed: deleting one folds its stored hours into the unnamed rows, and
// this covers the minutes summed in memory and written after the fold.
func buildAppHistory(rows []db.AppUsageRow, starts []int64, to int64, cat *apps.Catalogue) AppHistory {
	out := AppHistory{Apps: []AppHistoryApp{}, Buckets: make([]AppHistoryBucket, len(starts)), To: to}
	if len(starts) > 0 {
		out.From = starts[0]
	}
	for i, ts := range starts {
		out.Buckets[i] = AppHistoryBucket{TS: ts, Apps: map[string]int64{}}
	}
	totals := map[string]*AppHistoryApp{}
	for _, r := range rows {
		// The bucket an hour belongs to is the last one starting at or before it.
		i := sort.Search(len(starts), func(i int) bool { return starts[i] > r.Hour }) - 1
		if i < 0 || r.Hour > to {
			continue
		}
		if r.App == apps.UnnamedID || (strings.HasPrefix(r.App, apps.CustomPrefix) && !known(cat, r.App)) {
			out.Buckets[i].Unnamed += r.RxBytes + r.TxBytes
			out.UnnamedRxBytes += r.RxBytes
			out.UnnamedTxBytes += r.TxBytes
			continue
		}
		out.Buckets[i].Apps[r.App] += r.RxBytes + r.TxBytes
		a := totals[r.App]
		if a == nil {
			a = &AppHistoryApp{ID: r.App, Name: r.App, Category: "other"}
			if cat != nil {
				if app, ok := cat.App(r.App); ok {
					a.Name, a.Category, a.Color, a.Logo, a.Dark = app.Name, app.Category, app.Color, app.Logo, app.Dark
					a.Icon, a.Custom = app.Icon, app.Custom
				}
			}
			totals[r.App] = a
		}
		a.RxBytes += r.RxBytes
		a.TxBytes += r.TxBytes
	}
	for _, a := range totals {
		out.Apps = append(out.Apps, *a)
	}
	sort.Slice(out.Apps, func(i, j int) bool {
		x, y := out.Apps[i], out.Apps[j]
		if x.RxBytes+x.TxBytes != y.RxBytes+y.TxBytes {
			return x.RxBytes+x.TxBytes > y.RxBytes+y.TxBytes
		}
		return x.Name < y.Name
	})
	return out
}

// buildClientHistory is buildAppHistory for one client's rows (#173), with its
// estimated active time: per app the sum of its hours' active minutes, and
// for the client the sum over hours of the union of its apps' minutes, so
// overlapping apps add nothing. An app the catalogue no longer has counts as
// unnamed, as in buildAppHistory. Pure apart from the catalogue.
func buildClientHistory(rows []db.AppClientUsageRow, starts []int64, to int64, cat *apps.Catalogue) AppHistory {
	base := make([]db.AppUsageRow, len(rows))
	for i, r := range rows {
		base[i] = db.AppUsageRow{RouterID: r.RouterID, App: r.App, Hour: r.Hour, RxBytes: r.RxBytes, TxBytes: r.TxBytes}
	}
	h := buildAppHistory(base, starts, to, cat)
	perApp := map[string]int{}
	union := map[int64]uint64{}
	unnamed := map[int64]uint64{}
	for _, r := range rows {
		if sort.Search(len(starts), func(i int) bool { return starts[i] > r.Hour })-1 < 0 || r.Hour > to {
			continue
		}
		union[r.Hour] |= r.Active
		if r.App == apps.UnnamedID || (strings.HasPrefix(r.App, apps.CustomPrefix) && !known(cat, r.App)) {
			unnamed[r.Hour] |= r.Active
			continue
		}
		perApp[r.App] += bits.OnesCount64(r.Active)
	}
	for i := range h.Apps {
		h.Apps[i].ActiveMin = perApp[h.Apps[i].ID]
	}
	for _, v := range union {
		h.ActiveMin += bits.OnesCount64(v)
	}
	for _, v := range unnamed {
		h.UnnamedActiveMin += bits.OnesCount64(v)
	}
	return h
}

func (s *Server) appHistoryGet(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rid := q.Get("routerId")
	client, ok := clientParam(w, r)
	if !ok {
		return
	}
	// One client's history is the Clients page's (#173): its own grant.
	if s.routerPageGate(w, r, clientsPage(client), rid, "read") == nil {
		return
	}
	loc, err := time.LoadLocation(s.displayTZ())
	if err != nil {
		loc = time.UTC
	}
	now := time.Now()
	starts := appHistoryBuckets(q.Get("period"), now, loc)
	to := now.UnixMilli()
	var h AppHistory
	if client != "" {
		rows, err := s.auditDB.AppClientUsage(rid, client, starts[0], to)
		if err != nil {
			writeJSONErr(w, http.StatusInternalServerError, "the history could not be read")
			return
		}
		h = buildClientHistory(rows, starts, to, apps.Current())
	} else {
		rows, err := s.auditDB.AppUsage(rid, starts[0], to)
		if err != nil {
			writeJSONErr(w, http.StatusInternalServerError, "the history could not be read")
			return
		}
		h = buildAppHistory(rows, starts, to, apps.Current())
	}
	s.withLedger(&h, rid, starts, to, client != "")
	h.Recording = s.appUsage.recording(rid)
	h.ClientsRecording = s.appUsage.recordingClients(rid)
	h.ClientsSince, _ = s.auditDB.AppClientsSince(rid)
	writeJSON(w, h)
}

// AppClientView is one client over a period, for the Clients view and the
// client picker (#173).
type AppClientView struct {
	Key        string  `json:"key"`
	Name       string  `json:"name"`
	Host       string  `json:"host"`
	IP         string  `json:"ip"`
	MAC        string  `json:"mac"`
	RxBytes    int64   `json:"rxBytes"`
	TxBytes    int64   `json:"txBytes"`
	TotalBytes int64   `json:"totalBytes"`
	Share      float64 `json:"share"`
	ActiveMin  int     `json:"activeMin"`
	// LastSeen is when its last recorded minute began; 0 on the last hour.
	LastSeen int64 `json:"lastSeen"`
	// Spark is its bytes in each step of the period, oldest first: the last
	// hour's minutes, or a stored period's buckets, as an app's is.
	Spark []int64 `json:"spark"`
}

// AppClientsAnswer is what GET /api/apps/clients answers.
type AppClientsAnswer struct {
	Clients []AppClientView `json:"clients"`
	// Recording is whether this router's app usage is kept per client now,
	// and Since the first hour it was (0: never).
	Recording bool  `json:"recording"`
	Since     int64 `json:"since"`
}

// appClientsMax caps the stored periods' list, as collect caps the hour's.
const appClientsMax = 500

// buildAppClients is every client's period from its hours: bytes summed,
// active minutes counted (each hour already the union of its apps), named
// from what was last known of it, busiest first, at most appClientsMax.
// Shares are of every client's bytes, listed or not. "other", the addresses
// past the per-minute cap, is not a client and is not listed. Pure.
func buildAppClients(hours []db.AppClientHour, names map[string]db.AppClientRow, starts []int64, to int64) []AppClientView {
	by := map[string]*AppClientView{}
	var all int64
	for _, h := range hours {
		if len(starts) == 0 || h.Hour < starts[0] || h.Hour > to {
			continue
		}
		all += h.RxBytes + h.TxBytes
		if h.Client == collect.ClientOther {
			continue
		}
		c := by[h.Client]
		if c == nil {
			n := names[h.Client]
			c = &AppClientView{Key: h.Client, Name: n.Name, Host: n.Host, IP: n.IP, MAC: n.MAC, LastSeen: n.LastSeen,
				Spark: make([]int64, len(starts))}
			by[h.Client] = c
		}
		c.RxBytes += h.RxBytes
		c.TxBytes += h.TxBytes
		if i := sort.Search(len(starts), func(i int) bool { return starts[i] > h.Hour }) - 1; i >= 0 {
			c.Spark[i] += h.RxBytes + h.TxBytes
		}
		c.ActiveMin += bits.OnesCount64(h.Active)
	}
	out := make([]AppClientView, 0, len(by))
	for _, c := range by {
		c.TotalBytes = c.RxBytes + c.TxBytes
		if c.TotalBytes <= 0 {
			continue
		}
		if all > 0 {
			c.Share = math.Round(1e4*100*float64(c.TotalBytes)/float64(all)) / 1e4
		}
		out = append(out, *c)
	}
	sortClients(out)
	if len(out) > appClientsMax {
		out = out[:appClientsMax]
	}
	return out
}

func sortClients(out []AppClientView) {
	sort.Slice(out, func(i, j int) bool {
		if out[i].TotalBytes != out[j].TotalBytes {
			return out[i].TotalBytes > out[j].TotalBytes
		}
		return out[i].Key < out[j].Key
	})
}

// liveClients is the last hour's clients as views. Pure.
func liveClients(list []collect.AppClient) []AppClientView {
	out := make([]AppClientView, 0, len(list))
	var all int64
	for _, c := range list {
		all += c.Bytes
	}
	for _, c := range list {
		v := AppClientView{Key: c.Key, Name: c.Name, Host: c.Host, IP: c.IP, MAC: c.MAC, RxBytes: c.RxBytes,
			TxBytes: c.TxBytes, TotalBytes: c.Bytes, ActiveMin: c.ActiveMin, Spark: c.Spark}
		if v.Spark == nil {
			v.Spark = []int64{}
		}
		if all > 0 {
			v.Share = math.Round(1e4*100*float64(c.Bytes)/float64(all)) / 1e4
		}
		out = append(out, v)
	}
	return out
}

// appClientsGet is the clients over a period: the last hour from the apps
// collector, a stored period from the per-client history.
func (s *Server) appClientsGet(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rid := q.Get("routerId")
	if s.routerPageGate(w, r, "clients", rid, "read") == nil {
		return
	}
	out := AppClientsAnswer{Clients: []AppClientView{}, Recording: s.appUsage.recordingClients(rid)}
	if s.auditDB != nil {
		out.Since, _ = s.auditDB.AppClientsSince(rid)
	}
	period := q.Get("period")
	if period == "" || period == "hour" {
		if a := s.appsCollector(rid); a != nil {
			out.Clients = liveClients(a.Clients())
		}
		writeJSON(w, out)
		return
	}
	loc, err := time.LoadLocation(s.displayTZ())
	if err != nil {
		loc = time.UTC
	}
	now := time.Now()
	starts := appHistoryBuckets(period, now, loc)
	to := now.UnixMilli()
	hours, err := s.auditDB.AppClientHours(rid, starts[0], to)
	if err != nil {
		writeJSONErr(w, http.StatusInternalServerError, "the clients could not be read")
		return
	}
	names, err := s.auditDB.AppClients(rid)
	if err != nil {
		writeJSONErr(w, http.StatusInternalServerError, "the clients could not be read")
		return
	}
	out.Clients = buildAppClients(hours, names, starts, to)
	writeJSON(w, out)
}

// known is whether the catalogue has an app with this id.
func known(cat *apps.Catalogue, id string) bool {
	if cat == nil {
		return false
	}
	_, ok := cat.App(id)
	return ok
}
