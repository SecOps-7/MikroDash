package server

import (
	"slices"
	"testing"

	"mikrodash/internal/guard"
	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
)

// ROUTER ADVERTISEMENTS AND ADVERTISED PREFIXES ARE WRITABLE, GUARDED (#172).
//
// Both resources declare slaacPath, the server can evaluate it, and the write
// path hands it what each action means: a delete leaves nothing, a disable the
// stored row with the flag set, a form save the write over the stored row. The
// SLAAC rules themselves are guard/ndguard_test.go's.
func TestRouterAdvertisementsAreWritableBehindSlaacPath(t *testing.T) {
	for _, res := range []*resource.Resource{resource.IPv6ND, resource.IPv6NDPrefix} {
		if res.NoCreate || res.NoEdit {
			t.Errorf("%s is still view-only", res.Key)
		}
		if !slices.Contains(res.Guard, "slaacPath") || !portedGuards["slaacPath"] {
			t.Errorf("%s declares %v; slaacPath must be declared and ported", res.Key, res.Guard)
		}
	}

	path := guard.ManagementPath{Resolved: true, Interfaces: []string{"bridge"},
		Address: "2001:db8:1::5", Addresses: []string{"2001:db8:1::5"}}
	all := routeros.Reply{".id": "*1", "interface": "all", "disabled": "false", "default": "true"}
	bridgeOwn := routeros.Reply{".id": "*2", "interface": "bridge", "disabled": "false"}
	bridgeOff := routeros.Reply{".id": "*3", "interface": "bridge", "disabled": "true"}

	for _, tc := range []struct {
		name   string
		action string
		values map[string]string
		nd     []routeros.Reply
		want   string // the action word warned with, or "" for none
	}{
		{"removing all", "delete", nil, []routeros.Reply{all}, "delete"},
		{"the Disable action", "disable", map[string]string{"interface": "all"}, []routeros.Reply{all}, "disable"},
		{"a form save ticking Disabled", "update", map[string]string{"interface": "all", "disabled": "yes"},
			[]routeros.Reply{all}, "disable"},
		{"moving all onto another interface", "update", map[string]string{"interface": "ether5"},
			[]routeros.Reply{all}, "update"},
		{"a disabled bridge row does not shield it", "delete", nil, []routeros.Reply{all, bridgeOff}, "delete"},
		// Controls.
		{"the bridge's own row shields it", "delete", nil, []routeros.Reply{all, bridgeOwn}, ""},
		{"an edit of the interval", "update", map[string]string{"raInterval": "20s-60s"}, []routeros.Reply{all}, ""},
		{"enabling", "enable", map[string]string{"interface": "all"}, []routeros.Reply{all}, ""},
	} {
		v := slaacDecision(resource.IPv6ND, path, tc.nd, tc.action, tc.values, all)
		if tc.want == "" {
			if v.Warned() {
				t.Errorf("%s: warned %+v", tc.name, v)
			}
			continue
		}
		if !v.Warned() || v.Code != "slaac-cutoff" || v.Detail["action"] != tc.want {
			t.Errorf("%s: want a slaac-cutoff warning for %q, got %+v", tc.name, tc.want, v)
		}
	}

	// A prefix row as the router prints it; `autonomous` unreported is yes.
	ours := routeros.Reply{".id": "*4", "prefix": "2001:db8:1::/64", "interface": "bridge",
		"valid-lifetime": "4w2d", "disabled": "false"}
	if v := slaacDecision(resource.IPv6NDPrefix, path, nil, "update", map[string]string{"autonomous": "no"}, ours); !v.Warned() ||
		v.Detail["validLifetime"] != "4w2d" {
		t.Errorf("turning autonomous off on our prefix did not warn with its lifetime: %+v", v)
	}
	if v := slaacDecision(resource.IPv6NDPrefix, path, nil, "update", map[string]string{"comment": "x"}, ours); v.Warned() {
		t.Errorf("a comment on our prefix warned: %+v", v)
	}
	v4 := guard.ManagementPath{Resolved: true, Interfaces: []string{"bridge"}, Address: "10.0.0.5", Addresses: []string{"10.0.0.5"}}
	if v := slaacDecision(resource.IPv6NDPrefix, v4, nil, "delete", nil, ours); v.Warned() || v.Code != "slaac-not-ipv6" {
		t.Errorf("an IPv4 session: want none, saying why, got %+v", v)
	}

	// An IPv4 prefix is refused in the IPv6 menu; `none` is RouterOS's own.
	if _, errs := resource.IPv6NDPrefix.Validate(map[string]string{"prefix": "198.51.100.0/24", "interface": "bridge"}, false); len(errs) == 0 {
		t.Error("an IPv4 prefix was accepted for /ipv6/nd/prefix")
	}
	if _, errs := resource.IPv6NDPrefix.Validate(map[string]string{"prefix": "none", "interface": "bridge"}, false); len(errs) != 0 {
		t.Errorf("prefix=none was refused: %v", errs)
	}
}
