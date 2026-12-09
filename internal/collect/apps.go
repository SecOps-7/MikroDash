package collect

// The Apps Usage page: traffic by application (Zoom, Netflix, Xbox...) over
// the last hour.
//
//	/ip/firewall/connection/print   the SAME read `connections` and `bandwidth`
//	                                take (identical fields), so the cache
//	                                delivers one reading to all three
//	/ip/dns/cache/print             once a minute: which names each address
//	                                was looked up as, held in memory only
//
// ── WHAT IS NEW HERE, AND WHAT IS NOT ───────────────────────────────────────
//
// The per-connection rates are connRates', shared with Bandwidth. The naming is
// internal/apps', pure. What this adds is the DNS cache join, the summing by
// application, and the rolling hour.
//
// ── THE LAST HOUR, AS IT COMES IN ───────────────────────────────────────────
//
// The page showed each reading's rates; the operator found that too much
// movement (2026-11-12) and asked for the last hour, in bytes. So a reading's
// rates are held for the time since the previous reading, at most two polls so
// a gap invents no traffic (appsHeldMs), turned into bytes (mbpsToBytes), and
// added to the one-minute buckets the reading covers: a reading that spans a
// minute boundary is split between the minutes by time. A minute closes when a
// reading falls in a later one, and is then handed on (OnMinute) to the stored
// history, which therefore adds up the same bytes the page shows, computed
// once. Older minutes are dropped. The window lives in memory and is lost on a
// restart.
//
// `apps:update` is sent with every reading that adds time: the minute still
// open and the fifty-nine closed before it. Sending only when a minute closed
// left the page empty for up to a minute and a filling hour looking stalled,
// and the operator asked for the data as it comes in (2026-11-12); a total of
// bytes only grows, so this moves far less than the rates did. The payload's
// From and To say how much of the hour has been measured.
//
// ── THE DNS CACHE IS READ, AND NOTHING FROM IT IS KEPT ──────────────────────
//
// `internal/collect/dns.go` records why the DNS collector does not read the
// cache: cost, and that it is a list of every name every device asked for. The
// operator chose to read it for this page (2026-11-12), on these terms: only
// while the collector runs (the page is open, or app usage is being recorded),
// once a minute, into an address->names map in memory that is replaced on each
// read. No name is emitted, logged or stored; the payload carries app ids and
// byte counts.
//
// ── UNNAMED, IN DETAIL, AND ONE CLIENT AT A TIME (#167) ─────────────────────
//
// Beside the totals, each minute keeps the traffic no step could name by
// client, destination address, protocol and port, with the destination's
// network owner and why it went unnamed: the cache held no name for the
// address, or it held names nothing knows. Still no DNS name: the reason says
// a name existed, never which. Each minute keeps at most appsUnnamedPerMinute
// of these rows; the rest still count in the totals, and the detail says it is
// partial. Each minute also keeps every client's unnamed bytes, so one client's
// view (BuildAppsFor) adds up exactly: its apps, from the per-app devices the
// drill-down already kept, plus its unnamed bytes. The unnamed rows (the
// destinations) are the last hour in memory, gone on a restart; past it they
// are stored only per client, below.
//
// ── PER CLIENT, AND WHAT OF IT IS STORED (#173) ─────────────────────────────
//
// A closed minute can also be split by client (AppMinute.Clients), keyed by the
// device's MAC where one is known (ClientKey), and that IS stored, for a router
// with Reporting and its own per-client switch on: each device's bytes per app
// per hour, its estimated active minutes and its last-known MAC, address,
// lease name and DHCP hostname (internal/db/appclients_schema.go). The same
// switch keeps the unnamed rows (AppMinute.UnnamedRows, #176) by client and
// destination, each client's adding up to its unnamed bytes
// (internal/db/appunnamed.go). Still never stored: a name from the DNS cache,
// or where named traffic went.
//
// ── WHAT IT CANNOT SEE ──────────────────────────────────────────────────────
//
// A device that resolves through its own encrypted DNS never asks the router,
// so its names are not in the cache and its traffic is named by port or by
// network owner instead, or not at all. FastTracked connections count only if
// the router keeps their byte counters.

import (
	"math"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"mikrodash/internal/apps"
	"mikrodash/internal/guard"
	"mikrodash/internal/roscache"
	"mikrodash/internal/routeros"
)

// appsConnCmd is bandwidthConnCmd, the same value: an identical field list is
// what lets the cache deliver one reading to every subscriber.
var appsConnCmd = bandwidthConnCmd

// appsDNSCmd reads the DNS cache. Measured on CHR Test, 7.25.1: CNAME rows are
// in this menu too (`type=CNAME`, `data=<target>.`), so one read serves both
// the addresses and the aliases that lead to them.
var appsDNSCmd = routeros.Cmd{Path: "/ip/dns/cache/print", Args: []string{"=.proplist=name,type,data"}}

// appsNeighCmd is the IPv6 neighbor table, the IPv6 counterpart of ARP: it is
// what gives an IPv6 client a MAC, so its per-client history is keyed by the
// device rather than by an address that privacy extensions rotate (#173, the
// operator's decision 4). Read once a minute, only while per-client history is
// recorded for the router and its IPv6 half is read.
var appsNeighCmd = routeros.Cmd{Path: "/ipv6/neighbor/print", Args: []string{"=.proplist=address,mac-address"}}

const (
	// appsDNSEvery is how stale the address->names map may be. Names live for
	// the TTL the resolver gave them, usually minutes to hours, so a minute adds
	// little error for one read a minute.
	appsDNSEvery = time.Minute
	// appsDNSMaxRows bounds one read's work. RouterOS's default cache is 2 MiB,
	// a few thousand rows; this is well above that.
	appsDNSMaxRows = 50000
	// appsMinuteMs is one bucket of the window, and how often the page moves.
	appsMinuteMs = int64(time.Minute / time.Millisecond)
	// appsWindowMinutes is the window: the last hour. It is also how many
	// points each app's sparkline has, one a minute.
	appsWindowMinutes = 60
	// appsDevicesPerApp caps the drill-down list per app.
	appsDevicesPerApp = 25
	// appsUnnamedPerMinute caps the unnamed detail one minute keeps.
	appsUnnamedPerMinute = 2000
	// appsUnnamedRows caps the unnamed detail one answer lists.
	appsUnnamedRows = 200
	// appsClientsMax caps the client picker's list.
	appsClientsMax = 500
	// appsClientsPerMinute caps the addresses one minute names as clients for
	// the stored history (#173); the rest share ClientOther. A guest network
	// cannot grow the table without bound.
	appsClientsPerMinute = 1000
)

// Why traffic went unnamed.
const (
	// UnnamedNoName: the DNS cache held no name for the address, and neither
	// its port nor its network owner named an app.
	UnnamedNoName = "no-name"
	// UnnamedRest: not a reason a destination went unnamed but the rows a
	// minute did not keep by destination; stored history only (#176).
	UnnamedRest = "rest"
	// UnnamedUnknownName: the cache held names for it, and no app in the
	// catalogue or the rules claims any of them.
	UnnamedUnknownName = "unknown-name"
)

// appsHeldMs is how long one reading's rate is held for: the time since the
// previous reading, at most twice the poll period, so a reading after a gap (a
// reconnect, a suspended collector, a stalled router) is not stretched across
// time nobody measured. Zero for the first reading, and for a clock that went
// backwards.
func appsHeldMs(prevTS, ts int64, pollMs int) int64 {
	if prevTS <= 0 || ts <= prevTS {
		return 0
	}
	if pollMs <= 0 {
		pollMs = 5000
	}
	return min(ts-prevTS, int64(2*pollMs))
}

