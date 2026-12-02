package collect

import (
	"slices"
	"testing"
	"time"

	"mikrodash/internal/routeros"
)

// v6Router answers the reads ConnsV6 makes, and counts them.
type v6Router struct {
	disabled string
	conns    []routeros.Reply
	asked    map[string]int
}

func (r *v6Router) Connected() bool { return true }
func (r *v6Router) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	r.asked[cmd.Path]++
	switch cmd.Path {
	case "/ipv6/settings/print":
		return []routeros.Reply{{"disable-ipv6": r.disabled}}, nil
	case "/ipv6/firewall/connection/print":
		return r.conns, nil
	case "/ipv6/address/print":
		return []routeros.Reply{
			{"address": "fe80::1/64", "interface": "bridge", "link-local": "true"},
			{"address": "2001:db8:1::1/64", "interface": "bridge"},
			{"address": "fd00:1::1/64", "interface": "guest"},
			{"address": "2001:db8:ffff::2/64", "interface": "ether1"}, // the uplink
			{"address": "2001:db8:2::1/64", "interface": "lab", "disabled": "true"},
		}, nil
	case "/ipv6/dhcp-client/print":
		return []routeros.Reply{{"interface": "ether1"}}, nil
	}
	return nil, nil
}

// TestTheIPv6ConnectionHalfIsReadOnlyWhenWanted (#172, the operator's decision
// D4). The IPv6 table is read only while a page that wants it is open, never on
// a router with IPv6 off; its rows follow the IPv4 ones with ids of their own,
// and the rows handed to it are not edited.
func TestTheIPv6ConnectionHalfIsReadOnlyWhenWanted(t *testing.T) {
	v4 := []routeros.Reply{{".id": "*5", "src-address": "198.51.100.10", "dst-address": "203.0.113.9"}}
	six := []routeros.Reply{{".id": "*5", "src-address": "2001:db8:1::10", "dst-address": "2001:db8:9::1"}}

	open := false
	r := &v6Router{disabled: "false", conns: six, asked: map[string]int{}}
	v := NewConnsV6(r, func() bool { return open })

	if got := v.With(v4, time.Second); len(got) != 1 || r.asked["/ipv6/firewall/connection/print"] != 0 {
		t.Errorf("read the IPv6 table with no page open: %d rows, %d reads", len(got), r.asked["/ipv6/firewall/connection/print"])
	}
	if p := v.LanPrefixes(); len(p) != 0 {
		t.Errorf("IPv6 LAN prefixes with no page open: %v", p)
	}

	open = true
	got := v.With(v4, time.Second)
	if len(got) != 2 || got[0][".id"] != "*5" || got[1][".id"] != "v6:*5" {
		t.Fatalf("IPv6 rows not added after the IPv4 ones with their own ids: %+v", got)
	}
	if six[0][".id"] != "*5" {
		t.Error("the IPv6 rows handed in were edited; a cached reading is shared with other readers")
	}

	// IPv6 OFF: not read at all.
	off := &v6Router{disabled: "true", conns: six, asked: map[string]int{}}
	vOff := NewConnsV6(off, func() bool { return true })
	if got := vOff.With(v4, time.Second); len(got) != 1 || off.asked["/ipv6/firewall/connection/print"] != 0 {
		t.Errorf("read the IPv6 table on a router with IPv6 off: %d rows", len(got))
	}
}

// TestTheIPv6LanIsTheNonUplinkPrefixes (#172, decision D5): the global and unique
// local prefixes on the router's interfaces count as LAN, except an uplink (an
// interface a DHCP client runs on); link-local and disabled addresses never do.
func TestTheIPv6LanIsTheNonUplinkPrefixes(t *testing.T) {
	r := &v6Router{disabled: "false", asked: map[string]int{}}
	got := NewConnsV6(r, func() bool { return true }).LanPrefixes()
	want := []string{"2001:db8:1::/64", "fd00:1::/64"}
	if !slices.Equal(got, want) {
		t.Errorf("LAN prefixes %v, want %v", got, want)
	}
}

// TestAnIPv6LanPrefixDoesNotSwitchOffTheIPv4Fallback. Bandwidth counts IPv4
// sources in RFC 1918 until the DHCP networks are known. An IPv6 prefix in the
// LAN list says nothing about that, and letting it switch the fallback off left
// every IPv4 device uncounted.
func TestAnIPv6LanPrefixDoesNotSwitchOffTheIPv4Fallback(t *testing.T) {
	rows := []routeros.Reply{
		{".id": "*1", "src-address": "192.168.88.20", "dst-address": "203.0.113.9",
			"protocol": "tcp", "dst-port": "443", "orig-bytes": "1000", "repl-bytes": "1000"},
		{".id": "v6:*1", "src-address": "2001:db8:1::10", "dst-address": "2001:db8:9::1",
			"protocol": "tcp", "dst-port": "443", "orig-bytes": "1000", "repl-bytes": "1000"},
	}
	lan := []string{"2001:db8:1::/64"}
	prev := map[string]bwPrev{}
	_ = BuildBandwidth(prev, BandwidthInput{Rows: rows, Now: 1000, LanCidrs: lan})
	for i := range rows {
		rows[i]["orig-bytes"], rows[i]["repl-bytes"] = "201000", "201000"
	}
	p := BuildBandwidth(prev, BandwidthInput{Rows: rows, Now: 2000, LanCidrs: lan})
	srcs := map[string]bool{}
	for _, d := range p.Devices {
		srcs[d.SrcIP] = true
	}
	if !srcs["192.168.88.20"] {
		t.Errorf("an IPv4 device under the RFC 1918 fallback went uncounted when the list held an IPv6 prefix: %v", srcs)
	}
	if !srcs["2001:db8:1::10"] {
		t.Errorf("the IPv6 LAN device was not counted: %v", srcs)
	}
}
