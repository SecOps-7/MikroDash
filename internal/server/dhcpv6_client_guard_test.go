package server

import (
	"slices"
	"testing"

	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
)

// THE DHCPv6 CLIENT IS WRITABLE, GUARDED (#172).
//
// It declares dhcpv6ClientPath and tunnelDefault, the server can evaluate both,
// and the write path hands the guard the row as the router prints it: `prefix`
// with its lifetime after it, `pool-name`, and the pool rows. The rules
// themselves are guard/dhcpv6clientguard_test.go's.
func TestTheDHCPv6ClientIsWritableBehindItsGuards(t *testing.T) {
	res := resource.DHCPv6Client
	if res.NoCreate || res.NoEdit {
		t.Fatal("the DHCPv6 client is still view-only")
	}
	for _, g := range []string{"dhcpv6ClientPath", "tunnelDefault"} {
		if !slices.Contains(res.Guard, g) || !portedGuards[g] {
			t.Errorf("the DHCPv6 client declares %v; %s must be declared and ported", res.Guard, g)
		}
	}
	for _, f := range res.Fields {
		if f.ROS == "script" {
			t.Error("the DHCPv6 client writes `script`, which is code and needs codeGate")
		}
	}

	row := routeros.Reply{".id": "*1", "interface": "ether1", "request": "address,prefix", "pool-name": "isp6",
		"prefix": "2001:db8:100::/62, 2d23h", "disabled": "false"}
	pools := []routeros.Reply{{"name": "isp6", "prefix": "2001:db8:100::/62"}}
	self := []string{"2001:db8:100:1::5"}
	for _, tc := range []struct {
		name   string
		action string
		values map[string]string
		self   []string
		want   string // the action word warned with, or ""
	}{
		{"remove", "delete", nil, self, "delete"},
		{"a form save ticking Disabled", "update", map[string]string{"disabled": "yes"}, self, "disable"},
		{"a request without the prefix", "update", map[string]string{"request": "address"}, self, "update"},
		{"another pool", "update", map[string]string{"poolName": "other"}, self, "update"},
		// Controls.
		{"a comment", "update", map[string]string{"comment": "uplink"}, self, ""},
		{"the same request reordered", "update", map[string]string{"request": "prefix,address"}, self, ""},
		{"our address elsewhere", "delete", nil, []string{"2001:db8:9::5"}, ""},
	} {
		v := dhcpv6ClientDecision(res, tc.self, nil, pools, tc.action, tc.values, row)
		if tc.want == "" {
			if v.Warned() {
				t.Errorf("%s: warned %+v", tc.name, v)
			}
			continue
		}
		if !v.Warned() || v.Code != "dhcpv6-client-cutoff" || v.Detail["action"] != tc.want ||
			v.Detail["prefix"] != "2001:db8:100::/62" {
			t.Errorf("%s: want a dhcpv6-client-cutoff warning for %q, got %+v", tc.name, tc.want, v)
		}
	}

	// ADD-DEFAULT-ROUTE IS ::/0 here, and stays 0.0.0.0/0 for the IPv4 client.
	on := map[string]string{"interface": "ether1", "addDefaultRoute": "true", "disabled": "false"}
	if r := tunnelDefaultRouteOf(res, on); !r.Present || r.Dst != "::/0" {
		t.Errorf("the DHCPv6 client's default route: %+v, want ::/0", r)
	}
	if r := tunnelDefaultRouteOf(resource.DHCPClient, on); r.Dst != "0.0.0.0/0" {
		t.Errorf("the IPv4 client's default route moved: %+v", r)
	}
}
