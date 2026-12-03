package resource

import (
	"net/netip"
	"strings"
)

// ── THE REST OF /ipv6 (#172) ────────────────────────────────────────────────
//
// IPv6 pools, neighbors, Neighbor Discovery, the DHCPv6 server and client, and
// the IPv6 address list, each shown as an IPv6 tab on the page that holds its
// IPv4 counterpart (the operator's decision D1, 2026-12-02). Each was read-only
// at first; a menu became writable with the guard it needs, and the ones still
// built with readOnly are the router's own bookkeeping.
//
// Every property name is the router's own, recorded off CHR Test by
// cmd/menurecord and held to internal/resource/testdata/menu-properties.json by
// TestFormsMatchTheirMenus: what `add` accepts for a form, what `print`'s
// `proplist` completes for a view, whose every field is Display.

// readOnly is what makes a resource view-only: no add, no set, no remove.
func readOnly(r *Resource) *Resource {
	r.NoCreate, r.NoEdit = true, true
	r.RemovableWhen = func(map[string]string) bool { return false }
	return r
}

func shown(name, ros, label string, t Type) Field {
	return Field{Name: name, ROS: ros, Label: label, Type: t, Display: true}
}

// IPv6Pool is /ipv6/pool: the prefixes this router hands out, a delegated
// prefix's dynamic pool among them, with its lifetimes. Editable like /ip/pool,
// which carries no guard either: a pool going away stops new assignments, it
// does not take an existing address away. A dynamic pool is the DHCPv6
// client's, and read-only.
var IPv6Pool = &Resource{
	Key: "ipv6Pool", Page: "ip-pools", Label: "IPv6 Pool",
	Title: "IPv6 Pool", Menu: "/ipv6/pool", Identity: []string{"name"},
	ReadOnlyWhen:   func(r map[string]string) bool { return r["dynamic"] == "true" },
	ReadOnlyReason: "dynamic",
	Fields: []Field{
		{Name: "name", ROS: "name", Label: "Name", Type: TypeText, Required: true, Placeholder: "lan-pd"},
		{Name: "prefix", ROS: "prefix", Label: "Prefix", Type: TypeCidr, Required: true, Placeholder: "2001:db8:100::/48",
			Help: "The prefix the pool hands parts of out."},
		{Name: "prefixLength", ROS: "prefix-length", Label: "Prefix Length", Type: TypeInt, Required: true,
			Min: intp(1), Max: intp(128), Placeholder: "64", Help: "The size of each part handed out, usually 64."},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		shown("actualPrefix", "actual-prefix", "Actual Prefix", TypeText),
		shown("validLifetime", "valid-lifetime", "Valid Lifetime", TypeText),
		shown("preferredLifetime", "preferred-lifetime", "Preferred Lifetime", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("inactive", "inactive", "Inactive", TypeBool),
	},
	Check: addressFamily6("prefix"),
}

// IPv6PoolUsed is /ipv6/pool/used: which part of a pool each owner holds (an
// address drawn from it, a DHCPv6 binding). The router's own bookkeeping, so
// read-only. Its rows carry an id (RouterOS 7.25.2, CHR Test).
var IPv6PoolUsed = readOnly(&Resource{
	Key: "ipv6PoolUsed", Page: "ip-pools", Label: "IPv6 Pool Use",
	Title: "IPv6 Pool Use", Menu: "/ipv6/pool/used", Identity: []string{"pool", "prefix"},
	Fields: []Field{
		shown("pool", "pool", "Pool", TypeText),
		shown("prefix", "prefix", "Prefix", TypeText),
		shown("owner", "owner", "Owner", TypeText),
		shown("info", "info", "Info", TypeText),
	},
})

// IPv6Neighbor is /ipv6/neighbor: the IPv6 counterpart of the ARP table.
// `router` is a neighbor that has announced itself as one.
var IPv6Neighbor = readOnly(&Resource{
	Key: "ipv6Neighbor", Page: "arp", Label: "IPv6 Neighbor",
	Title: "IPv6 Neighbor", Menu: "/ipv6/neighbor", Identity: []string{"address", "interface"},
	Fields: []Field{
		shown("address", "address", "Address", TypeText),
		shown("macAddress", "mac-address", "MAC Address", TypeText),
		shown("interface", "interface", "Interface", TypeText),
		shown("status", "status", "Status", TypeText),
		shown("router", "router", "Router", TypeBool),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// IPv6ND is /ipv6/nd: Router Advertisement per interface, which is how hosts
// on a LAN learn their prefix and their default router. `interface=all` is the
// default entry, covering every interface without one of its own. Guarded by
// slaacPath: removing, disabling or moving the advertisement that covers the
// interface MikroDash arrives on over IPv6 ends its SLAAC address when that
// address's lifetime runs out (internal/guard/ndguard.go). `default` marks the
// router's own `all` entry.
var IPv6ND = &Resource{
	Key: "ipv6Nd", Page: "ip-addresses", Label: "Router Advertisement",
	Title: "Router Advertisement", Menu: "/ipv6/nd", Identity: []string{"interface"},
	Guard: []string{"slaacPath"},
	Fields: []Field{
		{Name: "interface", ROS: "interface", Label: "Interface", Type: TypeText, Required: true, Placeholder: "bridge",
			OptionsFrom: &OptionsFrom{Menu: "/interface", Value: "name", Suggest: true},
			Help:        "An interface, or all for every interface without an entry of its own."},
		{Name: "raInterval", ROS: "ra-interval", Label: "RA Interval", Type: TypeText, Placeholder: "3m20s-10m",
			Help: "The range unsolicited advertisements are sent within."},
		{Name: "raLifetime", ROS: "ra-lifetime", Label: "RA Lifetime", Type: TypeText, Placeholder: "30m",
			Help: "How long hosts keep this router as a default router; none means it is not one."},
		{Name: "raPreference", ROS: "ra-preference", Label: "RA Preference", Type: TypeSelect,
			Options: []string{"low", "medium", "high"}},
		{Name: "managedAddressConfiguration", ROS: "managed-address-configuration", Label: "Managed Address",
			Type: TypeBool, Clearable: true, Help: "Tells hosts to take addresses from DHCPv6."},
		{Name: "otherConfiguration", ROS: "other-configuration", Label: "Other Configuration", Type: TypeBool,
			Clearable: true, Help: "Tells hosts to take other settings, such as DNS, from DHCPv6."},
		{Name: "advertiseDns", ROS: "advertise-dns", Label: "Advertise DNS", Type: TypeSelect,
			Options: []string{"no", "yes", "self"}},
		{Name: "dns", ROS: "dns", Label: "DNS Servers", Type: TypeText, Clearable: true, Placeholder: "2001:db8::53",
			Help: "Advertised when Advertise DNS is yes; empty advertises the router's own DNS servers."},
		// YES FOR A NEW ROW, as the router's own `all` row has it (the CHR Test
		// fixture): an Add form that opened with the box unticked stored `no`
		// (RouterOS 7.25.2, 2026-12-03). An omitted value reads as yes too.
		{Name: "advertiseMacAddress", ROS: "advertise-mac-address", Label: "Advertise MAC", Type: TypeBool,
			Clearable: true, Default: "yes"},
		{Name: "hopLimit", ROS: "hop-limit", Label: "Hop Limit", Type: TypeText, Placeholder: "unspecified"},
		{Name: "mtu", ROS: "mtu", Label: "MTU", Type: TypeText, Placeholder: "unspecified"},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		// SHOWN, NOT WRITTEN. `add` and `set` accept `comment` here, and
		// RouterOS 7.25.2 (CHR Test, 2026-12-02) answers both without an error
		// and stores nothing: a form field would be a box that never keeps
		// what is typed into it.
		shown("comment", "comment", "Comment", TypeText),
		shown("default", "default", "Default", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
	},
}

// IPv6NDPrefix is /ipv6/nd/prefix: the prefixes those advertisements carry. A
// dynamic row is the one an /ipv6/address with `advertise` makes, and changes
// with that address, so it is read-only here. Guarded by slaacPath: removing,
// disabling, or turning `autonomous` off on the prefix MikroDash's IPv6 address
// sits in, on the interface it arrives on, ends that address when its valid
// lifetime runs out. `prefix` takes `none` (options only, RouterOS 7.21), so it
// is text, held to IPv6 by addressFamily6.
var IPv6NDPrefix = &Resource{
	Key: "ipv6NdPrefix", Page: "ip-addresses", Label: "Advertised Prefix",
	Title: "Advertised Prefix", Menu: "/ipv6/nd/prefix", Identity: []string{"prefix", "interface"},
	Guard:          []string{"slaacPath"},
	ReadOnlyWhen:   func(r map[string]string) bool { return r["dynamic"] == "true" },
	ReadOnlyReason: "dynamic",
	Fields: []Field{
		{Name: "prefix", ROS: "prefix", Label: "Prefix", Type: TypeText, Required: true, Placeholder: "2001:db8:1::/64",
			Help: "The prefix to advertise, or none to advertise options only."},
		{Name: "interface", ROS: "interface", Label: "Interface", Type: TypeText, Required: true,
			OptionsFrom: &OptionsFrom{Menu: "/interface", Value: "name"}},
		{Name: "onLink", ROS: "on-link", Label: "On Link", Type: TypeBool, Clearable: true,
			Help: "Tells hosts the prefix is reachable on this link without the router."},
		{Name: "autonomous", ROS: "autonomous", Label: "Autonomous", Type: TypeBool, Clearable: true,
			Help: "Lets hosts form their own address from the prefix (SLAAC)."},
		{Name: "validLifetime", ROS: "valid-lifetime", Label: "Valid Lifetime", Type: TypeText, Placeholder: "4w2d"},
		{Name: "preferredLifetime", ROS: "preferred-lifetime", Label: "Preferred Lifetime", Type: TypeText,
			Placeholder: "1w"},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
	},
	Check: addressFamily6("prefix"),
}

// DHCPv6Server is /ipv6/dhcp-server: the DHCPv6 servers this router runs, which
// hand out prefixes (prefix delegation) and addresses. Editable like the IPv4
// server, which has no lockout guard either: a server going away stops handing
// out, it does not cut a path. `binding-script` is left out on purpose: a script
// is code, and code goes behind codeGate, which this form does not carry.
var DHCPv6Server = &Resource{
	Key: "dhcpv6Server", Page: "dhcp-servers", Label: "DHCPv6 Server",
	Title: "DHCPv6 Server", Menu: "/ipv6/dhcp-server", Identity: []string{"name"},
	ReadOnlyWhen:   func(r map[string]string) bool { return r["dynamic"] == "true" },
	ReadOnlyReason: "dynamic",
	Fields: []Field{
		{Name: "name", ROS: "name", Label: "Name", Type: TypeText, Required: true, Placeholder: "dhcp6-lan"},
		{Name: "interface", ROS: "interface", Label: "Interface", Type: TypeText, Required: true,
			OptionsFrom: &OptionsFrom{Menu: "/interface", Value: "name"}},
		{Name: "prefixPool", ROS: "prefix-pool", Label: "Prefix Pool", Type: TypeText,
			OptionsFrom: &OptionsFrom{Menu: "/ipv6/pool", Value: "name"},
			Help:        "The pool prefixes are delegated from."},
		{Name: "addressPool", ROS: "address-pool", Label: "Address Pool", Type: TypeText,
			OptionsFrom: &OptionsFrom{Menu: "/ipv6/pool", Value: "name"},
			Help:        "The pool single addresses are handed out from, if any."},
		{Name: "leaseTime", ROS: "lease-time", Label: "Lease Time", Type: TypeText, Placeholder: "30m"},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
	},
}

// DHCPv6Binding is /ipv6/dhcp-server/binding: what each client was given. A
// DHCPv6 client is identified by its DUID and IAID, not by a MAC address, which
// is why the leases of IPv4 have no column for those. A dynamic binding is the
// server's and read-only; Make Static keeps it, as an IPv4 lease's does. No
// guard, as the IPv4 lease has none: a binding is what one client is given.
var DHCPv6Binding = &Resource{
	Key: "dhcpv6Binding", Page: "dhcp-servers", Label: "DHCPv6 Binding",
	Title: "DHCPv6 Binding", Menu: "/ipv6/dhcp-server/binding", Identity: []string{"address"},
	ReadOnlyWhen:   func(r map[string]string) bool { return r["dynamic"] == "true" },
	ReadOnlyReason: "read-only-row",
	Actions: []Action{
		{Key: "makeStatic", Verb: "make-static", Label: "Make Static",
			When: func(r map[string]string) bool { return r["dynamic"] == "true" }},
	},
	Fields: []Field{
		{Name: "address", ROS: "address", Label: "Address", Type: TypeCidr, Required: true,
			Placeholder: "2001:db8:100:1::/64", Help: "The prefix (or address) this client is given."},
		{Name: "duid", ROS: "duid", Label: "DUID", Type: TypeText, Required: true, Placeholder: "0x00030001...",
			Help: "The client's DHCP unique identifier, as RouterOS shows it."},
		{Name: "iaid", ROS: "iaid", Label: "IAID", Type: TypeInt, Min: intp(0)},
		{Name: "server", ROS: "server", Label: "Server", Type: TypeText,
			OptionsFrom: &OptionsFrom{Menu: "/ipv6/dhcp-server", Value: "name"}},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		shown("iaType", "ia-type", "Type", TypeText),
		shown("status", "status", "Status", TypeText),
		shown("expiresAfter", "expires-after", "Expires After", TypeText),
		shown("lastSeen", "last-seen", "Last Seen", TypeText),
		shown("clientAddress", "client-address", "Client Address", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
	},
	Check: addressFamily6("address"),
}

// DHCPv6Client is /ipv6/dhcp-client: how this router asks its uplink for IPv6,
// and the prefix it was delegated. `prefix` carries the prefix with its
// remaining lifetime, as the manual's DHCPv6 Client page shows. Guarded by
// dhcpv6ClientPath (removing, disabling, or changing the request or the pool of
// the client whose delegated prefix holds MikroDash's own address, or whose
// address MikroDash dials: internal/guard/dhcpv6clientguard.go) and by
// tunnelDefault, which judges add-default-route as the ::/0 route it installs,
// as for the IPv4 client. `script` is left out on purpose: it is RouterOS code,
// and code goes behind codeGate, which this form does not carry. A dynamic
// client is read-only.
var DHCPv6Client = &Resource{
	Key: "dhcpv6Client", Page: "dhcp-clients", Label: "DHCPv6 Client",
	Title: "DHCPv6 Client", Menu: "/ipv6/dhcp-client", Identity: []string{"interface"},
	Guard:          []string{"dhcpv6ClientPath", "tunnelDefault"},
	ReadOnlyWhen:   func(r map[string]string) bool { return r["dynamic"] == "true" },
	ReadOnlyReason: "dynamic",
	Fields: []Field{
		{Name: "interface", ROS: "interface", Label: "Interface", Type: TypeText, Required: true,
			OptionsFrom: &OptionsFrom{Menu: "/interface", Value: "name"}},
		{Name: "request", ROS: "request", Label: "Request", Type: TypeMulti, Required: true,
			Options: []string{"address", "prefix", "info"},
			Help:    "address: an address for this interface; prefix: a delegated prefix, into the pool below; info: other settings only."},
		{Name: "poolName", ROS: "pool-name", Label: "Pool", Type: TypeText, Placeholder: "isp6",
			Help: "The dynamic pool the delegated prefix is put into."},
		{Name: "poolPrefixLength", ROS: "pool-prefix-length", Label: "Pool Prefix Length", Type: TypeInt,
			Min: intp(1), Max: intp(128), Placeholder: "64", Help: "The size of each part the pool hands out."},
		{Name: "addDefaultRoute", ROS: "add-default-route", Label: "Add Default Route", Type: TypeBool, Clearable: true,
			Help: "Adds ::/0 through the DHCPv6 server."},
		{Name: "usePeerDns", ROS: "use-peer-dns", Label: "Use Peer DNS", Type: TypeBool, Clearable: true},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		shown("status", "status", "Status", TypeText),
		shown("prefix", "prefix", "Prefix", TypeText),
		shown("address", "address", "Address", TypeText),
		shown("dhcpServerV6", "dhcp-server-v6", "Server", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
	},
}

// AddressList6 is /ipv6/firewall/address-list: the entries the IPv6 firewall
// matches against. Guarded like the IPv4 list by listLockout, read against the
// IPv6 filter (listClause): putting MikroDash's own IPv6 address on a list an
// input drop matches locks it out exactly as it does in IPv4.
var AddressList6 = &Resource{
	Key: "addressList6", Page: "address-lists", Label: "IPv6 Address List Entry",
	Title: "IPv6 Address List Entry", Menu: "/ipv6/firewall/address-list", Identity: []string{"list", "address"},
	Guard: []string{"listLockout"},
	Fields: []Field{
		{Name: "list", ROS: "list", Label: "List", Type: TypeText, Required: true, Placeholder: "blocklist"},
		{Name: "address", ROS: "address", Label: "Address", Type: TypeText, Required: true,
			Placeholder: "2001:db8::10",
			Help:        "An IPv6 address, a prefix (2001:db8::/48) or a DNS name."},
		{Name: "timeout", ROS: "timeout", Label: "Timeout", Type: TypeText, Placeholder: "1d",
			Help: "Leave empty for a permanent entry. An entry with a timeout is dynamic: it is removed when the timeout runs out and is not saved in the configuration."},
		{Name: "comment", ROS: "comment", Label: "Comment", Type: TypeText, Clearable: true},
		{Name: "disabled", ROS: "disabled", Label: "Disabled", Type: TypeBool, Clearable: true},
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
	},
	Check: addressFamily6("address"),
}

// addressFamily6 refuses an IPv4 address or prefix in a field that takes IPv6
// only (an /ipv6 menu's, or a PPP secret's remote-ipv6-prefix), so a write is
// refused here with a sentence rather than at the router. A DNS name
// is let through: the address list takes one.
func addressFamily6(field string) func(map[string]string) []Error {
	return func(v map[string]string) []Error {
		s := strings.TrimSpace(v[field])
		if s == "" {
			return nil
		}
		host := s
		if i := strings.IndexByte(s, '/'); i >= 0 {
			host = s[:i]
		}
		if a, err := netip.ParseAddr(host); err == nil && a.Is4() {
			return []Error{{Field: field, Message: "is an IPv4 address; this field takes IPv6"}}
		}
		return nil
	}
}
