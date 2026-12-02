package guard

// Would this DHCPv6 client change take away the prefix MikroDash's own IPv6
// address sits in? (#172)
//
// A router that takes its LAN's IPv6 from the uplink does it with a DHCPv6
// client requesting a prefix (IA_PD): the delegated prefix goes into the
// dynamic pool named by `pool-name`, the LAN's /ipv6/address is drawn from that
// pool, and hosts on the LAN, MikroDash among them, take addresses inside it.
// Removing or disabling the client gives the prefix back, the pool and the
// addresses drawn from it go with it, and the router no longer has a route to
// MikroDash's address. A change of `request` or of the pool (`pool-name`,
// `pool-prefix-length`) restarts the client and rebuilds the pool, and a
// prefix that comes back different, or carved differently, moves the LAN.
//
// The prefix is read from the client row's `prefix`, which carries the
// remaining lifetime after it ("2001:db8::/62, 2d23h"), and from the /ipv6/pool
// row named by `pool-name`: the pool is what the LAN is drawn from, and it is
// still there when the row's own `prefix` is not reported.
//
// The client may also hold an address of its own (IA_NA, a dynamic /128 on its
// interface). When that is the address MikroDash dials, the same changes take
// it away, as the IPv4 client's guard (dhcpclientguard.go) judges.
//
// FAIL OPEN: no address the router sees us from, and no dialled address it
// holds, is no warning. WARN, NEVER REFUSE.

import (
	"encoding/json"
	"net/netip"
	"sort"
	"strings"
)

// DHCPv6ClientChange is one side of a DHCPv6 client write.
type DHCPv6ClientChange struct {
	Present    bool
	Disabled   bool
	Interface  string
	Request    string // "address,prefix", in any order
	Pool       string // pool-name
	PoolLength string // pool-prefix-length
	// Prefix is the delegated prefix as the row reports it, its lifetime after
	// it; empty when the client holds none.
	Prefix string
	// Address is the IA_NA address the client holds, if any.
	Address string
}

// CheckDHCPv6ClientEdit judges one DHCPv6 client write. `self` is every address
// the router sees MikroDash at, `dialled` every address MikroDash reaches it at,
// and `pools` each /ipv6/pool's prefix by name.
func CheckDHCPv6ClientEdit(self, dialled []string, pools map[string]string, action string,
	before, after DHCPv6ClientChange) Verdict {

	if !before.Present || before.Disabled {
		return Verdict{Level: "none"}
	}
	keeps := after.Present && !after.Disabled &&
		strings.TrimSpace(after.Interface) == strings.TrimSpace(before.Interface) &&
		requestSet(after.Request) == requestSet(before.Request) &&
		strings.TrimSpace(after.Pool) == strings.TrimSpace(before.Pool) &&
		strings.TrimSpace(after.PoolLength) == strings.TrimSpace(before.PoolLength)
	if keeps {
		return Verdict{Level: "none"}
	}
	act := "update"
	if action == "delete" || action == "disable" {
		act = action
	}
	warn := func(via, addr, prefix string) Verdict {
		b, _ := json.Marshal([]string{"dhcpv6-client-cutoff", act, before.Interface, via, addr, prefix})
		return Verdict{Level: "warn", Code: "dhcpv6-client-cutoff",
			Detail: map[string]any{"interface": before.Interface, "action": act, "via": via,
				"address": addr, "prefix": prefix, "pool": strings.TrimSpace(before.Pool)},
			Fingerprint: string(b)}
	}

	type held struct{ via, prefix string }
	var prefixes []held
	if p := firstToken(before.Prefix); p != "" {
		prefixes = append(prefixes, held{"prefix", p})
	}
	if name := strings.TrimSpace(before.Pool); name != "" && pools[name] != "" {
		prefixes = append(prefixes, held{"pool", strings.TrimSpace(pools[name])})
	}
	for _, h := range prefixes {
		pfx, err := netip.ParsePrefix(h.prefix)
		if err != nil {
			continue
		}
		for _, s := range self {
			a, err := netip.ParseAddr(strings.TrimSpace(s))
			if err == nil && pfx.Masked().Contains(a.Unmap()) {
				return warn(h.via, a.Unmap().String(), pfx.String())
			}
		}
	}

	if own := firstToken(before.Address); own != "" {
		host := own
		if i := strings.IndexByte(own, '/'); i >= 0 {
			host = own[:i]
		}
		if h, err := netip.ParseAddr(host); err == nil {
			for _, d := range dialled {
				if a, err := netip.ParseAddr(strings.TrimSpace(d)); err == nil && a.Unmap() == h.Unmap() {
					return warn("address", h.String(), "")
				}
			}
		}
	}
	return Verdict{Level: "none"}
}

// firstToken is a RouterOS value up to its first comma or space: the prefix
// of "2001:db8::/62, 2d23h".
func firstToken(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, ", "); i >= 0 {
		s = s[:i]
	}
	return s
}

// requestSet is a `request` list in a fixed order, so "prefix,address" and
// "address,prefix" are the same request.
func requestSet(s string) string {
	var parts []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			parts = append(parts, p)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}