// mbpsToBytes is the bytes a rate in megabits a second moves in `seconds`:
// Mbps x 125,000 x seconds.
func mbpsToBytes(mbps, seconds float64) float64 {
	if mbps <= 0 || seconds <= 0 {
		return 0
	}
	return mbps * 1e6 / 8 * seconds
}

// AppUsage is one application's traffic over the window.
type AppUsage struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Color    string `json:"color"`
	Logo     string `json:"logo"`
	Dark     bool   `json:"dark"`
	// Icon is the logo file when it is not the app's id; Custom marks an
	// administrator's app (internal/apps/rules.go).
	Icon   string `json:"icon"`
	Custom bool   `json:"custom"`
	// RxBytes is what the network's devices downloaded from the app, TxBytes
	// what they sent it.
	RxBytes    int64 `json:"rxBytes"`
	TxBytes    int64 `json:"txBytes"`
	TotalBytes int64 `json:"totalBytes"`
	// Share is this app's percentage of all traffic in the window, identified
	// or not.
	Share float64 `json:"share"`
	// Devices is how many devices used it in the window.
	Devices int `json:"devices"`
	// Via is how most of its traffic was named: "name", "port" or "asn".
	Via string `json:"via"`
	// Spark is the app's bytes in each minute of the window, oldest first:
	// appsWindowMinutes points.
	Spark []int64 `json:"spark"`
	// Top is the device that used it most, for the tile's subtitle.
	Top string `json:"top"`
	// ActiveMin is one client's estimated active time with the app, in
	// minutes (#173: collect.ActiveMinute); 0 in every client's view, where a
	// sum of devices' minutes would read like wall-clock time and is not.
	ActiveMin int `json:"activeMin"`
}

// AppDevice is one device's use of an app over the window, for the drill-down.
type AppDevice struct {
	IP      string `json:"ip"`
	Name    string `json:"name"`
	MAC     string `json:"mac"`
	RxBytes int64  `json:"rxBytes"`
	TxBytes int64  `json:"txBytes"`
}

// AppUsagePayload is what `apps:update` carries: the last hour, in bytes.
type AppUsagePayload struct {
	TS int64 `json:"ts"`
	// From and To bound the time the figures cover. To is the latest reading,
	// From the start of the hour-long window or when measuring began,
	// whichever is later: less than an hour apart, the hour is still filling.
	From int64 `json:"from"`
	To   int64 `json:"to"`
	// The whole network's traffic in the window, named or not.
	RxBytes int64 `json:"rxBytes"`
	TxBytes int64 `json:"txBytes"`
	// UnnamedBytes is the part no step could name. Only the total: the list of
	// it by network owner went with the page's section that showed it (the
	// operator, 2026-11-12).
	UnnamedBytes int64 `json:"unnamedBytes"`
	// UnnamedRxBytes and UnnamedTxBytes are it by direction, for the Unnamed
	// row of the page's table (#176).
	UnnamedRxBytes int64 `json:"unnamedRxBytes"`
	UnnamedTxBytes int64 `json:"unnamedTxBytes"`
	// Apps is every app with traffic in the window, busiest first.
	Apps []AppUsage `json:"apps"`
	// Devices is each listed app's devices over the window, by app id.
	Devices map[string][]AppDevice `json:"devices"`
	// DNSNames is how many addresses the last DNS cache read gave names for,
	// and DNSAt when it was read (0: not yet). The page shows these so an empty
	// cache (DNS not served by the router) explains a page full of "unnamed".
	DNSNames int   `json:"dnsNames"`
	DNSAt    int64 `json:"dnsAt"`
	// ActiveMin is one client's estimated active time over the window, every
	// app's minutes counted once (#173), and UnnamedActiveMin its unnamed
	// traffic's; both 0 in every client's view.
	ActiveMin        int `json:"activeMin"`
	UnnamedActiveMin int `json:"unnamedActiveMin"`
}

// AppClient is one client with traffic in the window, for the client filter
// and the Clients view: a device, by ClientKey, so its addresses are one
// client (#173).
type AppClient struct {
	Key string `json:"key"`
	// IP is the address it used most in the window.
	IP      string `json:"ip"`
	Name    string `json:"name"`
	Host    string `json:"host"`
	MAC     string `json:"mac"`
	RxBytes int64  `json:"rxBytes"`
	TxBytes int64  `json:"txBytes"`
	Bytes   int64  `json:"bytes"`
	// ActiveMin is its estimated active time over the window: the minutes in
	// which any app of its, unnamed included, was active.
	ActiveMin int `json:"activeMin"`
	// Spark is its bytes in each minute of the window, oldest first, as an
	// app's Spark is: the Clients page's tile draws it.
	Spark []int64 `json:"spark"`
}

// AppUnnamedRow is one client's unnamed traffic to one destination over the
// window.
type AppUnnamedRow struct {
	Dst   string `json:"dst"`
	Proto string `json:"proto"`
	Port  string `json:"port"`
	// ASN and Owner are the destination's network owner; 0 and "" unknown.
	ASN   uint   `json:"asn"`
	Owner string `json:"owner"`
	// Reason is UnnamedNoName or UnnamedUnknownName.
	Reason     string `json:"reason"`
	Client     string `json:"client"`
	ClientName string `json:"clientName"`
	ClientMAC  string `json:"clientMac"`
	RxBytes    int64  `json:"rxBytes"`
	TxBytes    int64  `json:"txBytes"`
	// From and To bound the intervals a stored row was seen in, and Span is
	// the widest of them: an hour, or a day once rolled up (#176). All 0 for
	// the last hour, which is one interval.
	From int64 `json:"from"`
	To   int64 `json:"to"`
	Span int64 `json:"span"`
	// Clients and Dests are how many a grouped row covers (Group "owner" or
	// "port"); 0 otherwise.
	Clients int `json:"clients"`
	Dests   int `json:"dests"`
	// Matches is the app this row's owner or port would be named as now, by
	// the catalogue and the rules as they stand: a hint worked out when read,
	// never stored, from the AS number and port only (the operator's decision
	// 6, #176). "" when nothing matches.
	Matches string `json:"matches"`
}

// AppUnnamed is the unnamed traffic in detail: the last hour's from memory, or
// a stored period's (#176).
type AppUnnamed struct {
	// Period is "hour" for the last hour, or "day", "week" or "month"; Group
	// is "", "owner" or "port". As asked.
	Period string `json:"period"`
	Group  string `json:"group"`
	From   int64  `json:"from"`
	To     int64  `json:"to"`
	// Rows, busiest first, at most appsUnnamedRows; Total is how many there
	// were before the cut.
	Rows  []AppUnnamedRow `json:"rows"`
	Total int             `json:"total"`
	// RxBytes and TxBytes are all the unnamed traffic in the view, listed or
	// not.
	RxBytes int64 `json:"rxBytes"`
	TxBytes int64 `json:"txBytes"`
	// Partial: a minute had more destinations than it keeps, so the rows miss
	// some that the totals count. In a stored period: some bytes were kept
	// only as rest rows (Reason UnnamedRest, "Other destinations").
	Partial bool `json:"partial"`
	// DetailSince is the first hour the stored detail covers for this router
	// (0: none yet); before it a period has totals only. DailyBefore: rows
	// older than this are one per destination per day. Both 0 for the last
	// hour.
	DetailSince int64 `json:"detailSince"`
	DailyBefore int64 `json:"dailyBefore"`
}

