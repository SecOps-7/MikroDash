package collect

// DHCP leases — the port of src/collectors/dhcpLeases.js.
//
//	/ip/dhcp-server/print         each server and the interface it serves
//	/interface/vlan/print         that interface's VLAN id, when it is a VLAN
//	/ip/dhcp-server/lease/print   the leases themselves
//
// A lease carries only its SERVER NAME, so the interface and the VLAN behind it
// have to be joined from the server config. Both tables change rarely, so they
// are re-read with the leases rather than polled separately — and reading them
// FIRST matters: the first lease applied must already be able to resolve them,
// or the payload carries leases with no interface until something forces a
// re-read.
//
// ── INSERTION ORDER IS PART OF THE PAYLOAD ───────────────────────────────────
//
// The Node collector keeps leases in a `Map` keyed by IP and emits
// `[...byIP.entries()]`, so the array is in the order the router first mentioned
// each address. A Go map has no order at all, and ranging one produces a
// different array on every run — which the golden would catch, but as an
// unstable diff that reads like flakiness rather than like a bug. The order is
// therefore kept explicitly.
//
// The two JavaScript details that go with it, both reproduced:
//
//   - re-setting an existing key does NOT move it to the end, so a lease that
//     changes state keeps its position;
//   - deleting and re-adding DOES move it to the end, because it is a new key.
//
// ── DELIVERY: STREAMED OR POLLED, ONE PARSE ────────────────────────────────
//
// The lease table streams as an `=interval=` print through the scheduler when
// the router's collection mode says Stream (internal/session/streammenus.go),
// and is polled otherwise. applyLease is the same code either way, so the mode
// changes delivery and not the payload.

import (
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"mikrodash/internal/routeros"
)

var (
	dhcpServersCmd = routeros.Cmd{Path: "/ip/dhcp-server/print",
		Args: []string{"=.proplist=name,interface"}}
	dhcpVlansCmd = routeros.Cmd{Path: "/interface/vlan/print",
		Args: []string{"=.proplist=name,vlan-id"}}
	dhcpLeasesCmd = routeros.Cmd{Path: "/ip/dhcp-server/lease/print",
		Args: []string{"=.proplist=.id,.dead,address,active-address,mac-address," +
			"active-mac-address,status,comment,host-name,server,dynamic,disabled"}}
)

// Lease is one row as the page renders it. FIELD ORDER IS THE EMITTED KEY ORDER
// and matches `{ ip, ...v }` in _emitLeases, so the JSON reads the same as the
// Node payload the golden captured.
type Lease struct {
	IP       string `json:"ip"`
	Name     string `json:"name"`
	MAC      string `json:"mac"`
	HostName string `json:"hostName"`
	Comment  string `json:"comment"`
	Status   string `json:"status"`
	Server   string `json:"server"`
	Iface    string `json:"iface"`
	VlanID   string `json:"vlanId"`
	// ID lets the page open a lease in the edit form; Dynamic is what tells a
	// reservation from a lease the server handed out, which is the difference
	// between an editable row and one that only offers "make static".
	ID      string `json:"id"`
	Dynamic bool   `json:"dynamic"`
	// Disabled is the operator having switched the reservation off. The row is
	// still LISTED - the lease table is where you go to see it and turn it back
	// on - but it no longer resolves a hostname anywhere. See LeaseForIP.
	Disabled bool `json:"disabled"`
}

// LeaseServer is one entry in the filter above the table.
type LeaseServer struct {
	Name   string `json:"name"`
	Iface  string `json:"iface"`
	VlanID string `json:"vlanId"`
	Count  int    `json:"count"`
}

type LeasesPayload struct {
	TS      int64         `json:"ts"`
	Leases  []Lease       `json:"leases"`
	Servers []LeaseServer `json:"servers"`
}

type serverMeta struct{ iface, vlanID string }

// DHCPLeases is the collector.
type DHCPLeases struct {
	tableCore[LeasesPayload]
	emit Emit

	// mu guards the tables below, which LeaseIPs and UsedLeaseIPs serve to other
	// collectors while a reading may be replacing them.
	mu sync.Mutex
	// order is the IPs in the order first seen; byIP is the lease behind each.
	// Together they are the JavaScript Map this payload depends on.
	order  []string
	byIP   map[string]Lease
	byMAC  map[string]string // mac → ip, for the name lookups other pages make
	server map[string]serverMeta
}

