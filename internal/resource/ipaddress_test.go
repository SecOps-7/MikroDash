package resource

import (
	"slices"
	"strings"
	"testing"
)

// AN ADDRESS GOES TO ITS OWN FAMILY'S MENU, AND ONLY DOCUMENTED FIELDS ARE SENT (#97).

func TestAnAddressOfTheOtherFamilyIsRefused(t *testing.T) {
	if _, errs := IPAddress.Validate(map[string]string{
		"address": "2001:db8::1/64", "interface": "bridge", "disabled": "false",
	}, false); len(errs) == 0 {
		t.Error("an IPv6 address was accepted for /ip/address")
	}
	if _, errs := IPv6Address.Validate(map[string]string{
		"address": "198.51.100.1/24", "interface": "bridge", "disabled": "false",
	}, false); len(errs) == 0 {
		t.Error("an IPv4 address was accepted for /ipv6/address")
	}
	if _, errs := IPAddress.Validate(map[string]string{
		"address": "198.51.100.1/24", "interface": "bridge", "disabled": "false",
	}, false); len(errs) > 0 {
		t.Errorf("a plain IPv4 address was refused: %+v", errs)
	}
	if _, errs := IPv6Address.Validate(map[string]string{
		"address": "2001:db8::1/64", "interface": "bridge", "disabled": "false",
	}, false); len(errs) > 0 {
		t.Errorf("a plain IPv6 address was refused: %+v", errs)
	}
}

func TestADynamicAddressIsReadOnly(t *testing.T) {
	for _, r := range []*Resource{IPAddress, IPv6Address} {
		if !r.ReadOnlyWhen(map[string]string{"address": "198.51.100.1/24", "dynamic": "true"}) {
			t.Errorf("%s: a dynamic address is editable", r.Key)
		}
		if r.ReadOnlyWhen(map[string]string{"address": "198.51.100.1/24", "dynamic": "false"}) {
			t.Errorf("%s: a static address is read-only", r.Key)
		}
	}
}

// A derived property may be SHOWN — the IP Addresses page has always shown the
// network and the dynamic and invalid flags — but only as a Display field, which
// Validate drops, so it can never be sent. Re-aimed on 2026-09-18, when the page
// became an area and those columns had to become fields: before Display existed,
// "not a field at all" was the only way to say "never sent".
func TestAddressFormsOfferNoDerivedOrUndocumentedField(t *testing.T) {
	banned := map[string]bool{"network": true, "broadcast": true, "from-pool": true,
		"from-pool-policy": true, "no-dad": true, "auto-link-local": true,
		"dynamic": true, "invalid": true}
	shown := 0
	for _, r := range []*Resource{IPAddress, IPv6Address} {
		sample := map[string]string{"address": "198.51.100.1/24", "interface": "bridge"}
		if r == IPv6Address {
			sample["address"] = "2001:db8::1/64"
		}
		for _, f := range r.Fields {
			if !banned[f.ROS] {
				continue
			}
			if !f.Display {
				t.Errorf("%s offers %s to be written, which RouterOS derives or does not document", r.Key, f.ROS)
				continue
			}
			shown++
			sample[f.Name] = "true"
		}
		// AND DISPLAY MEANS WHAT IT SAYS: nothing derived survives validation.
		v, errs := r.Validate(sample, false)
		if len(errs) > 0 {
			t.Fatalf("%s: the sample was refused: %+v", r.Key, errs)
		}
		ros := map[string]string{}
		for _, f := range r.Fields {
			ros[f.Name] = f.ROS
		}
		for k := range v.Values {
			if banned[ros[k]] {
				t.Errorf("%s: validation kept %s, so it would be sent", r.Key, ros[k])
			}
		}
	}
	if shown == 0 {
		t.Fatal("no derived field is shown, so the validation half of this test checks nothing")
	}
}

// A PPP SECRET'S remote-ipv6-prefix (#172) is an IPv6 prefix ("IPv6/0..128" in
// the command tree): IPv4 and garbage are refused here, a prefix is written as
// typed, and an emptied box removes the property, but only when the row has one.
func TestAPPPSecretTakesAnIPv6PrefixOnly(t *testing.T) {
	form := func(prefix string) map[string]string {
		return map[string]string{"name": "alice", "remoteIpv6Prefix": prefix, "disabled": "false"}
	}
	for _, bad := range []string{"198.51.100.0/24", "198.51.100.1", "2001:db8::/129", "not-a-prefix"} {
		if _, errs := PPPSecret.Validate(form(bad), true); len(errs) == 0 {
			t.Errorf("%q was accepted as a remote IPv6 prefix", bad)
		}
	}
	v, errs := PPPSecret.Validate(form("2001:db8:1::/64"), true)
	if len(errs) > 0 {
		t.Fatalf("an IPv6 prefix was refused: %+v", errs)
	}
	if args := PPPSecret.BuildArgs(v); !slices.Contains(args, "=remote-ipv6-prefix=2001:db8:1::/64") {
		t.Errorf("the prefix was not written: %v", args)
	}
	cleared, errs := PPPSecret.Validate(form(""), true)
	if len(errs) > 0 {
		t.Fatalf("an empty prefix was refused: %+v", errs)
	}
	cleared.Stored = map[string]string{"name": "alice", "remote-ipv6-prefix": "2001:db8:1::/64"}
	if args := PPPSecret.BuildArgs(cleared); !slices.Contains(args, "=!remote-ipv6-prefix=") {
		t.Errorf("emptying the box did not remove the prefix: %v", args)
	}
	cleared.Stored = map[string]string{"name": "alice"}
	if args := PPPSecret.BuildArgs(cleared); slices.ContainsFunc(args, func(a string) bool {
		return strings.Contains(a, "remote-ipv6-prefix")
	}) {
		t.Errorf("a row without a prefix was sent a clear: %v", args)
	}
}
