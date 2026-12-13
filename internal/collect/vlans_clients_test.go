package collect

// The VLAN page's Clients column, replayed from a real capture.
//
// The AX3 capture has three DHCP servers, each on a VLAN interface of the
// bridge (Home on VLAN 5, IoT on 10, Guest on 20), and the VLAN capture from
// the same router names those three interfaces. So the join the live session
// makes - lease -> server -> server's interface -> that interface's vlan-id -
// can be driven end to end from what the router said, and the counts read off
// the payload the page renders.
//
// ── WHY THE NUMBERS ARE BELOW THE RAW BOUND COUNTS ──────────────────────────
//
// The capture holds 46 leases (16 bound on Home, 27 on IoT, 2 on Guest), but
// the anonymiser maps every address into one /24 (TEST-NET-2), and seven of
// them collide. The lease collector keys its table by address, so on THIS
// capture it holds 39 leases; the counts below are what it holds: 11, 25 and 2.
// On a router the three subnets are disjoint and nothing collides. The rules
// the count applies (bound only, distinct by MAC, disabled never) are pinned
// row by row in TestVlanClientsCountsBoundDevicesOnce, where the rows are
// chosen to make each rule observable.

import (
	"path/filepath"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/routeros"
)

func ax3Fixture(t *testing.T, name string) fixture {
	t.Helper()
	var f fixture
	readJSON(t, filepath.Join(testdata, "fixtures", "Mikrotik identity-0cc5 AX3", name), &f)
	return f
}

func TestVlanClientCountsFromARealCapture(t *testing.T) {
	quiet := hub.NewRelay(func(string, hub.Named, any) {})
	leases := NewDHCPLeases(newReplayReader(ax3Fixture(t, "dhcpLeases.json")), quiet, 600000)
	leases.RefreshNow()

	v := NewVlans(newReplayReader(ax3Fixture(t, "vlans.json")), quiet, nil, leases, 30000)
	v.Tick()
	p := v.Last()
	if p == nil {
		t.Fatal("the VLAN collector produced no payload")
	}
	got := map[int]int{}
	for _, row := range p.Vlans {
		got[row.VlanID] = row.Clients
	}
	for id, want := range map[int]int{5: 11, 10: 25, 20: 2} {
		if got[id] != want {
			t.Errorf("VLAN %d shows %d clients, want %d", id, got[id], want)
		}
	}
	// Every other VLAN on this bridge has no DHCP server, so no clients: a
	// count leaking onto them would mean the join keyed on something else.
	for id, n := range got {
		if id != 5 && id != 10 && id != 20 && n != 0 {
			t.Errorf("VLAN %d, which no DHCP server serves, shows %d clients", id, n)
		}
	}
	if len(got) < 4 {
		t.Errorf("only %d VLANs in the payload; the capture's bridge VLAN table was not joined", len(got))
	}
}

// TestVlanClientsCountsBoundDevicesOnce: each rule, made observable by a row
// that would change the count if the rule were dropped.
func TestVlanClientsCountsBoundDevicesOnce(t *testing.T) {
	d := NewDHCPLeases(nil, Emit{}, 600000)
	d.server = map[string]serverMeta{
		"lan": {iface: "vlan5", vlanID: "5"},
		"iot": {iface: "vlan10", vlanID: "10"},
		"wan": {iface: "ether1"},
	}
	for _, r := range []routeros.Reply{
		{"address": "192.0.2.10", "mac-address": "02:00:00:00:00:01", "status": "bound", "server": "lan"},
		// The same device with a second lease on the same VLAN: once.
		{"address": "192.0.2.11", "mac-address": "02:00:00:00:00:01", "status": "bound", "server": "lan"},
		// Bound on another VLAN as well: a client of both.
		{"address": "192.0.2.50", "mac-address": "02:00:00:00:00:01", "status": "bound", "server": "iot"},
		// A reservation nobody holds, a client that has not accepted, a
		// disabled reservation: none of them is a device on the VLAN.
		{"address": "192.0.2.12", "mac-address": "02:00:00:00:00:02", "status": "waiting", "server": "lan"},
		{"address": "192.0.2.13", "mac-address": "02:00:00:00:00:03", "status": "offered", "server": "lan"},
		{"address": "192.0.2.14", "mac-address": "02:00:00:00:00:04", "status": "bound", "server": "lan", "disabled": "true"},
		// A second real device.
		{"address": "192.0.2.15", "mac-address": "02:00:00:00:00:05", "status": "bound", "server": "lan"},
		// A server on a plain interface has no VLAN to count against.
		{"address": "198.51.100.2", "mac-address": "02:00:00:00:00:06", "status": "bound", "server": "wan"},
	} {
		d.applyLease(r)
	}
	got := d.VlanClients()
	if got["5"] != 2 || got["10"] != 1 || len(got) != 2 {
		t.Errorf("VlanClients = %v, want map[10:1 5:2]", got)
	}
}