func NewDHCPLeases(ros Reader, emit Emit, pollMs int) *DHCPLeases {
	d := &DHCPLeases{
		emit: emit,
		byIP: map[string]Lease{}, byMAC: map[string]string{},
		server: map[string]serverMeta{},
	}
	// The bounds src/collectors/dhcpLeases.js applies: a ten-minute default,
	// because this is a table of configuration rather than a live gauge.
	d.setup(d, ros, pollMs, tableSpec{cmd: dhcpLeasesCmd, poll: [3]int{600000, 500, 600000}})
	return d
}

// loadServerMap resolves each DHCP server to its interface, and that interface
// to a VLAN id when it is a VLAN. A server on a plain ether interface simply has
// no vlanId.
//
// FAILURE HERE IS NOT FATAL. Leases still carry their server name, so the filter
// degrades to server-only rather than disappearing — which is why this warns and
// returns instead of failing the read.
func (d *DHCPLeases) loadServerMap() {
	servers, err := d.ros.Do(dhcpServersCmd)
	if err != nil {
		log.Printf("[leases] server/VLAN map unavailable: %v", err)
		return
	}
	// THROUGH THE CACHE, with NO TOLERANCE OF ITS OWN -- the zero TTL.
	//
	// The cache judges freshness by the SHORTEST tolerance any consumer asked
	// for, so a zero here means "serve me from whatever another consumer keeps
	// fresh, and fetch when nobody does". That is right for this collector and
	// only because it is the slowest: it polls every ten minutes, against vlans
	// at five seconds and topology at thirty, so anything it is handed is far
	// fresher than what it would have fetched. A FAST consumer must never pass
	// zero -- it would inherit a slow consumer's tolerance and read stale rows.
	vlans, err := readVia(d.cache, d.ros, dhcpVlansCmd, 0)
	if err != nil {
		log.Printf("[leases] server/VLAN map unavailable: %v", err)
		return
	}
	vlanByName := make(map[string]string, len(vlans))
	for _, v := range vlans {
		if v["name"] != "" {
			vlanByName[v["name"]] = v["vlan-id"]
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	clear(d.server)
	for _, s := range servers {
		if s["name"] == "" {
			continue
		}
		iface := s["interface"]
		d.server[s["name"]] = serverMeta{iface: iface, vlanID: vlanByName[iface]}
	}
}

// applyLease folds one row in. The caller holds the lock.
func (d *DHCPLeases) applyLease(l routeros.Reply) {
	ip := l["address"]
	if ip == "" {
		ip = l["active-address"]
	}
	mac := l["mac-address"]
	if mac == "" {
		mac = l["active-mac-address"]
	}
	if mac == "" {
		mac = l["mac"]
	}
	status := l["status"]

	// Prune expired and removed leases so the maps do not grow without bound on
	// a long-running instance. These arrive as `.dead` OR as a status, and both
	// spellings are handled because both occur.
	if l[".dead"] == "true" || status == "expired" || status == "removed" {
		d.forget(ip, mac)
		return
	}

	// The comment wins over the host name: an operator who labelled a device
	// meant that label to be what they see.
	name := strings.TrimSpace(l["comment"])
	if name == "" {
		name = strings.TrimSpace(l["host-name"])
	}
	meta := d.server[l["server"]]

	if ip != "" {
		prev, seen := d.byIP[ip]
		if !seen {
			d.order = append(d.order, ip)
		}
		// ── AN ENABLED LEASE KEEPS THE ADDRESS ───────────────────────────────
		//
		// `byIP` holds ONE lease per address and the last row written used to
		// win. An operator who disables an old reservation and makes a new
		// active one for the same IP - the case reported in #139 - has two rows
		// on that address, and whichever RouterOS mentioned second took the
		// slot. Half the time that was the disabled one, and the active host
		// then had no lease at all: not a wrong name, NO name.
		//
		// Filtering at lookup time cannot fix that, because by then the active
		// lease has already been thrown away. So the choice is made here, and
		// it is made once: a disabled row never displaces an enabled one.
		//
		// Found by replaying both orders in a test. A single order would have
		// passed on the broken code half the time.
		if seen && boolOf(l["disabled"]) && !prev.Disabled {
			if mac != "" {
				d.byMAC[mac] = ip
			}
			return
		}
		d.byIP[ip] = Lease{
			IP: ip, Name: name, MAC: mac, HostName: l["host-name"],
			Comment: l["comment"], Status: status, Server: l["server"],
			Iface: meta.iface, VlanID: meta.vlanID,
			ID: l[".id"], Dynamic: boolOf(l["dynamic"]),
			Disabled: boolOf(l["disabled"]),
		}
	}
	if mac != "" && ip != "" {
		d.byMAC[mac] = ip
	}
}

// forget drops a lease from both maps AND from the order, which is the half a
// plain delete would miss — a stale IP left in `order` emits a zero-valued lease
// for an address the router no longer knows.
func (d *DHCPLeases) forget(ip, mac string) {
	if ip != "" {
		if _, ok := d.byIP[ip]; ok {
			delete(d.byIP, ip)
			for i, v := range d.order {
				if v == ip {
					d.order = append(d.order[:i], d.order[i+1:]...)
					break
				}
			}
		}
	}
	if mac != "" {
		delete(d.byMAC, mac)
	}
}

// serverSummary is the filter list above the table.
//
// Built from the leases actually PRESENT rather than from the server table, so a
// server whose config could not be read — one added since the last connect —
// still appears, just without its interface and VLAN.
//
// sort.SliceStable, not sort.Slice: JavaScript's sort has been stable since
// ES2019, so two servers with the same lease count keep the order they were
// first seen in. An unstable sort would reshuffle the filter between ticks for
// no reason the operator could see.
func (d *DHCPLeases) serverSummary(leases []Lease) []LeaseServer {
	return buildLeaseServers(leases, d.server)
}

// buildLeaseServers groups the leases by DHCP server, in first-seen order,
// annotated from the server map.
//
// Phase 4.1: no receiver, no I/O. The server map arrives as an argument for the
// same reason prior state does elsewhere -- everything the result depends on is
// passed in, so this can be checked by handing it two maps.
func buildLeaseServers(leases []Lease, servers map[string]serverMeta) []LeaseServer {
	counts := map[string]int{}
	var names []string // first-seen order, which the counts map cannot keep
	for _, l := range leases {
		if l.Server == "" {
			continue
		}
		if _, seen := counts[l.Server]; !seen {
			names = append(names, l.Server)
		}
		counts[l.Server]++
	}
	out := make([]LeaseServer, 0, len(names))
	for _, n := range names {
		meta := servers[n]
		out = append(out, LeaseServer{
			Name: n, Iface: meta.iface, VlanID: meta.vlanID, Count: counts[n]})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Count > out[j].Count })
	return out
}

// build assembles the payload. The caller holds the lock.
func (d *DHCPLeases) build() *LeasesPayload {
	return BuildLeases(d.order, d.byIP, d.server, time.Now())
}

// BuildLeases assembles the leases payload from the table the collector keeps.
//
// Phase 4.1, and this one is shaped by what the collector actually is. The other
// derivations take rows and return a payload; this table is built INCREMENTALLY,
// because the listen stream applies one lease at a time, so the accumulated state
// IS the input. Passing it in rather than reaching for a receiver is the same
// rule as everywhere else -- everything the result depends on arrives as an
// argument, including the clock.
//
// `order` and `byIP` are read and never written, so a caller cannot have its
// table quietly rearranged by rendering it.
func BuildLeases(order []string, byIP map[string]Lease,
	servers map[string]serverMeta, now time.Time) *LeasesPayload {

	leases := make([]Lease, 0, len(order))
	for _, ip := range order {
		if l, ok := byIP[ip]; ok {
			leases = append(leases, l)
		}
	}
	return &LeasesPayload{
		TS:      now.UnixMilli(),
		Leases:  leases,
		Servers: buildLeaseServers(leases, servers),
	}
}

// apply is what the scheduler calls with the lease table, and is everything
// RefreshNow does once it has the rows. The server map keeps its own read, which
// on the scheduled path happens in `preRead` below.
func (d *DHCPLeases) derive(rows []routeros.Reply, err error, _ bool) (*LeasesPayload, string) {
	if err != nil {
		log.Printf("[leases] load failed: %v", err)
		return nil, ""
	}
	// The server/VLAN map first: a reservation on a server this process has not
	// seen before needs it.
	d.loadServerMap()
	d.mu.Lock()
	// A FULL READ REPLACES. It must not merge.
	//
	// `/ip/dhcp-server/lease/print` never carries the `.dead` flag that removals
	// arrive with — that appears only on the listen stream — so a merging re-read
	// prunes nothing, and a lease that vanished during a disconnect stays for
	// good. The table then only ever grows, and a phantom keeps whatever status
	// it last had (usually `bound`), so no downstream filtering can undo it.
	//
	// Reported on a CCR2004: two /23 pools read 509/509 because every address the
	// pool had ever handed out was still in the table.
	//
	// CLEARED AFTER THE READ RETURNS, never before — the early return above
	// leaves the previous table standing rather than blanking it, along with
	// every name lookup hanging off it.
	d.byIP = make(map[string]Lease, len(rows))
	d.byMAC = make(map[string]string, len(rows))
	d.order = d.order[:0]
	for _, l := range rows {
		d.applyLease(l)
	}
	payload := d.build()
	d.mu.Unlock()
	return payload, ""
}

// send is the lease list, router-wide. NO FINGERPRINT: it is read every ten
// minutes by default, and every reading is sent.
func (d *DHCPLeases) send(p LeasesPayload) {
	// PAGE-SCOPED, where the live app broadcasts to the whole router room.
	// Nothing user-visible turns on it today: the only consumer here is the DHCP
	// page, and a viewer on the Dashboard was served by Node when this was written. When
	// the Dashboard is ported it consumes leases too, and this has to widen.
	// ── ROUTER-WIDE, BECAUSE THE LIVE ONE IS ──────────────────────────────
	//
	// `dhcpLeases.js:83` is `this.io.emit('leases:list', payload)` — every
	// socket, no room. This was scoped to `page-dhcp`, which looks tidier and is
	// wrong: TWO consumers live outside that page.
	//
	//	the dashboard's DHCP Leases card   showed 0 where live showed 42
	//	`web/src/pages/connections.ts`     uses leases to name a device by IP, so
	//	                                   without them every connection renders
	//	                                   as a bare address
	//
	// Measured 2026-08-29 by comparing the two dashboards nine seconds after
	// sign-in, after the operator reported cards with no data.
	EvLeasesList.Emit(d.emit, "", p)
}

// reset has nothing to forget: a full reading replaces every table.
func (d *DHCPLeases) reset() {}

// LeaseIPs is every address currently known, whatever its state. dhcpNetworks
// counts these per subnet.
func (d *DHCPLeases) LeaseIPs() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]string, len(d.order))
	copy(out, d.order)
	return out
}

