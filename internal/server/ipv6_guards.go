package server

import (
	"strings"

	"mikrodash/internal/guard"
	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
)

// ── THE IPv6 LOCKOUT GUARDS' READS (#172) ───────────────────────────────────
//
// Each verdict here reads what its guard needs FRESH, in the same tick as the
// write, and hands it to a pure decision below, which is what the tests drive.
// Every read fails soft: a menu this account cannot read costs the warning,
// never the write.

// slaacVerdict asks the SLAAC guard about an /ipv6/nd or /ipv6/nd/prefix write.
// The management path reads /ipv6/address as well as /ip/address, so a session
// over IPv6 resolves to the interface it arrives on. For an advertisement, the
// other /ipv6/nd rows say whether `all` reaches that interface at all.
func (cn *conn) slaacVerdict(res *resource.Resource, action string,
	values, before map[string]string) guard.Verdict {

	path := cn.managementPath()
	var nd []routeros.Reply
	if res.Menu == "/ipv6/nd" {
		if rows, err := cn.rsession.Exec(routeros.Cmd{Path: "/ipv6/nd/print",
			Args: []string{"=.proplist=.id,interface,disabled"}}); err == nil {
			nd = rows
		}
	}
	return slaacDecision(res, path, nd, action, values, before)
}

// slaacDecision is slaacVerdict without the reads. `before` is the row as the
// router returned it; `values` the write's, in the registry's field names. An
// update is laid over the stored row, as for addresses: a field the write did
// not send has not changed. A disable or an enable is the stored row with only
// that flag moved.
func slaacDecision(res *resource.Resource, path guard.ManagementPath, nd []routeros.Reply, action string,
	values, before map[string]string) guard.Verdict {

	var was map[string]string
	if before != nil {
		was = histValues(res.RowValues(before))
	}
	now := afterValues(action, was, values)
	if action == "update" && was != nil && now != nil && !isTruthy(was["disabled"]) && isTruthy(now["disabled"]) {
		action = "disable" // a form save that ticks Disabled says so in the warning
	}
	if res.Menu == "/ipv6/nd" {
		advert := func(v map[string]string) guard.NDAdvert {
			if v == nil {
				return guard.NDAdvert{}
			}
			return guard.NDAdvert{Present: true, Disabled: isTruthy(v["disabled"]), Interface: v["interface"]}
		}
		var own []string
		for _, r := range nd {
			if before != nil && r[".id"] == before[".id"] {
				continue // the row being written speaks for itself
			}
			if i := strings.TrimSpace(r["interface"]); i != "" && i != "all" && !isTruthy(r["disabled"]) {
				own = append(own, i)
			}
		}
		return guard.CheckNDEdit(path, own, action, advert(was), advert(now))
	}
	prefix := func(v map[string]string) guard.NDPrefixAdvert {
		if v == nil {
			return guard.NDPrefixAdvert{}
		}
		// `autonomous` defaults to yes, and a row that does not report it is
		// taken at the default: the reading that warns.
		auto := v["autonomous"] == "" || isTruthy(v["autonomous"])
		return guard.NDPrefixAdvert{Present: true, Disabled: isTruthy(v["disabled"]), Autonomous: auto,
			Interface: v["interface"], Prefix: v["prefix"], ValidLifetime: v["validLifetime"]}
	}
	return guard.CheckNDPrefixEdit(path, action, prefix(was), prefix(now))
}

// afterValues is a row as a write leaves it, in the registry's field names, or
// nil when it leaves none: a delete removes it, a disable or an enable moves
// only that flag, and anything else is the write laid over the stored row.
func afterValues(action string, was, values map[string]string) map[string]string {
	if action == "delete" {
		return nil
	}
	out := map[string]string{}
	for k, v := range was {
		out[k] = v
	}
	switch action {
	case "disable":
		out["disabled"] = "true"
		return out
	case "enable":
		out["disabled"] = "false"
		return out
	}
	for k, v := range values {
		out[k] = v
	}
	return out
}

// dhcpv6ClientVerdict asks the DHCPv6 client guard about one /ipv6/dhcp-client
// write. Where the router sees us from is /user/active; the pools are read for
// the prefix the client's own pool holds; the dialled host is this session's,
// for a client holding the address MikroDash dials.
func (cn *conn) dhcpv6ClientVerdict(res *resource.Resource, action string,
	values, before map[string]string) guard.Verdict {

	var active, pools []routeros.Reply
	if rows, err := cn.rsession.Exec(routeros.Cmd{Path: "/user/active/print"}); err == nil {
		active = rows
	}
	if rows, err := cn.rsession.Exec(routeros.Cmd{Path: "/ipv6/pool/print",
		Args: []string{"=.proplist=name,prefix"}}); err == nil {
		pools = rows
	}
	self, _ := guard.SelfAddresses(active, []string{cn.rsession.Username()})
	return dhcpv6ClientDecision(res, self, dialledAddresses(cn.rsession.Host()), pools, action, values, before)
}

// dhcpv6ClientDecision is dhcpv6ClientVerdict without the reads.
func dhcpv6ClientDecision(res *resource.Resource, self, dialled []string, poolRows []routeros.Reply,
	action string, values, before map[string]string) guard.Verdict {

	var was map[string]string
	if before != nil {
		was = histValues(res.RowValues(before))
	}
	now := afterValues(action, was, values)
	if action == "update" && was != nil && now != nil && !isTruthy(was["disabled"]) && isTruthy(now["disabled"]) {
		action = "disable"
	}
	client := func(v map[string]string) guard.DHCPv6ClientChange {
		if v == nil {
			return guard.DHCPv6ClientChange{}
		}
		return guard.DHCPv6ClientChange{Present: true, Disabled: isTruthy(v["disabled"]),
			Interface: v["interface"], Request: v["request"], Pool: v["poolName"],
			PoolLength: v["poolPrefixLength"], Prefix: v["prefix"], Address: v["address"]}
	}
	pools := map[string]string{}
	for _, r := range poolRows {
		if r["name"] != "" {
			pools[r["name"]] = r["prefix"]
		}
	}
	return guard.CheckDHCPv6ClientEdit(self, dialled, pools, action, client(was), client(now))
}