// AppMinute is one closed minute of one router's app traffic, in bytes, by app
// id, and the traffic no step could name: what the stored history adds up
// (internal/server/apps_history.go).
type AppMinute struct {
	Start   int64
	Apps    map[string]AppBytes
	Unnamed AppBytes
	// Clients is the same minute by client (#173): each client's bytes by app
	// id, apps.UnnamedID for its unnamed traffic, keyed by ClientKey. It adds
	// up to Apps and Unnamed exactly. Nil unless the collector was asked for it
	// (WithClients): a router whose per-client history is off never has its
	// clients leave the collector.
	Clients map[string]map[string]AppBytes
	// Names is what was known of each client in Clients when the minute
	// closed, by the same key.
	Names map[string]ClientSeen
	// UnnamedRows is the minute's unnamed traffic by client and destination
	// (#176), with Clients: nil without it. Each client's rows, its rest row
	// included, add up to its Clients[...][apps.UnnamedID] exactly.
	UnnamedRows []UnnamedBytes
}

// UnnamedBytes is one client's unnamed traffic to one destination in a closed
// minute, or, with Reason UnnamedRest, the part of it the minute did not keep
// by destination (past appsUnnamedPerMinute).
type UnnamedBytes struct {
	Client string
	Dst    string
	Proto  string
	Port   string
	ASN    uint
	Reason string
	AppBytes
}

// ClientSeen is what is known of one client: its MAC (from the lease, ARP or
// the IPv6 neighbor table), the address it used, the lease's name and the
// DHCP hostname. Any of them may be empty.
type ClientSeen struct {
	MAC, IP, Name, Host string
}

// ── ESTIMATED ACTIVE TIME (#173) ────────────────────────────────────────────
//
// A client's minute with an app is ACTIVE when the client moved at least
// AppsActiveBytes to that app in that minute, both directions summed: about
// one kilobit a second over the minute, above push and keep-alive chatter and
// below any interactive use (the operator's decision 3: a fixed rule, not a
// setting). The rule is applied to the client's bytes for the app in the
// minute, which already sum every connection, so parallel connections cannot
// add time; and a client's own total is the UNION of its apps' active minutes,
// so overlapping apps cannot either. Unnamed traffic is an app here and counts
// toward the client's total (decision 6).
//
// It is network activity, not screen time: background sync, auto-play and
// updates count, an app idling below the threshold does not, and connections
// the router keeps no byte counters for (FastTrack) are not seen.

// AppsActiveBytes is the bytes a client must move to an app in a minute for
// that minute to count as active.
const AppsActiveBytes = 8 * 1024

// ActiveMinute is whether one client's bytes to one app in one minute make it
// an active minute. Pure.
func ActiveMinute(b AppBytes) bool { return b.Rx+b.Tx >= AppsActiveBytes }

// ClientOther is the client the addresses past appsClientsPerMinute share in a
// minute, so the per-client rows still add up to the router's.
const ClientOther = "other"

// ClientKey is a client's identity in the stored history (#173): its MAC where
// one is known, so a device that changes address stays one client and an
// address handed to another device later is another client; its address
// otherwise. Lower-case, so two tables that spell a MAC differently agree.
func ClientKey(mac, ip string) string {
	if m := strings.ToLower(strings.TrimSpace(mac)); m != "" {
		return "mac:" + m
	}
	return "ip:" + canonIP(strings.TrimSpace(ip))
}

// AppBytes is one app's bytes in one minute, each direction.
type AppBytes struct{ Rx, Tx float64 }

// OwnerLookup answers who owns an address: the AS number and its display name.
type OwnerLookup func(ip string) (num uint, org string, ok bool)

// AppsInput is one reading's worth of the outside world.
type AppsInput struct {
	Rates []ConnRate
	// LanCidrs: only traffic FROM these is counted, as on the Bandwidth page;
	// RFC 1918 is added when no IPv4 range is known yet (the DHCP networks).
	LanCidrs []string
	Names    map[string][]string
	Owner    OwnerLookup
	Cat      *apps.Catalogue
}

type rxTx struct{ rx, tx float64 }

// unnamedKey is one client's traffic to one destination.
type unnamedKey struct{ src, dst, proto, port string }

// unnamedRow is that traffic, and what is known about its destination.
type unnamedRow struct {
	rxTx
	asn    uint
	owner  string
	reason string
}

type appsSumApp struct {
	app *apps.App
	rxTx
	via     map[string]float64
	devices map[string]*rxTx
}

// appsSum is traffic summed by application: one reading's rates in Mbps
// (SumApps), or one minute's bytes (a bucket of the window). One shape for
// both, so a reading becomes a minute's bytes by one multiplication.
type appsSum struct {
	all rxTx
	// unnamed is the part of `all` no step could name.
	unnamed rxTx
	apps    map[string]*appsSumApp
	// unnamedBy is the unnamed traffic by client and destination, at most
	// appsUnnamedPerMinute rows; partial says some did not fit.
	unnamedBy map[unnamedKey]*unnamedRow
	partial   bool
	// unnamedOf is every client's unnamed traffic, never cut.
	unnamedOf map[string]*rxTx
}

func newAppsSum() *appsSum {
	return &appsSum{apps: map[string]*appsSumApp{}, unnamedBy: map[unnamedKey]*unnamedRow{}, unnamedOf: map[string]*rxTx{}}
}

// addUnnamed adds one client's unnamed traffic to one destination: to the
// client's total, always, and to the detail while it has room.
func (s *appsSum) addUnnamed(k unnamedKey, v rxTx, asn uint, owner, reason string) {
	s.addClientUnnamed(k.src, v)
	s.addRow(k, v, asn, owner, reason)
}

func (s *appsSum) addClientUnnamed(ip string, v rxTx) {
	c := s.unnamedOf[ip]
	if c == nil {
		c = &rxTx{}
		s.unnamedOf[ip] = c
	}
	c.rx += v.rx
	c.tx += v.tx
}

func (s *appsSum) addRow(k unnamedKey, v rxTx, asn uint, owner, reason string) {
	r := s.unnamedBy[k]
	if r == nil {
		if len(s.unnamedBy) >= appsUnnamedPerMinute {
			s.partial = true
			return
		}
		r = &unnamedRow{asn: asn, owner: owner, reason: reason}
		s.unnamedBy[k] = r
	}
	r.rx += v.rx
	r.tx += v.tx
}

// addScaled adds `src` times k to s. For a reading into a minute, k is the
// bytes one Mbps moves in the part of the reading that falls in that minute.
// `detail` carries the unnamed rows too: a minute keeps them, a sum built only
// to be drawn does not need them.
func (s *appsSum) addScaled(src *appsSum, k float64, detail bool) {
	s.all.rx += src.all.rx * k
	s.all.tx += src.all.tx * k
	s.unnamed.rx += src.unnamed.rx * k
	s.unnamed.tx += src.unnamed.tx * k
	if detail {
		s.partial = s.partial || src.partial
		for key, r := range src.unnamedBy {
			s.addRow(key, rxTx{r.rx * k, r.tx * k}, r.asn, r.owner, r.reason)
		}
	}
	for ip, v := range src.unnamedOf {
		s.addClientUnnamed(ip, rxTx{v.rx * k, v.tx * k})
	}
	for id, a := range src.apps {
		d := s.apps[id]
		if d == nil {
			d = &appsSumApp{app: a.app, via: map[string]float64{}, devices: map[string]*rxTx{}}
			s.apps[id] = d
		}
		d.rx += a.rx * k
		d.tx += a.tx * k
		for via, w := range a.via {
			d.via[via] += w * k
		}
		for ip, v := range a.devices {
			dv := d.devices[ip]
			if dv == nil {
				dv = &rxTx{}
				d.devices[ip] = dv
			}
			dv.rx += v.rx * k
			dv.tx += v.tx * k
		}
	}
}