// UsedLeaseIPs is the addresses actually held, for the utilisation arithmetic.
//
// ── A DENY-LIST, AND DELIBERATELY SO ────────────────────────────────────────
//
// An address is in use unless its status is `waiting`. RouterOS documents
// `waiting | testing | declined | offered | bound | authorizing | conflict`, and
// `waiting` alone means a static reservation nobody currently holds. Everything
// else holds the address against other clients: `testing` and `authorizing` are
// mid-allocation, and a `declined` or `conflict` address stays busy for the
// lease time.
//
// If RouterOS gains a status that should count as used, a deny-list over-counts
// by one address; an allow-list would silently drop it out of the total. AN
// EMPTY STATUS COUNTS AS USED for the same reason — it comes from a partial
// stream row, never from an untaken reservation, which reports `waiting`.
//
// This replaces an `ActiveLeaseIPs` that allowed only `bound`/`offered`. It was
// unused, and it is the exact shape the live repo's own notes warn against: it
// under-counts every transient state.
//
// ── THE LEASE TABLE IS A DIFFERENT QUESTION ─────────────────────────────────
//
// `build()` still lists everything, `waiting` included. Only the arithmetic
// filters — a page that hides reservations is worse than one that miscounts
// them.
func (d *DHCPLeases) UsedLeaseIPs() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	var out []string
	for _, ip := range d.order {
		if strings.EqualFold(d.byIP[ip].Status, "waiting") {
			continue
		}
		out = append(out, ip)
	}
	return out
}

