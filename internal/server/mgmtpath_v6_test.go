package server

import (
	"errors"
	"slices"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/routeros"
	"mikrodash/internal/session"
)

// THE MANAGEMENT PATH RESOLVES OVER IPv6 (#172).
//
// fwGuard and selfPath ask which interface carries MikroDash's own session. It
// was resolved from /ip/address alone, so a session arriving over IPv6 matched
// no prefix, the path stayed unresolved, and both guards let a write that cuts
// it through unchecked. Both address menus are read now.
func TestTheManagementPathResolvesOverIPv6(t *testing.T) {
	routerAt := func(sessionAddr string, v6 func() ([]routeros.Reply, error)) *session.Session {
		sn := session.NewForTestWithExec(hub.New(), "r1", func(cmd routeros.Cmd) ([]routeros.Reply, error) {
			switch cmd.Path {
			case "/user/active/print":
				return []routeros.Reply{{"name": "mikrodash", "address": sessionAddr}}, nil
			case "/ip/address/print":
				return []routeros.Reply{{"address": "192.0.2.1/24", "interface": "ether1", "actual-interface": "ether1"}}, nil
			case "/ipv6/address/print":
				return v6()
			}
			return nil, nil
		})
		sn.SetUsernameForTest("mikrodash")
		return sn
	}
	v6rows := func() ([]routeros.Reply, error) {
		return []routeros.Reply{
			{"address": "fe80::1/64", "interface": "ether1", "actual-interface": "ether1", "link-local": "true"},
			{"address": "2001:db8:1::1/64", "interface": "bridge", "actual-interface": "ether2"},
		}, nil
	}

	p := managementPathOf(routerAt("2001:db8:1::10", v6rows))
	if !p.Resolved || !slices.Contains(p.Interfaces, "bridge") || !slices.Contains(p.Interfaces, "ether2") {
		t.Errorf("a session over IPv6 did not resolve its interface: %+v", p)
	}
	if slices.Contains(p.Interfaces, "ether1") {
		t.Errorf("an IPv6 session was placed on the IPv4 interface too: %+v", p)
	}

	// CONTROL: an IPv4 session resolves exactly as before.
	p = managementPathOf(routerAt("192.0.2.10", v6rows))
	if !p.Resolved || !slices.Equal(p.Interfaces, []string{"ether1"}) {
		t.Errorf("an IPv4 session no longer resolves to its interface: %+v", p)
	}

	// A router with IPv6 off: the read fails, and the IPv4 answer stands.
	p = managementPathOf(routerAt("192.0.2.10", func() ([]routeros.Reply, error) {
		return nil, errors.New("no such command prefix")
	}))
	if !p.Resolved || !slices.Equal(p.Interfaces, []string{"ether1"}) {
		t.Errorf("a failed /ipv6/address read lost the IPv4 path: %+v", p)
	}
}
