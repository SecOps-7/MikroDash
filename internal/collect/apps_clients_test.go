package collect

import (
	"math"
	"strconv"
	"testing"

	"mikrodash/internal/apps"
	"mikrodash/internal/routeros"
)

// The per-client minutes (#173): what the stored per-client history adds up.
// Addresses are TEST-NET and MACs locally administered (02:), as the fixtures'
// anonymiser writes them.

// clientIdentity is a fake lease/ARP/neighbor join: two addresses of one
// device (its IPv4 and its IPv6) share a MAC; one address has none.
func clientIdentity(ip string) ClientSeen {
	switch ip {
	case "192.168.88.10", "2001:db8::10":
		return ClientSeen{MAC: "02:00:00:00:00:0A", IP: ip, Name: "Lounge TV", Host: "tv"}
	case "192.168.88.11":
		return ClientSeen{MAC: "02:00:00:00:00:0B", IP: ip, Host: "phone"}
	}
	return ClientSeen{IP: ip}
}

func sumClients(m AppMinute) (named map[string]AppBytes, unnamed AppBytes) {
	named = map[string]AppBytes{}
	for _, by := range m.Clients {
		for id, b := range by {
			if id == apps.UnnamedID {
				unnamed.Rx += b.Rx
				unnamed.Tx += b.Tx
				continue
			}
			x := named[id]
			x.Rx += b.Rx
			x.Tx += b.Tx
			named[id] = x
		}
	}
	return named, unnamed
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

// TestAClosedMinuteSplitsByClientAndAddsUp: every closed minute's clients add
// up to its apps and its unnamed bytes exactly, IPv4 and IPv6 alike; a
// device's two addresses are one client, keyed by its MAC; an address with no
// MAC is a client by address. Fails on the code before #173, whose minutes
// carry no clients.
func TestAClosedMinuteSplitsByClientAndAddsUp(t *testing.T) {
	w := newAppsWindow()
	r := SumApps(AppsInput{Rates: []ConnRate{
		netflixAt("192.168.88.10", 8),
		netflixAt("2001:db8::10", 2),
		{Src: "192.168.88.11", Dst: "52.113.194.132", Proto: "udp", DstPort: "3478", RxMbps: 1, TxMbps: 1},
		{Src: "192.168.88.12", Dst: "203.0.113.50", Proto: "tcp", DstPort: "443", RxMbps: 3},
	}, LanCidrs: []string{"192.168.88.0/24", "2001:db8::/64"}, Names: appsNames, Owner: appsOwner, Cat: apps.Default()})
	w.add(r, appsM+10_000, 5000, clientIdentity)
	w.add(r, appsM+15_000, 5000, clientIdentity)
	closed, _ := w.add(r, appsM+appsMinuteMs+2_000, 5000, clientIdentity)
	if len(closed) != 1 {
		t.Fatalf("closed %d minutes, want 1", len(closed))
	}
	m := closed[0]
	named, unnamed := sumClients(m)
	for id, b := range m.Apps {
		if !near(named[id].Rx, b.Rx) || !near(named[id].Tx, b.Tx) {
			t.Errorf("%s: clients sum %+v, the minute holds %+v", id, named[id], b)
		}
	}
	if len(named) != len(m.Apps) {
		t.Errorf("clients name apps %v, the minute %v", named, m.Apps)
	}
	if !near(unnamed.Rx, m.Unnamed.Rx) || unnamed.Rx == 0 {
		t.Errorf("clients' unnamed %+v, the minute's %+v", unnamed, m.Unnamed)
	}
	tv := m.Clients["mac:02:00:00:00:00:0a"]
	if tv == nil || !near(tv["netflix"].Rx, m.Apps["netflix"].Rx) {
		t.Errorf("the TV's IPv4 and IPv6 are not one client: %v", m.Clients)
	}
	if n := m.Names["mac:02:00:00:00:00:0a"]; n.Name != "Lounge TV" || n.IP != "192.168.88.10" || n.Host != "tv" {
		t.Errorf("the TV is named %+v, want its lease and its busiest address", n)
	}
	if m.Clients["ip:192.168.88.12"][apps.UnnamedID].Rx == 0 {
		t.Errorf("an address with no MAC is not its own client: %v", m.Clients)
	}
	if len(m.Clients) != 3 {
		t.Errorf("%d clients, want 3: %v", len(m.Clients), m.Clients)
	}
}

// TestAMinuteWithoutIdentifyKeepsNoClients: a router whose per-client history
// is off never has its clients leave the window.
func TestAMinuteWithoutIdentifyKeepsNoClients(t *testing.T) {
	w := newAppsWindow()
	r := appsSumOf(netflixAt("192.168.88.10", 8))
	w.add(r, appsM+10_000, 5000, nil)
	closed, _ := w.add(r, appsM+appsMinuteMs+2_000, 5000, nil)
	if len(closed) != 1 || closed[0].Clients != nil || closed[0].Names != nil {
		t.Fatalf("a minute closed without identify carries clients: %+v", closed)
	}
}

// TestTheClientCapKeepsTheTotals: past appsClientsPerMinute addresses, the
// quietest share ClientOther, and the minute still adds up.
func TestTheClientCapKeepsTheTotals(t *testing.T) {
	var rates []ConnRate
	for i := 0; i < appsClientsPerMinute+5; i++ {
		src := "10." + strconv.Itoa(i/250) + "." + strconv.Itoa(i%250) + ".1"
		rates = append(rates, netflixAt(src, 1+float64(i)))
	}
	s := appsSumOf(rates...)
	clients, names := s.byClient(func(ip string) ClientSeen { return ClientSeen{IP: ip} })
	if len(clients) != appsClientsPerMinute+1 || len(names) != appsClientsPerMinute {
		t.Fatalf("%d clients and %d names, want %d and %d", len(clients), len(names), appsClientsPerMinute+1, appsClientsPerMinute)
	}
	other := clients[ClientOther]["netflix"].Rx
	if !near(other, 1+2+3+4+5) {
		t.Errorf("other holds %v, want the five quietest (15)", other)
	}
	var sum float64
	for _, by := range clients {
		sum += by["netflix"].Rx
	}
	if !near(sum, s.apps["netflix"].rx) {
		t.Errorf("clients sum %v, the app %v", sum, s.apps["netflix"].rx)
	}
}

// TestClientKeyPrefersTheMAC: a MAC in any case is one key; no MAC, the
// address in canonical form.
func TestClientKeyPrefersTheMAC(t *testing.T) {
	if ClientKey("02:AA:BB:CC:DD:EE", "192.168.88.10") != ClientKey("02:aa:bb:cc:dd:ee", "192.168.88.99") {
		t.Error("one MAC in two cases is two clients")
	}
	if got := ClientKey("", "2001:DB8:0::10"); got != "ip:2001:db8::10" {
		t.Errorf("ClientKey of an IPv6 address = %q", got)
	}
}

// TestNeighborMACsMapsIPv6ToMAC: the table as /ipv6/neighbor/print gives it;
// an entry with no MAC yet names nothing.
func TestNeighborMACsMapsIPv6ToMAC(t *testing.T) {
	got := NeighborMACs([]routeros.Reply{
		{"address": "2001:DB8::10", "mac-address": "02:00:00:00:00:0A"},
		{"address": "fe80::1", "mac-address": ""},
	})
	if got["2001:db8::10"] != "02:00:00:00:00:0A" || len(got) != 1 {
		t.Errorf("NeighborMACs = %v", got)
	}
}

// TestIdentifyNamesAnIPv6ClientByItsNeighborMAC: with no lease for the
// address and no ARP entry, the neighbor table's MAC names the device, and
// the lease for that MAC names it further (decision 4).
func TestIdentifyNamesAnIPv6ClientByItsNeighborMAC(t *testing.T) {
	a := &Apps{neigh: map[string]string{"2001:db8::10": "02:00:00:00:00:0A"}}
	if got := a.identify("2001:DB8::10"); got.MAC != "02:00:00:00:00:0A" || got.IP != "2001:db8::10" {
		t.Errorf("identify = %+v", got)
	}
	if got := a.identify("2001:db8::99"); got.MAC != "" {
		t.Errorf("an unknown address got a MAC: %+v", got)
	}
}

// TestAMinuteIsActiveFromEightKiB: the threshold edge, both directions
// summed (decision 3). Fails on any other threshold.
func TestAMinuteIsActiveFromEightKiB(t *testing.T) {
	for _, c := range []struct {
		b    AppBytes
		want bool
	}{
		{AppBytes{Rx: 8192}, true},
		{AppBytes{Rx: 8191}, false},
		{AppBytes{Rx: 4096, Tx: 4096}, true},
		{AppBytes{Rx: 4096, Tx: 4095}, false},
		{AppBytes{}, false},
	} {
		if got := ActiveMinute(c.b); got != c.want {
			t.Errorf("ActiveMinute(%+v) = %v, want %v", c.b, got, c.want)
		}
	}
}