// VlanClients is the VLAN page's client count: per VLAN id, the distinct
// devices holding a BOUND lease from a DHCP server that serves that VLAN's
// interface (collect.LeaseCounts).
//
// ── WHY THIS JOIN ───────────────────────────────────────────────────────────
//
// It is data this collector already holds: each lease is stamped with the
// VLAN id of its server's interface when it is applied (loadServerMap), so
// the count costs no read of its own. The alternatives are worse answers to
// "who is on this VLAN": an ARP entry outlives the device by minutes and
// includes the router's own neighbours, and the bridge host table counts MACs
// (a phone and its randomised MAC twice) on ports rather than clients.
//
// `bound` ONLY, an allow-list, unlike UsedLeaseIPs: that one asks whether an
// address is TAKEN, this asks whether a device is THERE. RouterOS documents
// `bound` as "the client uses the address"; `waiting` is an untaken
// reservation, `offered` a client that has not yet accepted, and `declined`
// or `conflict` no client at all. A disabled reservation is never a client.
//
// DISTINCT BY MAC (the address when a lease carries none), so a device with
// two leases on one VLAN counts once. One device bound on two VLANs is a
// client of both, and counts in each.
//
// Keyed by STRING, the vlanId as RouterOS sent it: BuildVlanRows coerces.
func (d *DHCPLeases) VlanClients() map[string]int {
	d.mu.Lock()
	defer d.mu.Unlock()
	seen := map[string]map[string]bool{}
	for _, l := range d.byIP {
		if l.VlanID == "" || l.Disabled || !strings.EqualFold(l.Status, "bound") {
			continue
		}
		who := strings.ToUpper(l.MAC)
		if who == "" {
			who = l.IP
		}
		if seen[l.VlanID] == nil {
			seen[l.VlanID] = map[string]bool{}
		}
		seen[l.VlanID][who] = true
	}
	out := make(map[string]int, len(seen))
	for id, devices := range seen {
		out[id] = len(devices)
	}
	return out
}

