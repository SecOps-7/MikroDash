package resource

// ── THE REST OF /ipv6, READ-ONLY (#172) ─────────────────────────────────────
//
// IPv6 pools, neighbors, Neighbor Discovery, the DHCPv6 server and client, and
// the IPv6 address list, each shown as an IPv6 tab on the page that holds its
// IPv4 counterpart (the operator's decision D1, 2026-12-02). Read-only for now:
// no create, no edit, no remove, so nothing here can write to a router. Writes
// come later, each with the guard it needs.
//
// Every property name is the router's own: the completion of `print`'s
// `proplist` on CHR Test, RouterOS 7.25.2, held to
// internal/resource/testdata/menu-properties.json by TestFormsMatchTheirMenus.
// Every field is Display, because nothing is sent.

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
// prefix's dynamic pool among them, with its lifetimes.
var IPv6Pool = readOnly(&Resource{
	Key: "ipv6Pool", Page: "ip-pools", Label: "IPv6 Pool",
	Title: "IPv6 Pool", Menu: "/ipv6/pool", Identity: []string{"name"},
	Fields: []Field{
		shown("name", "name", "Name", TypeText),
		shown("prefix", "prefix", "Prefix", TypeText),
		shown("prefixLength", "prefix-length", "Prefix Length", TypeText),
		shown("actualPrefix", "actual-prefix", "Actual Prefix", TypeText),
		shown("validLifetime", "valid-lifetime", "Valid Lifetime", TypeText),
		shown("preferredLifetime", "preferred-lifetime", "Preferred Lifetime", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("inactive", "inactive", "Inactive", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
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
// on a LAN learn their prefix and their default router.
var IPv6ND = readOnly(&Resource{
	Key: "ipv6Nd", Page: "ip-addresses", Label: "Router Advertisement",
	Title: "Router Advertisement", Menu: "/ipv6/nd", Identity: []string{"interface"},
	Fields: []Field{
		shown("interface", "interface", "Interface", TypeText),
		shown("raInterval", "ra-interval", "RA Interval", TypeText),
		shown("raLifetime", "ra-lifetime", "RA Lifetime", TypeText),
		shown("managedAddressConfiguration", "managed-address-configuration", "Managed Address", TypeBool),
		shown("otherConfiguration", "other-configuration", "Other Configuration", TypeBool),
		shown("advertiseDns", "advertise-dns", "Advertise DNS", TypeBool),
		shown("advertiseMacAddress", "advertise-mac-address", "Advertise MAC", TypeBool),
		shown("hopLimit", "hop-limit", "Hop Limit", TypeText),
		shown("mtu", "mtu", "MTU", TypeText),
		shown("default", "default", "Default", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// IPv6NDPrefix is /ipv6/nd/prefix: the prefixes those advertisements carry.
var IPv6NDPrefix = readOnly(&Resource{
	Key: "ipv6NdPrefix", Page: "ip-addresses", Label: "Advertised Prefix",
	Title: "Advertised Prefix", Menu: "/ipv6/nd/prefix", Identity: []string{"prefix", "interface"},
	Fields: []Field{
		shown("prefix", "prefix", "Prefix", TypeText),
		shown("interface", "interface", "Interface", TypeText),
		shown("onLink", "on-link", "On Link", TypeBool),
		shown("autonomous", "autonomous", "Autonomous", TypeBool),
		shown("validLifetime", "valid-lifetime", "Valid Lifetime", TypeText),
		shown("preferredLifetime", "preferred-lifetime", "Preferred Lifetime", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// DHCPv6Server is /ipv6/dhcp-server: the DHCPv6 servers this router runs, which
// hand out prefixes (prefix delegation) and addresses.
var DHCPv6Server = readOnly(&Resource{
	Key: "dhcpv6Server", Page: "dhcp-servers", Label: "DHCPv6 Server",
	Title: "DHCPv6 Server", Menu: "/ipv6/dhcp-server", Identity: []string{"name"},
	Fields: []Field{
		shown("name", "name", "Name", TypeText),
		shown("interface", "interface", "Interface", TypeText),
		shown("prefixPool", "prefix-pool", "Prefix Pool", TypeText),
		shown("addressPool", "address-pool", "Address Pool", TypeText),
		shown("leaseTime", "lease-time", "Lease Time", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// DHCPv6Binding is /ipv6/dhcp-server/binding: what each client was given. A
// DHCPv6 client is identified by its DUID and IAID, not by a MAC address, which
// is why the leases of IPv4 have no column for those.
var DHCPv6Binding = readOnly(&Resource{
	Key: "dhcpv6Binding", Page: "dhcp-servers", Label: "DHCPv6 Binding",
	Title: "DHCPv6 Binding", Menu: "/ipv6/dhcp-server/binding", Identity: []string{"address"},
	Fields: []Field{
		shown("address", "address", "Address", TypeText),
		shown("iaType", "ia-type", "Type", TypeText),
		shown("duid", "duid", "DUID", TypeText),
		shown("iaid", "iaid", "IAID", TypeText),
		shown("server", "server", "Server", TypeText),
		shown("status", "status", "Status", TypeText),
		shown("expiresAfter", "expires-after", "Expires After", TypeText),
		shown("lastSeen", "last-seen", "Last Seen", TypeText),
		shown("clientAddress", "client-address", "Client Address", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// DHCPv6Client is /ipv6/dhcp-client: how this router asks its uplink for IPv6,
// and the prefix it was delegated. `prefix` carries the prefix with its
// remaining lifetime, as the manual's DHCPv6 Client page shows.
var DHCPv6Client = readOnly(&Resource{
	Key: "dhcpv6Client", Page: "dhcp-clients", Label: "DHCPv6 Client",
	Title: "DHCPv6 Client", Menu: "/ipv6/dhcp-client", Identity: []string{"interface"},
	Fields: []Field{
		shown("interface", "interface", "Interface", TypeText),
		shown("status", "status", "Status", TypeText),
		shown("request", "request", "Request", TypeText),
		shown("prefix", "prefix", "Prefix", TypeText),
		shown("address", "address", "Address", TypeText),
		shown("poolName", "pool-name", "Pool", TypeText),
		shown("dhcpServerV6", "dhcp-server-v6", "Server", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("invalid", "invalid", "Invalid", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})

// AddressList6 is /ipv6/firewall/address-list: the entries the IPv6 firewall
// matches against. Read-only for now; adding one comes with listLockout reading
// the IPv6 filter.
var AddressList6 = readOnly(&Resource{
	Key: "addressList6", Page: "address-lists", Label: "IPv6 Address List Entry",
	Title: "IPv6 Address List Entry", Menu: "/ipv6/firewall/address-list", Identity: []string{"list", "address"},
	Fields: []Field{
		shown("list", "list", "List", TypeText),
		shown("address", "address", "Address", TypeText),
		shown("timeout", "timeout", "Timeout", TypeText),
		shown("dynamic", "dynamic", "Dynamic", TypeBool),
		shown("disabled", "disabled", "Disabled", TypeBool),
		shown("comment", "comment", "Comment", TypeText),
	},
})
