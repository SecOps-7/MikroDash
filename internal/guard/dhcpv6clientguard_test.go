package guard

import "testing"

// A client on the uplink delegated 2001:db8:100::/62 into the pool "isp6", and
// MikroDash on the LAN at an address drawn from it.
var (
	pd = DHCPv6ClientChange{Present: true, Interface: "ether1", Request: "address,prefix", Pool: "isp6",
		Prefix: "2001:db8:100::/62, 2d23h"}
	pdPools = map[string]string{"isp6": "2001:db8:100::/62"}
	pdSelf  = []string{"2001:db8:100:1::5"}
)

func TestGivingUpTheDelegatedPrefixWeAreInWarns(t *testing.T) {
	with := func(f func(*DHCPv6ClientChange)) DHCPv6ClientChange { c := pd; f(&c); return c }
	for name, tc := range map[string]struct {
		action string
		after  DHCPv6ClientChange
	}{
		"remove":               {"delete", DHCPv6ClientChange{}},
		"disable":              {"disable", with(func(c *DHCPv6ClientChange) { c.Disabled = true })},
		"a request without it": {"update", with(func(c *DHCPv6ClientChange) { c.Request = "address" })},
		"another pool":         {"update", with(func(c *DHCPv6ClientChange) { c.Pool = "other" })},
		"another pool length":  {"update", with(func(c *DHCPv6ClientChange) { c.PoolLength = "64" })},
		"another interface":    {"update", with(func(c *DHCPv6ClientChange) { c.Interface = "ether2" })},
	} {
		v := CheckDHCPv6ClientEdit(pdSelf, nil, pdPools, tc.action, pd, tc.after)
		if !v.Warned() || v.Code != "dhcpv6-client-cutoff" || v.Detail["address"] != "2001:db8:100:1::5" ||
			v.Detail["prefix"] != "2001:db8:100::/62" || v.Detail["action"] != tc.action || v.Fingerprint == "" {
			t.Errorf("%s: %+v", name, v)
		}
	}

	// THE POOL ALONE: a row that does not report its prefix still names its
	// pool, and the pool holds the prefix.
	noPrefix := pd
	noPrefix.Prefix = ""
	if v := CheckDHCPv6ClientEdit(pdSelf, nil, pdPools, "delete", noPrefix, DHCPv6ClientChange{}); !v.Warned() ||
		v.Detail["via"] != "pool" || v.Detail["pool"] != "isp6" {
		t.Errorf("our address in the client's pool did not warn: %+v", v)
	}
	// THE IA_NA ADDRESS: the router dialled at the address the client holds.
	na := DHCPv6ClientChange{Present: true, Interface: "ether1", Request: "address", Address: "2001:db8:ff::53, 2d23h"}
	if v := CheckDHCPv6ClientEdit(nil, []string{"2001:db8:ff::53"}, nil, "delete", na, DHCPv6ClientChange{}); !v.Warned() ||
		v.Detail["via"] != "address" {
		t.Errorf("removing the client holding the address we dial did not warn: %+v", v)
	}
}

func TestADHCPv6ClientWeDoNotDependOnIsQuiet(t *testing.T) {
	reordered := pd
	reordered.Request = "prefix,address"
	commented := pd
	for name, tc := range map[string]struct {
		self, dialled []string
		before, after DHCPv6ClientChange
	}{
		"our address outside the prefix":    {[]string{"2001:db8:9::5"}, nil, pd, DHCPv6ClientChange{}},
		"an IPv4 session":                   {[]string{"10.0.0.5"}, []string{"10.0.0.1"}, pd, DHCPv6ClientChange{}},
		"nothing resolved":                  {nil, nil, pd, DHCPv6ClientChange{}},
		"an edit that keeps it":             {pdSelf, nil, pd, commented},
		"the same request in another order": {pdSelf, nil, pd, reordered},
		"a client already disabled":         {pdSelf, nil, DHCPv6ClientChange{Present: true, Disabled: true, Prefix: pd.Prefix}, DHCPv6ClientChange{}},
		"a create":                          {pdSelf, nil, DHCPv6ClientChange{}, pd},
		"a client holding nothing, removed": {pdSelf, []string{"2001:db8:ff::53"}, DHCPv6ClientChange{Present: true, Interface: "ether1"}, DHCPv6ClientChange{}},
	} {
		if v := CheckDHCPv6ClientEdit(tc.self, tc.dialled, pdPools, "delete", tc.before, tc.after); v.Warned() || v.Refused() {
			t.Errorf("%s: %+v", name, v)
		}
	}
}