// ── A DISABLED LEASE NEVER RESOLVES A NAME ──────────────────────────────────
//
// Issue #139. A disabled reservation kept resolving hostnames, and the way it
// went wrong was worse than a stale label: every lookup returned the FIRST row
// matching the address, and the payload is in the order the router first
// mentioned each IP. So an old disabled lease for 10.0.0.50 beat the new active
// one for the same address, and live traffic was labelled with the name of the
// device it replaced.
//
// The operator's own words on the issue: "MikroDash should strictly ignore a
// disabled lease if there is an active lease already occupying that same IP."
// Skipping disabled rows outright is the simpler rule with the same effect - the
// active lease is then the only candidate, and where there is no active lease
// the row simply shows no hostname rather than a wrong one.
//
// ── FILTERED HERE, NOT IN THE COLLECTOR ─────────────────────────────────────
//
// `LeasesPayload` also draws the DHCP Leases page, and an operator who disabled
// a reservation still needs to SEE it there to turn it back on. So the row keeps
// travelling and stops being an answer to "what is this address called".
//
// Both lookups live here so the rule is written once. Four callers had their own
// copy of the scan - Connections, Bandwidth, Wireless and Topology - and a rule
// applied in three of them is a bug report from whichever card was missed.

// LeaseForIP is the lease naming an address, or nil. Disabled rows are skipped.
func LeaseForIP(p *LeasesPayload, ip string) *Lease {
	if p == nil || ip == "" {
		return nil
	}
	for i := range p.Leases {
		if p.Leases[i].Disabled {
			continue
		}
		if p.Leases[i].IP == ip {
			return &p.Leases[i]
		}
	}
	return nil
}

// LeaseForMAC is the lease naming a MAC, or nil. Disabled rows are skipped.
//
// Case-insensitive, because RouterOS reports a MAC upper-case here and the ARP
// table is not guaranteed to agree with it.
func LeaseForMAC(p *LeasesPayload, mac string) *Lease {
	if p == nil || mac == "" {
		return nil
	}
	for i := range p.Leases {
		if p.Leases[i].Disabled {
			continue
		}
		if strings.EqualFold(p.Leases[i].MAC, mac) {
			return &p.Leases[i]
		}
	}
	return nil
}