// SumApps sums one reading's connection rates by application, in Mbps. Pure.
func SumApps(in AppsInput) *appsSum {
	// The fallback is decided on the IPv4 ranges alone, as Bandwidth's is
	// (#172): an IPv6 LAN prefix says nothing about whether the DHCP networks
	// are known, and letting one switch the fallback off would leave every IPv4
	// device uncounted.
	cidrs := in.LanCidrs
	if !hasIPv4Cidr(cidrs) {
		cidrs = append(append([]string{}, bandwidthRFC1918...), cidrs...)
	}
	out := newAppsSum()
	type key struct{ dst, proto, port string }
	type verdict struct {
		m      apps.Match
		asn    uint
		owner  string
		reason string
	}
	memo := map[key]verdict{}

	for _, r := range in.Rates {
		if !guard.InCIDRs(r.Src, cidrs) || guard.InCIDRs(r.Dst, cidrs) {
			// Only LAN devices talking to the outside: traffic between two LAN
			// hosts is not "using an app".
			continue
		}
		out.all.rx += r.RxMbps
		out.all.tx += r.TxMbps
		k := key{r.Dst, r.Proto, r.DstPort}
		v, seen := memo[k]
		if !seen {
			if in.Owner != nil {
				if n, org, ok := in.Owner(r.Dst); ok {
					v.asn, v.owner = n, org
				}
			}
			port, _ := strconv.Atoi(r.DstPort)
			names := in.Names[canonIP(r.Dst)]
			if in.Cat != nil {
				v.m = in.Cat.Classify(names, v.asn, r.Proto, port)
			}
			v.reason = UnnamedNoName
			if len(names) > 0 {
				v.reason = UnnamedUnknownName
			}
			memo[k] = v
		}
		m := v.m
		if m.App == nil {
			out.unnamed.rx += r.RxMbps
			out.unnamed.tx += r.TxMbps
			out.addUnnamed(unnamedKey{r.Src, r.Dst, r.Proto, r.DstPort}, rxTx{r.RxMbps, r.TxMbps}, v.asn, v.owner, v.reason)
			continue
		}
		a := out.apps[m.App.ID]
		if a == nil {
			a = &appsSumApp{app: m.App, via: map[string]float64{}, devices: map[string]*rxTx{}}
			out.apps[m.App.ID] = a
		}
		a.rx += r.RxMbps
		a.tx += r.TxMbps
		a.via[m.Via] += r.RxMbps + r.TxMbps + 1e-9
		d := a.devices[r.Src]
		if d == nil {
			d = &rxTx{}
			a.devices[r.Src] = d
		}
		d.rx += r.RxMbps
		d.tx += r.TxMbps
	}
	return out
}

// appsWindow is the rolling hour: one-minute buckets of bytes, keyed by the
// start of the minute. Arithmetic only; the collector holds it under its lock.
type appsWindow struct {
	minutes map[int64]*appsSum
	// prevTS is the previous reading. since is when the measurement now running
	// began: the first reading, or the start of what the reading after a gap
	// was held for.
	prevTS, since int64
	// open is the minute readings fall in now; every minute before it is
	// closed, and a closed minute is never added to again.
	open int64
}

func newAppsWindow() *appsWindow { return &appsWindow{minutes: map[int64]*appsSum{}} }

// add folds one reading (rates in Mbps) taken at ts into the minutes it covers.
// It returns the minutes the reading closed, oldest first, and whether the
// window has changed and is to be sent: the reading carried time, or closed a
// minute.
//
// identify names an address as a client for the minutes it closes; nil leaves
// their Clients and Names nil.
func (w *appsWindow) add(r *appsSum, ts int64, pollMs int, identify func(ip string) ClientSeen) (closed []AppMinute, send bool) {
	held := appsHeldMs(w.prevTS, ts, pollMs)
	from := ts - held
	if w.prevTS == 0 || from > w.prevTS {
		w.since = from
	}
	w.prevTS = ts
	cur := ts - ts%appsMinuteMs
	if w.open == 0 {
		w.open = cur
	}

	// The reading's bytes, split across the minutes it spans by time.
	if r != nil {
		for t := from; t < ts; {
			m := t - t%appsMinuteMs
			e := min(m+appsMinuteMs, ts)
			if m >= w.open {
				b := w.minutes[m]
				if b == nil {
					b = newAppsSum()
					w.minutes[m] = b
				}
				b.addScaled(r, mbpsToBytes(1, float64(e-t)/1000), true)
			}
			t = e
		}
	}

	if cur > w.open {
		for m, b := range w.minutes {
			if m >= w.open && m < cur {
				closed = append(closed, b.minute(m, identify))
			}
		}
		sort.Slice(closed, func(i, j int) bool { return closed[i].Start < closed[j].Start })
		w.open = cur
	}
	for m := range w.minutes {
		if m < w.open-appsWindowMinutes*appsMinuteMs {
			delete(w.minutes, m)
		}
	}
	return closed, held > 0 || len(closed) > 0
}

// minute is one bucket as the stored history takes it, by client too when
// identify is given.
func (s *appsSum) minute(start int64, identify func(ip string) ClientSeen) AppMinute {
	out := AppMinute{Start: start, Apps: make(map[string]AppBytes, len(s.apps)),
		Unnamed: AppBytes{Rx: s.unnamed.rx, Tx: s.unnamed.tx}}
	for id, a := range s.apps {
		out.Apps[id] = AppBytes{Rx: a.rx, Tx: a.tx}
	}
	if identify != nil {
		var keyOf map[string]string
		out.Clients, out.Names, keyOf = s.byClient(identify)
		out.UnnamedRows = s.unnamedByClient(keyOf, out.Clients)
	}
	return out
}

// unnamedByClient is the bucket's unnamed detail keyed by client (keyOf maps
// each address to its ClientKey, as byClient chose), two addresses of one
// device to one destination summed, plus a rest row per client for what the
// detail did not keep: so each client's rows add up to its unnamed bytes in
// `clients`. Sorted, so the output does not depend on map order.
func (s *appsSum) unnamedByClient(keyOf map[string]string, clients map[string]map[string]AppBytes) []UnnamedBytes {
	type k struct{ client, dst, proto, port, reason string }
	sums := map[k]*UnnamedBytes{}
	listed := map[string]AppBytes{}
	for key, r := range s.unnamedBy {
		c := keyOf[key.src]
		if c == "" {
			c = ClientOther
		}
		kk := k{c, key.dst, key.proto, key.port, r.reason}
		u := sums[kk]
		if u == nil {
			u = &UnnamedBytes{Client: c, Dst: key.dst, Proto: key.proto, Port: key.port, ASN: r.asn, Reason: r.reason}
			sums[kk] = u
		}
		u.Rx += r.rx
		u.Tx += r.tx
		l := listed[c]
		l.Rx += r.rx
		l.Tx += r.tx
		listed[c] = l
	}
	out := make([]UnnamedBytes, 0, len(sums)+len(clients))
	for _, u := range sums {
		out = append(out, *u)
	}
	for c, by := range clients {
		total, ok := by[apps.UnnamedID]
		if !ok {
			continue
		}
		rest := AppBytes{Rx: max(total.Rx-listed[c].Rx, 0), Tx: max(total.Tx-listed[c].Tx, 0)}
		// Under a byte is the float arithmetic, not traffic.
		if rest.Rx+rest.Tx >= 1 {
			out = append(out, UnnamedBytes{Client: c, Reason: UnnamedRest, AppBytes: rest})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Client != b.Client {
			return a.Client < b.Client
		}
		if a.Dst != b.Dst {
			return a.Dst < b.Dst
		}
		if a.Proto != b.Proto {
			return a.Proto < b.Proto
		}
		if a.Port != b.Port {
			return a.Port < b.Port
		}
		return a.Reason < b.Reason
	})
	return out
}

