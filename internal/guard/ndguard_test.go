package guard

import "testing"

// MikroDash on the LAN bridge, at a SLAAC address the router sees it from, with
// the port the bridge reports as the actual interface.
var v6Path = ManagementPath{Resolved: true, Interfaces: []string{"bridge", "ether2"},
	Address: "2001:db8:1:0:21a:4dff:fe56:1f4d", Addresses: []string{"2001:db8:1:0:21a:4dff:fe56:1f4d"}}

var (
	raAll    = NDAdvert{Present: true, Interface: "all"}
	raBridge = NDAdvert{Present: true, Interface: "bridge"}
	raOther  = NDAdvert{Present: true, Interface: "ether5"}
)

func TestTurningOffTheAdvertisementWeDependOnWarns(t *testing.T) {
	for _, tc := range []struct {
		name          string
		own           []string
		action        string
		before, after NDAdvert
	}{
		{"removing all", nil, "delete", raAll, NDAdvert{}},
		{"disabling all", nil, "disable", raAll, NDAdvert{Present: true, Disabled: true, Interface: "all"}},
		{"removing the bridge's own", nil, "delete", raBridge, NDAdvert{}},
		{"moving the bridge's own elsewhere", nil, "update", raBridge, raOther},
		{"all, with only another interface having its own", []string{"ether5"}, "delete", raAll, NDAdvert{}},
		{"all, with the bridge's own row disabled (not counted)", nil, "delete", raAll, NDAdvert{}},
		{"a case-different name", nil, "delete", NDAdvert{Present: true, Interface: "Bridge"}, NDAdvert{}},
	} {
		v := CheckNDEdit(v6Path, tc.own, tc.action, tc.before, tc.after)
		if !v.Warned() || v.Code != "slaac-cutoff" || v.Fingerprint == "" {
			t.Errorf("%s: want a slaac-cutoff warning, got %+v", tc.name, v)
			continue
		}
		if v.Detail["what"] != "advertisement" || v.Detail["interface"] != "bridge" ||
			v.Detail["address"] != "2001:db8:1:0:21a:4dff:fe56:1f4d" || v.Detail["action"] != tc.action {
			t.Errorf("%s: detail %+v", tc.name, v.Detail)
		}
	}
}

func TestAnAdvertisementThatDoesNotCoverUsIsQuiet(t *testing.T) {
	for _, tc := range []struct {
		name          string
		path          ManagementPath
		own           []string
		before, after NDAdvert
		code          string
	}{
		{"another interface's", v6Path, nil, raOther, NDAdvert{}, ""},
		// The bridge has its own advertisement, so `all` does not reach it.
		{"all, overridden by the bridge's own", v6Path, []string{"bridge"}, raAll, NDAdvert{}, ""},
		{"all, overridden by the port's own", v6Path, []string{"ether2"}, raAll, NDAdvert{}, ""},
		{"an edit that keeps it", v6Path, nil, raBridge, NDAdvert{Present: true, Interface: "bridge"}, ""},
		{"moving all onto the bridge", v6Path, nil, raAll, raBridge, ""},
		{"a row already disabled", v6Path, nil, NDAdvert{Present: true, Disabled: true, Interface: "all"}, NDAdvert{}, ""},
		{"a create", v6Path, nil, NDAdvert{}, raBridge, ""},
		{"an IPv4 session", ManagementPath{Resolved: true, Interfaces: []string{"bridge"}, Address: "10.0.0.5",
			Addresses: []string{"10.0.0.5"}}, nil, raAll, NDAdvert{}, "slaac-not-ipv6"},
		{"a link-local session", ManagementPath{Resolved: true, Interfaces: []string{"bridge"}, Address: "fe80::5",
			Addresses: []string{"fe80::5"}}, nil, raAll, NDAdvert{}, "slaac-not-ipv6"},
		{"an unresolved path fails open", ManagementPath{}, nil, raAll, NDAdvert{}, ""},
		{"a known address on no known interface fails open", ManagementPath{Address: "2001:db8:9::5",
			Addresses: []string{"2001:db8:9::5"}}, nil, raAll, NDAdvert{}, ""},
	} {
		v := CheckNDEdit(tc.path, tc.own, "delete", tc.before, tc.after)
		if v.Warned() || v.Refused() || v.Code != tc.code {
			t.Errorf("%s: want none (code %q), got %+v", tc.name, tc.code, v)
		}
	}
}

var pfxOurs = NDPrefixAdvert{Present: true, Autonomous: true, Interface: "bridge", Prefix: "2001:db8:1::/64",
	ValidLifetime: "4w2d"}

func TestTurningOffThePrefixOurAddressCameFromWarns(t *testing.T) {
	notAuto := pfxOurs
	notAuto.Autonomous = false
	moved := pfxOurs
	moved.Prefix = "2001:db8:2::/64"
	disabled := pfxOurs
	disabled.Disabled = true
	elsewhere := pfxOurs
	elsewhere.Interface = "ether5"
	onAll := pfxOurs
	onAll.Interface = "all"
	for name, tc := range map[string]struct {
		action        string
		before, after NDPrefixAdvert
	}{
		"remove":            {"delete", pfxOurs, NDPrefixAdvert{}},
		"disable":           {"disable", pfxOurs, disabled},
		"autonomous off":    {"update", pfxOurs, notAuto},
		"another prefix":    {"update", pfxOurs, moved},
		"another interface": {"update", pfxOurs, elsewhere},
		"remove, on all":    {"delete", onAll, NDPrefixAdvert{}},
	} {
		v := CheckNDPrefixEdit(v6Path, tc.action, tc.before, tc.after)
		if !v.Warned() || v.Code != "slaac-cutoff" || v.Detail["what"] != "prefix" ||
			v.Detail["validLifetime"] != "4w2d" || v.Detail["target"] != tc.before.Prefix {
			t.Errorf("%s: want a slaac-cutoff warning naming the prefix and its lifetime, got %+v", name, v)
		}
	}
}

func TestAPrefixWeAreNotInIsQuiet(t *testing.T) {
	notOurs := pfxOurs
	notOurs.Prefix = "2001:db8:2::/64"
	none := pfxOurs
	none.Prefix = "none"
	notAuto := pfxOurs
	notAuto.Autonomous = false
	elsewhere := pfxOurs
	elsewhere.Interface = "ether5"
	commented := pfxOurs
	for name, tc := range map[string]struct {
		path          ManagementPath
		before, after NDPrefixAdvert
		code          string
	}{
		"a prefix without our address":        {v6Path, notOurs, NDPrefixAdvert{}, ""},
		"an options-only entry":               {v6Path, none, NDPrefixAdvert{}, ""},
		"a prefix hosts do not autoconfigure": {v6Path, notAuto, NDPrefixAdvert{}, ""},
		"our prefix on another interface":     {v6Path, elsewhere, NDPrefixAdvert{}, ""},
		"an edit that keeps it":               {v6Path, pfxOurs, commented, ""},
		"a create":                            {v6Path, NDPrefixAdvert{}, pfxOurs, ""},
		"an IPv4 session": {ManagementPath{Resolved: true, Interfaces: []string{"bridge"},
			Addresses: []string{"10.0.0.5"}}, pfxOurs, NDPrefixAdvert{}, "slaac-not-ipv6"},
		"an unresolved path": {ManagementPath{}, pfxOurs, NDPrefixAdvert{}, ""},
	} {
		v := CheckNDPrefixEdit(tc.path, "delete", tc.before, tc.after)
		if v.Warned() || v.Refused() || v.Code != tc.code {
			t.Errorf("%s: want none (code %q), got %+v", name, tc.code, v)
		}
	}
}
