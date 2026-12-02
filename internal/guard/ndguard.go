package guard

// Would this Router Advertisement change take away the IPv6 address MikroDash
// reaches the router from? (#172)
//
// A host on a LAN that took its IPv6 address by SLAAC built it from a prefix the
// router advertises there: /ipv6/nd says whether the router advertises on an
// interface at all, /ipv6/nd/prefix which prefixes it advertises. Remove or
// disable the advertisement that covers the interface MikroDash arrives on, or
// the prefix MikroDash's address sits in, and the host stops hearing it.
//
// ── THE CUT IS DELAYED, NOT IMMEDIATE ──────────────────────────────────────
//
// A SLAAC address is not withdrawn when the advertisements stop. The host keeps
// it until its valid lifetime runs out (RFC 4862; the router's default prefix
// advertises 4w2d), and every advertisement it hears renews that. So the session
// carries on after the write, and fails later, when nobody is looking at this
// dialog any more. The warning says so, rather than claiming an immediate
// cut-off that the operator would then watch not happen.
//
// ── WHAT IT CANNOT KNOW ────────────────────────────────────────────────────
//
// Whether MikroDash's address actually came from SLAAC: a host may hold a
// static address, or one from DHCPv6, in the same prefix. Nothing on the router
// says which, so the guard warns whenever the address COULD be a SLAAC one, and
// the sentence says "if". Over-warning is the safe direction.
//
// ── `interface=all` ────────────────────────────────────────────────────────
//
// An /ipv6/nd row whose interface is `all` advertises on every interface that
// has no entry of its own ("lower priority than entry configured for a
// particular interface", the manual's IPv6 Neighbor Discovery page). It covers
// the management interface, then, unless that interface has an enabled row of
// its own. ManagementPath carries both the configured interface and the actual
// one (a bridge and its port), and RouterOS advertises on the bridge, so an
// entry for EITHER name counts as the management interface's own. A disabled
// row of its own is not counted: whether `all` then applies is not documented,
// and assuming it does warns, which is the safe direction.
//
// ── ONLY AN IPv6 SESSION ───────────────────────────────────────────────────
//
// A session the router sees arriving from an IPv4 address does not depend on
// any advertisement, and neither does one from a link-local address (fe80::/10
// is formed without one). Such a session answers `none` with the code
// `slaac-not-ipv6`, so the reason is in the verdict rather than inferred from
// its silence. An unresolved path answers `none` with no code: the guard fails
// open, as every lockout guard here does.
//
// WARN, NEVER REFUSE.

import (
	"encoding/json"
	"net/netip"
	"strings"
)

// NDAdvert is one side of an /ipv6/nd write.
type NDAdvert struct {
	Present   bool
	Disabled  bool
	Interface string // a name, or "all"
}

// NDPrefixAdvert is one side of an /ipv6/nd/prefix write.
type NDPrefixAdvert struct {
	Present  bool
	Disabled bool
	// Autonomous is the A flag: hosts form SLAAC addresses from the prefix only
	// while it is set.
	Autonomous bool
	Interface  string
	Prefix     string // "2001:db8::/64", or "none" (options only, no prefix)
	// ValidLifetime is what the row advertises, for the sentence.
	ValidLifetime string
}

// slaacAddrs is the IPv6 addresses the router sees MikroDash at that SLAAC
// could have formed: global or unique-local, never link-local. The second
// result is a verdict when there is nothing to judge.
func slaacAddrs(path ManagementPath) ([]netip.Addr, *Verdict) {
	if len(path.Addresses) == 0 {
		return nil, &Verdict{Level: "none"} // unresolved: fail open
	}
	var out []netip.Addr
	for _, s := range path.Addresses {
		a, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil {
			continue
		}
		a = a.Unmap()
		if a.Is6() && !a.IsLinkLocalUnicast() {
			out = append(out, a)
		}
	}
	if len(out) == 0 {
		return nil, &Verdict{Level: "none", Code: "slaac-not-ipv6"}
	}
	if !path.Resolved {
		return nil, &Verdict{Level: "none"} // no interface known: fail open
	}
	return out, nil
}

// ndCovers names the management interface an advertisement on `iface` reaches,
// or "". `own` is every interface with an enabled /ipv6/nd row of its own.
func ndCovers(path ManagementPath, own []string, iface string) string {
	iface = strings.TrimSpace(iface)
	if iface == "" {
		return ""
	}
	if strings.EqualFold(iface, "all") {
		for _, m := range path.Interfaces {
			for _, o := range own {
				if strings.EqualFold(strings.TrimSpace(o), m) {
					return ""
				}
			}
		}
		if len(path.Interfaces) > 0 {
			return path.Interfaces[0]
		}
		return ""
	}
	for _, m := range path.Interfaces {
		if strings.EqualFold(m, iface) {
			return m
		}
	}
	return ""
}

// CheckNDEdit judges one /ipv6/nd write. `own` is the interfaces with an enabled
// row of their own, the row being written excluded; `action` names it for the
// sentence ("delete", "disable" or "update").
func CheckNDEdit(path ManagementPath, own []string, action string, before, after NDAdvert) Verdict {
	addrs, done := slaacAddrs(path)
	if done != nil {
		return *done
	}
	covered := func(a NDAdvert) string {
		if !a.Present || a.Disabled {
			return ""
		}
		return ndCovers(path, own, a.Interface)
	}
	hit := covered(before)
	if hit == "" || covered(after) != "" {
		return Verdict{Level: "none"}
	}
	return slaacVerdict("advertisement", action, hit, addrs[0].String(), before.Interface, "")
}

// CheckNDPrefixEdit judges one /ipv6/nd/prefix write. A prefix covers MikroDash
// when it is enabled, autonomous, advertised on the management interface (or on
// `all`), and holds one of the addresses the router sees MikroDash at.
func CheckNDPrefixEdit(path ManagementPath, action string, before, after NDPrefixAdvert) Verdict {
	addrs, done := slaacAddrs(path)
	if done != nil {
		return *done
	}
	covered := func(p NDPrefixAdvert) (string, netip.Addr) {
		if !p.Present || p.Disabled || !p.Autonomous {
			return "", netip.Addr{}
		}
		pfx, err := netip.ParsePrefix(strings.TrimSpace(p.Prefix))
		if err != nil {
			return "", netip.Addr{} // "none" advertises options only
		}
		iface := ndCovers(path, nil, p.Interface)
		if iface == "" {
			return "", netip.Addr{}
		}
		for _, a := range addrs {
			if pfx.Masked().Contains(a) {
				return iface, a
			}
		}
		return "", netip.Addr{}
	}
	hit, addr := covered(before)
	if hit == "" {
		return Verdict{Level: "none"}
	}
	if still, _ := covered(after); still != "" {
		return Verdict{Level: "none"}
	}
	return slaacVerdict("prefix", action, hit, addr.String(), strings.TrimSpace(before.Prefix),
		strings.TrimSpace(before.ValidLifetime))
}

// slaacVerdict is the warning both menus give. `what` is "advertisement" or
// "prefix"; `target` the row's interface or prefix.
func slaacVerdict(what, action, iface, addr, target, lifetime string) Verdict {
	act := "update"
	if action == "delete" || action == "disable" {
		act = action
	}
	b, _ := json.Marshal([]string{"slaac-cutoff", what, act, iface, addr, target})
	d := map[string]any{"what": what, "action": act, "interface": iface, "address": addr, "target": target}
	if lifetime != "" {
		d["validLifetime"] = lifetime
	}
	return Verdict{Level: "warn", Code: "slaac-cutoff", Detail: d, Fingerprint: string(b)}
}