// byClient is the bucket's bytes by client and app, from the per-app devices
// and every address's unnamed bytes: the same bytes as the totals, split.
// Each address is named once (identify) and keyed by ClientKey, so two
// addresses of one device (its IPv4 and IPv6, or a renewed lease) are one
// client. The busiest appsClientsPerMinute addresses are named; the rest are
// ClientOther. Pure apart from identify.
func (s *appsSum) byClient(identify func(ip string) ClientSeen) (map[string]map[string]AppBytes, map[string]ClientSeen, map[string]string) {
	byIP := map[string]map[string]AppBytes{}
	totals := map[string]float64{}
	put := func(ip, id string, v rxTx) {
		m := byIP[ip]
		if m == nil {
			m = map[string]AppBytes{}
			byIP[ip] = m
		}
		b := m[id]
		b.Rx += v.rx
		b.Tx += v.tx
		m[id] = b
		totals[ip] += v.rx + v.tx
	}
	for id, a := range s.apps {
		for ip, d := range a.devices {
			put(ip, id, *d)
		}
	}
	for ip, u := range s.unnamedOf {
		put(ip, apps.UnnamedID, *u)
	}
	ips := make([]string, 0, len(byIP))
	for ip := range byIP {
		ips = append(ips, ip)
	}
	// Busiest first, so the cap keeps the clients that matter and the address
	// a device's identity is shown with is the one it used most.
	sort.Slice(ips, func(i, j int) bool {
		if totals[ips[i]] != totals[ips[j]] {
			return totals[ips[i]] > totals[ips[j]]
		}
		return ips[i] < ips[j]
	})
	clients := map[string]map[string]AppBytes{}
	names := map[string]ClientSeen{}
	keyOf := make(map[string]string, len(ips))
	for i, ip := range ips {
		key := ClientOther
		if i < appsClientsPerMinute {
			seen := identify(ip)
			if seen.IP == "" {
				seen.IP = canonIP(ip)
			}
			key = ClientKey(seen.MAC, ip)
			if _, ok := names[key]; !ok {
				names[key] = seen
			}
		}
		keyOf[ip] = key
		m := clients[key]
		if m == nil {
			m = map[string]AppBytes{}
			clients[key] = m
		}
		for id, b := range byIP[ip] {
			x := m[id]
			x.Rx += b.Rx
			x.Tx += b.Tx
			m[id] = x
		}
	}
	return clients, names, keyOf
}

// span is the window the page shows: the open minute and the fifty-nine
// before it.
func (w *appsWindow) span() (start, end int64) {
	end = w.open + appsMinuteMs
	return end - appsWindowMinutes*appsMinuteMs, end
}

// only is the part of a minute one client made, the client being every
// address `match` accepts: its share of each app (the per-app devices) and its
// unnamed bytes. The unnamed rows are not carried; BuildUnnamed filters those
// itself. Pure apart from match.
func (s *appsSum) only(match func(ip string) bool) *appsSum {
	out := newAppsSum()
	for ip, u := range s.unnamedOf {
		if !match(ip) {
			continue
		}
		out.unnamed.rx += u.rx
		out.unnamed.tx += u.tx
		out.unnamedOf[ip] = &rxTx{u.rx, u.tx}
	}
	out.all = out.unnamed
	for id, a := range s.apps {
		for ip, d := range a.devices {
			if !match(ip) {
				continue
			}
			x := out.apps[id]
			if x == nil {
				x = &appsSumApp{app: a.app, via: a.via, devices: map[string]*rxTx{}}
				out.apps[id] = x
			}
			x.rx += d.rx
			x.tx += d.tx
			x.devices[ip] = &rxTx{d.rx, d.tx}
			out.all.rx += d.rx
			out.all.tx += d.tx
		}
	}
	return out
}

// activeOf is which of a client's apps were active in one minute of its
// bytes (only's result), and whether any was: the client's minute. Pure.
func (s *appsSum) activeOf() (apps map[string]bool, unnamed, any bool) {
	apps = map[string]bool{}
	for id, a := range s.apps {
		if ActiveMinute(AppBytes{Rx: a.rx, Tx: a.tx}) {
			apps[id] = true
			any = true
		}
	}
	if ActiveMinute(AppBytes{Rx: s.unnamed.rx, Tx: s.unnamed.tx}) {
		unnamed, any = true, true
	}
	return apps, unnamed, any
}

// KeyMatcher is the addresses of one client: those identify keys as `key`,
// each address identified once. Nil for "" (every client).
func KeyMatcher(key string, identify func(ip string) ClientSeen) func(ip string) bool {
	if key == "" {
		return nil
	}
	memo := map[string]bool{}
	return func(ip string) bool {
		v, ok := memo[ip]
		if !ok {
			mac := ""
			if identify != nil {
				mac = identify(ip).MAC
			}
			v = ClientKey(mac, ip) == key
			memo[ip] = v
		}
		return v
	}
}

// BuildApps is the window as the page draws it: the open minute and the
// fifty-nine before it, summed, with each app's bytes per minute. `ts` is the
// reading that sent it, and nameOf names a device by its address. Pure apart
// from nameOf.
func BuildApps(w *appsWindow, ts int64, nameOf func(ip string) (name, mac string)) *AppUsagePayload {
	return BuildAppsFor(w, ts, nameOf, nil)
}

// BuildAppsFor is BuildApps for one client, its addresses those `match`
// accepts: every figure, the shares and the unnamed bytes are that client's
// alone, with its estimated active time (#173). Nil is every client.
func BuildAppsFor(w *appsWindow, ts int64, nameOf func(ip string) (name, mac string), match func(ip string) bool) *AppUsagePayload {
	start, end := w.span()
	sum := newAppsSum()
	spark := map[string][]float64{}
	activeApp := map[string]int{}
	activeAll, activeUnnamed := 0, 0
	for m, b := range w.minutes {
		if m < start || m >= end {
			continue
		}
		if match != nil {
			b = b.only(match)
			on, un, any := b.activeOf()
			for id := range on {
				activeApp[id]++
			}
			if un {
				activeUnnamed++
			}
			if any {
				activeAll++
			}
		}
		sum.addScaled(b, 1, false)
		i := (m - start) / appsMinuteMs
		for id, a := range b.apps {
			line := spark[id]
			if line == nil {
				line = make([]float64, appsWindowMinutes)
				spark[id] = line
			}
			line[i] += a.rx + a.tx
		}
	}
	whole := func(f float64) int64 { return int64(math.Round(f)) }
	total := sum.all.rx + sum.all.tx
	// From is when measuring began, if that is within the hour; never after
	// To.
	out := &AppUsagePayload{TS: ts, From: min(max(start, w.since), ts), To: ts,
		RxBytes: whole(sum.all.rx), TxBytes: whole(sum.all.tx), UnnamedBytes: whole(sum.unnamed.rx + sum.unnamed.tx),
		UnnamedRxBytes: whole(sum.unnamed.rx), UnnamedTxBytes: whole(sum.unnamed.tx),
		Apps: []AppUsage{}, Devices: map[string][]AppDevice{}, ActiveMin: activeAll, UnnamedActiveMin: activeUnnamed}

	for id, a := range sum.apps {
		if whole(a.rx+a.tx) == 0 {
			continue
		}
		app := a.app
		u := AppUsage{ID: id, Name: app.Name, Category: app.Category, Color: app.Color, Logo: app.Logo,
			Dark: app.Dark, Icon: app.Icon, Custom: app.Custom, RxBytes: whole(a.rx), TxBytes: whole(a.tx),
			TotalBytes: whole(a.rx + a.tx), Devices: len(a.devices), Spark: make([]int64, appsWindowMinutes),
			ActiveMin: activeApp[id]}
		for i, v := range spark[id] {
			u.Spark[i] = whole(v)
		}
		if total > 0 {
			u.Share = round4(100 * (a.rx + a.tx) / total)
		}
		best := 0.0
		for via, wt := range a.via {
			if wt > best || (wt == best && via < u.Via) {
				best, u.Via = wt, via
			}
		}
		devs := make([]AppDevice, 0, len(a.devices))
		for ip, d := range a.devices {
			dv := AppDevice{IP: ip, RxBytes: whole(d.rx), TxBytes: whole(d.tx)}
			if nameOf != nil {
				dv.Name, dv.MAC = nameOf(ip)
			}
			devs = append(devs, dv)
		}
		sort.Slice(devs, func(i, j int) bool {
			x, y := devs[i].RxBytes+devs[i].TxBytes, devs[j].RxBytes+devs[j].TxBytes
			if x != y {
				return x > y
			}
			return devs[i].IP < devs[j].IP
		})
		if len(devs) > appsDevicesPerApp {
			devs = devs[:appsDevicesPerApp]
		}
		if len(devs) > 0 {
			u.Top = firstNonEmptyStr(devs[0].Name, devs[0].IP)
		}
		out.Devices[id] = devs
		out.Apps = append(out.Apps, u)
	}
	sort.Slice(out.Apps, func(i, j int) bool {
		if out.Apps[i].TotalBytes != out.Apps[j].TotalBytes {
			return out.Apps[i].TotalBytes > out.Apps[j].TotalBytes
		}
		return out.Apps[i].Name < out.Apps[j].Name
	})
	return out
}

