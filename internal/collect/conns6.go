package collect

import (
	"maps"
	"net/netip"
	"strings"
	"sync"
	"time"

	"mikrodash/internal/roscache"
	"mikrodash/internal/routeros"
)

// ConnsV6 is the IPv6 half of the connection table (#172), shared by the three
// collectors that read the IPv4 half: Connections, Bandwidth and Apps Usage.
//
// ── READ WHILE ONE OF THEIR PAGES IS OPEN, OR APPS USAGE RECORDS ───────────
//
// The connection table is the heaviest read this app makes, and the IPv6 one is
// a second table on top of it. It is read while somebody has Connections,
// Bandwidth or Apps Usage open (the operator's decision D4), and while Apps
// Usage records the router's stored history (Reporting on, 2026-12-02): the
// live view and the history are one window, so both hold IPv6 for every minute
// or for none. Not for a Dashboard card on its own, and not on a router with
// IPv6 turned off (IPv6Probe). The session decides (session.wantsConns6).
//
// ── ONE READ FOR THREE ──────────────────────────────────────────────────────
//
// Each collector asks when its own reading arrives, through the per-router
// read cache, with the same field list as the IPv4 read (connsCmd). Three
// collectors asking in one poll cost one read. It is always a poll, even where
// the IPv4 half streams: a stream would hold a channel open for a table nobody
// may be looking at a second from now.
//
// ── ITS ROW IDS ARE MADE ITS OWN ────────────────────────────────────────────
//
// `*5` exists in both tables, and the rates are keyed by row id, so an IPv6 row
// is given the id `v6:*5`. The rows the cache holds are copied, never edited:
// the cache's slice is shared with every other reader.
type ConnsV6 struct {
	ros   Reader
	cache *roscache.Cache
	want  func() bool
	probe IPv6Probe

	mu    sync.Mutex
	lan   []string
	lanAt time.Time
}

// conns6Cmd is the IPv6 connection table with the IPv4 read's field list. The
// two menus have the same 40 fields (RouterOS 7.25.2), addresses bare and ports
// in their own field, so every step after the read applies unchanged.
var conns6Cmd = routeros.Cmd{Path: "/ipv6/firewall/connection/print", Args: connsCmd.Args}

// The reads behind the IPv6 LAN prefixes (decision D5): the router's IPv6
// addresses, and the interfaces its DHCP clients run on, which are its uplinks.
var (
	lan6AddrCmd   = routeros.Cmd{Path: "/ipv6/address/print", Args: []string{"=.proplist=address,interface,link-local,disabled,invalid"}}
	lan6Client6   = routeros.Cmd{Path: "/ipv6/dhcp-client/print", Args: []string{"=.proplist=interface"}}
	lan6Client4   = routeros.Cmd{Path: "/ip/dhcp-client/print", Args: []string{"=.proplist=interface"}}
	lan6PrefixTTL = 60 * time.Second
)

// NewConnsV6 builds the shared IPv6 half. `want` is "is Connections, Bandwidth
// or Apps Usage open on this router, or is Apps Usage recording it".
func NewConnsV6(ros Reader, want func() bool) *ConnsV6 {
	return &ConnsV6{ros: ros, want: want}
}

// UseCache routes the reads through the per-router cache, which is what makes
// three askers one read.
func (v *ConnsV6) UseCache(c *roscache.Cache) {
	if v != nil {
		v.cache = c
	}
}

// Reset forgets the IPv6 answer and the LAN prefixes: a new connection.
func (v *ConnsV6) Reset() {
	if v == nil {
		return
	}
	v.probe.Reset()
	v.mu.Lock()
	v.lan, v.lanAt = nil, time.Time{}
	v.mu.Unlock()
}

// on reports whether the IPv6 half is read at all right now.
func (v *ConnsV6) on() bool {
	if v == nil || v.want == nil || !v.want() {
		return false
	}
	v.probe.Probe(v.ros)
	return !v.probe.Off()
}

// With is the IPv4 rows with the IPv6 rows after them, when the IPv6 half is
// on; otherwise the IPv4 rows unchanged. `ttl` is the caller's poll interval,
// so a reading is shared within one poll and never older than one. A failed
// IPv6 read leaves the IPv4 reading as it was.
func (v *ConnsV6) With(rows []routeros.Reply, ttl time.Duration) []routeros.Reply {
	if !v.on() {
		return rows
	}
	six, err := readVia(v.cache, v.ros, conns6Cmd, ttl)
	if err != nil || len(six) == 0 {
		return rows
	}
	out := make([]routeros.Reply, 0, len(rows)+len(six))
	out = append(out, rows...)
	for _, r := range six {
		c := maps.Clone(r)
		if id := c[".id"]; id != "" {
			c[".id"] = "v6:" + id
		}
		out = append(out, c)
	}
	return out
}

// LanPrefixes are the IPv6 prefixes that count as LAN (decision D5): the global
// (and unique local) prefixes on the router's interfaces, except its uplinks.
// Empty when the IPv6 half is off. Re-read at most once a minute: addresses
// change when somebody edits them.
//
// AN UPLINK IS AN INTERFACE A DHCP CLIENT RUNS ON, of either family. That is how
// a home or small-office router meets its ISP, and the delegated prefix is
// assigned to the LAN side. A link-local address is never a LAN prefix: every
// interface has one, so it would make every neighbour on every link "LAN".
func (v *ConnsV6) LanPrefixes() []string {
	if !v.on() {
		return nil
	}
	v.mu.Lock()
	if !v.lanAt.IsZero() && time.Since(v.lanAt) < lan6PrefixTTL {
		out := v.lan
		v.mu.Unlock()
		return out
	}
	v.mu.Unlock()

	addrs, err := readVia(v.cache, v.ros, lan6AddrCmd, lan6PrefixTTL)
	if err != nil {
		return nil
	}
	uplinks := map[string]bool{}
	for _, cmd := range []routeros.Cmd{lan6Client6, lan6Client4} {
		rows, _ := readVia(v.cache, v.ros, cmd, lan6PrefixTTL)
		for _, r := range rows {
			if n := strings.TrimSpace(r["interface"]); n != "" {
				uplinks[n] = true
			}
		}
	}
	prefixes := lanPrefixesOf(addrs, uplinks)
	v.mu.Lock()
	v.lan, v.lanAt = prefixes, time.Now()
	v.mu.Unlock()
	return prefixes
}

// lanPrefixesOf is LanPrefixes without the reads. Pure.
func lanPrefixesOf(addrs []routeros.Reply, uplinks map[string]bool) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, r := range addrs {
		if r["disabled"] == "true" || r["invalid"] == "true" || r["link-local"] == "true" {
			continue
		}
		if uplinks[strings.TrimSpace(r["interface"])] {
			continue
		}
		p, err := netip.ParsePrefix(strings.TrimSpace(r["address"]))
		if err != nil || !p.Addr().Is6() || p.Addr().Is4In6() {
			continue
		}
		a := p.Addr()
		if a.IsLinkLocalUnicast() || a.IsLoopback() || a.IsMulticast() || a.IsUnspecified() || p.Bits() == 0 {
			continue
		}
		s := p.Masked().String()
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}
