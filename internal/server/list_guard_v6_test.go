package server

import (
	"slices"
	"testing"

	"mikrodash/internal/guard"
	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
)

// THE IPv6 ADDRESS LIST IS GUARDED LIKE THE IPv4 ONE (#172), against the IPv6
// filter: putting MikroDash's own IPv6 address on a list an IPv6 input drop
// matches locks it out exactly as it does in IPv4.
func TestAnIPv6ListEntryOnOurOwnAddressWarns(t *testing.T) {
	if _, menus := listClause(resource.AddressList6); !slices.Equal(menus, []string{"/ipv6/firewall/filter/print"}) {
		t.Fatalf("the IPv6 address list is checked against %v, want the IPv6 filter alone", menus)
	}
	if _, menus := listClause(resource.AddressList); !slices.Equal(menus, []string{"/ip/firewall/filter/print"}) {
		t.Fatalf("the IPv4 address list moved off the IPv4 filter: %v", menus)
	}

	path := guard.ManagementPath{Resolved: true, Addresses: []string{"2001:db8:1::5"},
		Address: "2001:db8:1::5", Interfaces: []string{"bridge"}}
	rules := []routeros.Reply{{".id": "*1", "chain": "input", "action": "drop", "src-address-list": "blocked6"}}

	v := listDecision(resource.AddressList6, "create", map[string]string{"list": "blocked6", "address": "2001:db8:1::/64"}, nil, path, 8729, rules)
	if !v.Warned() {
		t.Errorf("adding our own IPv6 prefix to a list an input drop matches did not warn: %+v", v)
	}
	// CONTROL: somebody else's prefix.
	if v := listDecision(resource.AddressList6, "create", map[string]string{"list": "blocked6", "address": "2001:db8:9::/64"}, nil, path, 8729, rules); v.Warned() {
		t.Errorf("another prefix warned: %+v", v)
	}

	// An IPv4 address is refused in an IPv6 menu, with a sentence.
	if _, errs := resource.AddressList6.Validate(map[string]string{"list": "x", "address": "198.51.100.5"}, false); len(errs) == 0 {
		t.Error("an IPv4 address was accepted for /ipv6/firewall/address-list")
	}
	if _, errs := resource.AddressList6.Validate(map[string]string{"list": "x", "address": "host.example.net"}, false); len(errs) != 0 {
		t.Errorf("a DNS name was refused, and the list takes one: %v", errs)
	}
}