// AppClients is every client with traffic in the window, by device
// (ClientKey), busiest first, at most appsClientsMax: the client filter's
// choices and the Clients view's last hour (#173), each with its estimated
// active time. The addresses past the per-minute cap are left out rather than
// listed as one "other" client. Pure apart from identify, which is asked once
// per address.
func AppClients(w *appsWindow, identify func(ip string) ClientSeen) []AppClient {
	memo := map[string]ClientSeen{}
	ident := func(ip string) ClientSeen {
		c, ok := memo[ip]
		if !ok {
			if identify != nil {
				c = identify(ip)
			}
			if c.IP == "" {
				c.IP = canonIP(ip)
			}
			memo[ip] = c
		}
		return c
	}
	start, end := w.span()
	type acc struct {
		rx, tx float64
		active int
		seen   ClientSeen
		spark  []float64
	}
	by := map[string]*acc{}
	for m, b := range w.minutes {
		if m < start || m >= end {
			continue
		}
		clients, names, _ := b.byClient(ident)
		for key, apps := range clients {
			if key == ClientOther {
				continue
			}
			a := by[key]
			if a == nil {
				a = &acc{seen: names[key], spark: make([]float64, appsWindowMinutes)}
				by[key] = a
			}
			on := false
			i := int((m - start) / appsMinuteMs)
			for _, v := range apps {
				a.rx += v.Rx
				a.tx += v.Tx
				if i >= 0 && i < len(a.spark) {
					a.spark[i] += v.Rx + v.Tx
				}
				on = on || ActiveMinute(v)
			}
			if on {
				a.active++
			}
		}
	}
	out := make([]AppClient, 0, len(by))
	for key, a := range by {
		rx, tx := int64(math.Round(a.rx)), int64(math.Round(a.tx))
		if rx+tx <= 0 {
			continue
		}
		spark := make([]int64, len(a.spark))
		for i, v := range a.spark {
			spark[i] = int64(math.Round(v))
		}
		out = append(out, AppClient{Key: key, IP: a.seen.IP, Name: a.seen.Name, Host: a.seen.Host, MAC: a.seen.MAC,
			RxBytes: rx, TxBytes: tx, Bytes: rx + tx, ActiveMin: a.active, Spark: spark})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Bytes != out[j].Bytes {
			return out[i].Bytes > out[j].Bytes
		}
		return out[i].Key < out[j].Key
	})
	if len(out) > appsClientsMax {
		out = out[:appsClientsMax]
	}
	return out
}

// unnamedRows is the window's unnamed detail summed across its minutes, and
// whether any minute was cut.
func (w *appsWindow) unnamedRows() (map[unnamedKey]*unnamedRow, bool) {
	start, end := w.span()
	sum := newAppsSum()
	for m, b := range w.minutes {
		if m >= start && m < end {
			sum.partial = sum.partial || b.partial
			for k, r := range b.unnamedBy {
				x := sum.unnamedBy[k]
				if x == nil {
					x = &unnamedRow{asn: r.asn, owner: r.owner, reason: r.reason}
					sum.unnamedBy[k] = x
				}
				x.rx += r.rx
				x.tx += r.tx
			}
		}
	}
	return sum.unnamedBy, sum.partial
}

// BuildUnnamed is the last hour's unnamed traffic by client and destination,
// busiest first, every client's: a client's own unnamed bytes are its
// breakdown's, on the Clients page. Pure apart from nameOf.
//
// With `match` (one client's addresses, KeyMatcher) the rows and the totals
// are that client's alone: the totals from every minute's per-address sums,
// which no cap cuts.
func BuildUnnamed(w *appsWindow, ts int64, nameOf func(ip string) (name, mac string), match func(ip string) bool) AppUnnamed {
	start, end := w.span()
	out := AppUnnamed{From: min(max(start, w.since), ts), To: ts, Rows: []AppUnnamedRow{}}
	var rx, tx float64
	for m, b := range w.minutes {
		if m < start || m >= end {
			continue
		}
		if match == nil {
			rx += b.unnamed.rx
			tx += b.unnamed.tx
			continue
		}
		for ip, u := range b.unnamedOf {
			if match(ip) {
				rx += u.rx
				tx += u.tx
			}
		}
	}
	out.RxBytes, out.TxBytes = int64(math.Round(rx)), int64(math.Round(tx))
	rows, partial := w.unnamedRows()
	out.Partial = partial
	type kv struct {
		k unnamedKey
		r *unnamedRow
	}
	list := make([]kv, 0, len(rows))
	for k, r := range rows {
		if math.Round(r.rx+r.tx) > 0 && (match == nil || match(k.src)) {
			list = append(list, kv{k, r})
		}
	}
	sort.Slice(list, func(i, j int) bool {
		x, y := list[i].r.rx+list[i].r.tx, list[j].r.rx+list[j].r.tx
		if x != y {
			return x > y
		}
		if list[i].k.dst != list[j].k.dst {
			return list[i].k.dst < list[j].k.dst
		}
		if list[i].k.src != list[j].k.src {
			return list[i].k.src < list[j].k.src
		}
		return list[i].k.port < list[j].k.port
	})
	out.Total = len(list)
	if len(list) > appsUnnamedRows {
		list = list[:appsUnnamedRows]
	}
	names := map[string][2]string{}
	for _, e := range list {
		row := AppUnnamedRow{Dst: e.k.dst, Proto: e.k.proto, Port: e.k.port, ASN: e.r.asn, Owner: e.r.owner,
			Reason: e.r.reason, Client: e.k.src, RxBytes: int64(math.Round(e.r.rx)), TxBytes: int64(math.Round(e.r.tx))}
		if nameOf != nil {
			n, ok := names[e.k.src]
			if !ok {
				n[0], n[1] = nameOf(e.k.src)
				names[e.k.src] = n
			}
			row.ClientName, row.ClientMAC = n[0], n[1]
		}
		out.Rows = append(out.Rows, row)
	}
	return out
}

// canonIP is the address in netip's canonical form, so an IPv6 address the
// connection table and the DNS cache spell differently still joins.
func canonIP(s string) string {
	if a, err := netip.ParseAddr(s); err == nil {
		return a.Unmap().String()
	}
	return s
}

// DNSNames turns the DNS cache into address -> the names that lead to it,
// following CNAMEs back to the name a device asked for: `apps.mikrotik.com` is
// a CNAME for `global-balancer-e.mikrotik.com`, whose address therefore carries
// both names. Pure.
//
// ── BOUNDED, BECAUSE A DEVICE CHOOSES WHAT IS IN THE CACHE ──────────────────
//
// Any device on the network can make the router cache records from a domain it
// controls, including thousands of CNAMEs pointing at one name. Unbounded,
// that fan-in would be walked again for every address record of the target and
// every name kept, once a minute. So: at most dnsAliasesPerTarget aliases are
// remembered per name, at most dnsNamesPerAddr names per address (one set per
// address, shared across all of its records), and dnsNamesBudget names in all.
// Classification needs one name that matches; a handful is plenty.
func DNSNames(rows []routeros.Reply) map[string][]string {
	norm := func(s string) string { return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".") }
	aliasesOf := map[string][]string{} // target -> names that are CNAMEs for it
	type addr struct{ name, ip string }
	var addrs []addr
	for i, r := range rows {
		if i >= appsDNSMaxRows {
			break
		}
		name, data := norm(r["name"]), strings.TrimSpace(r["data"])
		if name == "" || data == "" {
			continue
		}
		switch r["type"] {
		case "CNAME":
			t := norm(data)
			if len(aliasesOf[t]) < dnsAliasesPerTarget {
				aliasesOf[t] = append(aliasesOf[t], name)
			}
		case "A", "AAAA":
			addrs = append(addrs, addr{name, canonIP(data)})
		}
	}
	out := map[string][]string{}
	seenFor := map[string]map[string]bool{}
	budget := dnsNamesBudget
	for _, a := range addrs {
		seen := seenFor[a.ip]
		if seen == nil {
			seen = map[string]bool{}
			seenFor[a.ip] = seen
		}
		queue := []string{a.name}
		for depth := 0; len(queue) > 0 && depth < 16; depth++ {
			var next []string
			for _, n := range queue {
				if seen[n] || len(out[a.ip]) >= dnsNamesPerAddr || budget <= 0 {
					continue
				}
				seen[n] = true
				out[a.ip] = append(out[a.ip], n)
				budget--
				next = append(next, aliasesOf[n]...)
			}
			queue = next
		}
	}
	return out
}

const (
	dnsAliasesPerTarget = 64
	dnsNamesPerAddr     = 32
	dnsNamesBudget      = 200000
)

// ── THE COLLECTOR ───────────────────────────────────────────────────────────

// Apps is the Apps Usage collector.
type Apps struct {
	ros    Reader
	emit   Emit
	leases LeaseSource
	nets   NetworkSource
	arp    ARPByIP
	owner  OwnerLookup
	// cat is the catalogue to name apps with; nil is apps.Current(), the
	// built-in one with the administrators' rules, read at every reading so a
	// rule saved now names the next one.
	cat    *apps.Catalogue
	cache  *roscache.Cache
	pollMs *pollInterval
	// v6 is the IPv6 half of the connection table (#172); nil reads IPv4 only.
	v6 *ConnsV6
	// clients is whether closed minutes carry their clients (#173): the
	// router's per-client history is being recorded. Nil is never.
	clients func() bool

	mu       sync.Mutex
	prev     map[string]bwPrev
	window   *appsWindow
	last     *AppUsagePayload
	onMinute func(AppMinute)

	dnsMu      sync.Mutex
	names      map[string][]string
	dnsAt      time.Time
	dnsReading bool

	// The IPv6 neighbor table, address -> MAC, read like the DNS cache: once a
	// minute in the background, replaced on each read.
	neighMu      sync.Mutex
	neigh        map[string]string
	neighAt      time.Time
	neighReading bool

	loop  *pollLoop
	sched scheduled
}

// NewApps builds the collector. Its poll period follows Bandwidth's range.
func NewApps(ros Reader, emit Emit, leases LeaseSource, nets NetworkSource, pollMs int) *Apps {
	a := &Apps{
		ros: ros, emit: emit, leases: leases, nets: nets,
		pollMs: newPollInterval(clampPoll(pollMs, 5000, 1000, 60000)),
		prev:   map[string]bwPrev{}, window: newAppsWindow(),
		names: map[string][]string{},
	}
	a.loop = newPollLoop(func() { a.Tick() }, func() time.Duration { return a.pollMs.duration() })
	a.sched = scheduled{
		loop: a.loop, menu: appsConnCmd.Path, fields: fieldsOf(appsConnCmd),
		cadence: a.pollMs.duration, apply: a.apply,
	}
	return a
}

// WithOwner attaches the network-owner lookup (AS number and name).
func (a *Apps) WithOwner(fn OwnerLookup) *Apps { a.owner = fn; return a }

// WithARP attaches the IP->MAC join used to name devices.
func (a *Apps) WithARP(x ARPByIP) *Apps { a.arp = x; return a }

// WithIPv6 adds the IPv6 half of the connection table (ConnsV6), shared with
// Connections and Bandwidth: its rows join the reading and its LAN prefixes the
// LAN ranges.
func (a *Apps) WithIPv6(v *ConnsV6) *Apps { a.v6 = v; return a }

// WithClients says when closed minutes carry their clients (AppMinute.Clients):
// while `on` answers true, which the session ties to the router's per-client
// history being recorded (#173). It also decides whether the IPv6 neighbor
// table is read.
func (a *Apps) WithClients(on func() bool) *Apps { a.clients = on; return a }

func (a *Apps) wantClients() bool { return a.clients != nil && a.clients() }

// OnMinute registers a callback for every minute the window closes: the
// stored history adds its bytes to the hour. Called outside the lock.
func (a *Apps) OnMinute(fn func(AppMinute)) *Apps { a.onMinute = fn; return a }

func (a *Apps) apply(rows []routeros.Reply, err error) {
	if err != nil {
		return
	}
	a.build(rows, time.Now().UnixMilli())
}

func (a *Apps) Tick() {
	if !a.ros.Connected() {
		return
	}
	rows, err := a.ros.Do(appsConnCmd)
	if err != nil {
		return
	}
	a.build(rows, time.Now().UnixMilli())
}

// refreshNames starts a DNS cache read when the map is older than appsDNSEvery
// and none is running. In the background, so a slow cache read never holds up
// the connection reading it would otherwise sit behind.
func (a *Apps) refreshNames() {
	a.dnsMu.Lock()
	if a.dnsReading || time.Since(a.dnsAt) < appsDNSEvery {
		a.dnsMu.Unlock()
		return
	}
	a.dnsReading = true
	a.dnsMu.Unlock()
	go func() {
		rows, err := a.ros.Do(appsDNSCmd)
		a.dnsMu.Lock()
		defer a.dnsMu.Unlock()
		a.dnsReading = false
		a.dnsAt = time.Now()
		if err == nil {
			a.names = DNSNames(rows)
		}
	}()
}

// refreshNeighbors starts an IPv6 neighbor read when the map is older than
// appsDNSEvery and none is running, in the background as refreshNames does.
// Only while clients are wanted and the IPv6 half is read; otherwise the map
// is emptied, so nothing stale names a client.
func (a *Apps) refreshNeighbors(want bool) {
	a.neighMu.Lock()
	if !want {
		a.neigh, a.neighAt = nil, time.Time{}
		a.neighMu.Unlock()
		return
	}
	if a.neighReading || time.Since(a.neighAt) < appsDNSEvery {
		a.neighMu.Unlock()
		return
	}
	a.neighReading = true
	a.neighMu.Unlock()
	go func() {
		rows, err := a.ros.Do(appsNeighCmd)
		a.neighMu.Lock()
		defer a.neighMu.Unlock()
		a.neighReading = false
		a.neighAt = time.Now()
		if err == nil {
			a.neigh = NeighborMACs(rows)
		}
	}()
}

// NeighborMACs is the IPv6 neighbor table as address -> MAC, the address in
// canonical form. A row with no MAC (an entry still resolving, or failed)
// names nothing. Pure.
func NeighborMACs(rows []routeros.Reply) map[string]string {
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		ip, mac := strings.TrimSpace(r["address"]), strings.TrimSpace(r["mac-address"])
		if ip == "" || mac == "" {
			continue
		}
		out[canonIP(ip)] = mac
	}
	return out
}

// build folds one reading into the window and sends the window.
func (a *Apps) build(rows []routeros.Reply, now int64) {
	// THE IPv6 HALF IS READ BEFORE THE LOCK: it is a router read.
	rows = a.v6.With(rows, a.pollMs.duration())
	lan := append(lanCidrsOf(a.nets), a.v6.LanPrefixes()...)
	a.refreshNames()
	clients := a.wantClients()
	a.refreshNeighbors(clients && a.v6.on())
	a.dnsMu.Lock()
	names, dnsAt := a.names, a.dnsAt
	a.dnsMu.Unlock()

	a.mu.Lock()
	rates := connRates(a.prev, rows, now)
	cat := a.cat
	if cat == nil {
		cat = apps.Current()
	}
	sum := SumApps(AppsInput{Rates: rates, LanCidrs: lan, Names: names, Owner: a.owner, Cat: cat})
	var identify func(string) ClientSeen
	if clients {
		identify = a.identify
	}
	closed, send := a.window.add(sum, now, a.pollMs.ms(), identify)
	var p *AppUsagePayload
	if send {
		p = BuildApps(a.window, now, a.nameOf)
		p.DNSNames = len(names)
		if !dnsAt.IsZero() {
			p.DNSAt = dnsAt.UnixMilli()
		}
		a.last = p
	}
	cb := a.onMinute
	a.mu.Unlock()

	if cb != nil {
		for _, m := range closed {
			cb(m)
		}
	}
	if p != nil {
		EvAppsUpdate.Emit(a.emit, appsRooms.Join(), *p)
	}
}

// nameOf names a device by its lease, then by ARP (or, for IPv6, the neighbor
// table) and the lease for that MAC: Bandwidth's chain.
func (a *Apps) nameOf(ip string) (string, string) {
	c := a.identify(ip)
	return firstNonEmptyStr(c.Name, c.Host), c.MAC
}

// identify is what is known of the device behind an address: the lease for
// the address; else its MAC from ARP or the IPv6 neighbor table, and the lease
// for that MAC.
func (a *Apps) identify(ip string) ClientSeen {
	out := ClientSeen{IP: canonIP(ip)}
	var leases *LeasesPayload
	if a.leases != nil {
		leases = a.leases.Last()
	}
	if l := LeaseForIP(leases, ip); l != nil {
		out.MAC, out.Name, out.Host = l.MAC, l.Name, l.HostName
		return out
	}
	if a.arp != nil {
		out.MAC, _ = a.arp.MACForIP(ip)
	}
	if out.MAC == "" {
		a.neighMu.Lock()
		out.MAC = a.neigh[out.IP]
		a.neighMu.Unlock()
	}
	if out.MAC == "" {
		return out
	}
	if l := LeaseForMAC(leases, out.MAC); l != nil {
		out.Name, out.Host = l.Name, l.HostName
	}
	return out
}

// lanCidrsOf is the configured LAN ranges from the DHCP networks collector.
func lanCidrsOf(nets NetworkSource) []string {
	if nets == nil {
		return nil
	}
	p := nets.Last()
	if p == nil {
		return nil
	}
	out := make([]string, 0, len(p.Networks))
	for _, n := range p.Networks {
		if n.CIDR != "" {
			out = append(out, n.CIDR)
		}
	}
	return out
}

// Last is the window last sent, nil before the first.
func (a *Apps) Last() *AppUsagePayload {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.last
}

// LiveFor is the last hour as Last sends it, for one client by its ClientKey
// ("" is every client): the client filter's view. Nil before the first
// reading.
func (a *Apps) LiveFor(client string) *AppUsagePayload {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.last == nil || client == "" {
		return a.last
	}
	p := BuildAppsFor(a.window, a.last.TS, a.nameOf, KeyMatcher(client, a.identify))
	p.DNSNames, p.DNSAt = a.last.DNSNames, a.last.DNSAt
	return p
}

// Clients is the clients with traffic in the last hour, by device, for the
// filter and the Clients view.
func (a *Apps) Clients() []AppClient {
	a.mu.Lock()
	defer a.mu.Unlock()
	return AppClients(a.window, a.identify)
}

// Unnamed is the last hour's unnamed traffic in detail, for every client or
// one, by its ClientKey ("" every client).
func (a *Apps) Unnamed(client string) AppUnnamed {
	a.mu.Lock()
	defer a.mu.Unlock()
	ts := a.window.prevTS
	var match func(string) bool
	if client != "" {
		match = KeyMatcher(client, a.identify)
	}
	return BuildUnnamed(a.window, ts, a.nameOf, match)
}

// Preview is how much of the last hour's unnamed traffic a rule would have
// named: the destinations (address, protocol, port) and their bytes. It asks
// the DNS cache's names in memory and says only how many matched, never which.
func (a *Apps) Preview(r apps.Rule) (dests int, bytes int64) {
	a.dnsMu.Lock()
	names := a.names
	a.dnsMu.Unlock()
	a.mu.Lock()
	rows, _ := a.window.unnamedRows()
	a.mu.Unlock()
	type dest struct{ dst, proto, port string }
	seen := map[dest]bool{}
	var b float64
	for k, row := range rows {
		port, _ := strconv.Atoi(k.port)
		if !r.Matches(names[canonIP(k.dst)], row.asn, k.proto, port) {
			continue
		}
		seen[dest{k.dst, k.proto, k.port}] = true
		b += row.rx + row.tx
	}
	return len(seen), int64(math.Round(b))
}

func (a *Apps) Suspend() { a.sched.end() }

func (a *Apps) Resume() {
	if a.ros.Connected() {
		a.sched.begin()
	}
}

func (a *Apps) Start() { a.sched.begin() }

func (a *Apps) Stop() { a.sched.end() }

// Reconnected clears the counters and the names: a reconnect usually means the
// router rebooted, every connection id is new and its cache is empty. The
// window stays: the minutes in it were measured, and the gap cap keeps the
// reconnect from adding any.
func (a *Apps) Reconnected() {
	a.sched.end()
	a.mu.Lock()
	a.prev = map[string]bwPrev{}
	a.mu.Unlock()
	a.dnsMu.Lock()
	a.names, a.dnsAt = map[string][]string{}, time.Time{}
	a.dnsMu.Unlock()
	a.neighMu.Lock()
	a.neigh, a.neighAt = nil, time.Time{}
	a.neighMu.Unlock()
	a.sched.begin()
}

// SetPollMs applies a new poll period to a running collector.
func (a *Apps) SetPollMs(ms int) {
	a.pollMs.set(ms)
	a.loop.retime()
	a.sched.retune()
}

// UseCache routes the connection read through the per-router cache, which is
// what makes it the same reading Connections and Bandwidth take.
func (a *Apps) UseCache(rc *roscache.Cache) {
	a.cache = rc
	a.sched.useCache(rc)
}
