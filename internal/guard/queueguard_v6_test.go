package guard

import "testing"

// The IPv6 half of CIDRContains, which the original never answered.
//
// The recorded corpus held two mixed-family cases as undecidable; they are
// decided "no" now (testdata/queueguard-cases.json was re-aimed for them), and
// the rest of IPv6 is pinned here because the original has no answers to replay.
func TestCIDRContainsAnswersIPv6(t *testing.T) {
	type want int
	const (
		no want = iota
		yes
		undecidable
	)
	cases := []struct {
		cidr, ip string
		want     want
	}{
		{"2001:db8::/64", "2001:db8::53", yes},
		{"2001:db8::/64", "2001:db8:0:1::53", no},
		{"2001:db8::53", "2001:db8::53", yes}, // a bare address is a /128
		{"2001:db8::53", "2001:db8::54", no},
		{"2001:db8::1/64", "2001:db8::53", yes}, // host bits set, as the router holds it
		{"::/0", "2001:db8::53", yes},
		{"::/0", "fe80::1", yes},
		{"  2001:db8::/64  ", " 2001:db8::53 ", yes},
		{"2001:DB8::/64", "2001:db8::53", yes},

		// Families are never crossed, and the answer is a decided "no".
		{"::/0", "10.0.0.53", no},
		{"2001:db8::/32", "10.0.0.53", no},
		{"0.0.0.0/0", "2001:db8::53", no},
		{"10.0.0.0/24", "2001:db8::1", no},

		// A v4-mapped address is its IPv4 host.
		{"10.0.0.0/24", "::ffff:10.0.0.53", yes},
		{"10.0.0.0/24", "::ffff:10.0.1.53", no},
		{"10.0.0.53", "::ffff:10.0.0.53", yes},
		{"2001:db8::/32", "::ffff:10.0.0.53", no},
		// A v4-mapped prefix is an IPv6 target to the router.
		{"::ffff:10.0.0.0/120", "10.0.0.53", no},

		// Unparseable on either side decides nothing.
		{"2001:db8::/129", "2001:db8::53", undecidable},
		{"2001:db8::/-1", "2001:db8::53", undecidable},
		{"2001:db8::/abc", "2001:db8::53", undecidable},
		{"2001:db8::/", "2001:db8::53", undecidable},
		{"2001:db8:::/64", "2001:db8::53", undecidable},
		{"bridge", "2001:db8::53", undecidable},
		{"10.0.0.0/33", "2001:db8::53", undecidable},
		{"2001:db8::/64", "bridge", undecidable},
		{"2001:db8::/64", "fe80::1%ether1", undecidable},
		{"10.0.0.0/24", "::ffff:10.0.0.256", undecidable},
	}
	for _, tc := range cases {
		contains, decided := CIDRContains(tc.cidr, tc.ip)
		got := undecidable
		if decided {
			got = no
			if contains {
				got = yes
			}
		}
		if got != tc.want {
			name := map[want]string{no: "no", yes: "yes", undecidable: "undecidable"}
			t.Errorf("CIDRContains(%q, %q) = %s, want %s",
				tc.cidr, tc.ip, name[got], name[tc.want])
		}
	}
}

// The warning itself, reached over IPv6: a capped queue on the dashboard's own
// IPv6 prefix warns, and one on the IPv4 LAN does not.
func TestCheckSimpleQueueWarnsOverIPv6(t *testing.T) {
	capped := ParsePair("500k/500k")
	self := []string{"2001:db8::53"}

	got := CheckSimpleQueue(self, SimpleQueueValues{Target: "2001:db8::/64", MaxLimit: capped},
		nil, SelfThrottleFloorBps)
	if !got.Warned() || got.Detail["address"] != "2001:db8::53" {
		t.Errorf("a capped queue on our IPv6 prefix: %+v, want a self-throttle warning", got)
	}

	got = CheckSimpleQueue(self, SimpleQueueValues{Target: "10.0.0.0/24", MaxLimit: capped},
		nil, SelfThrottleFloorBps)
	if got.Warned() {
		t.Errorf("a capped IPv4 queue against an IPv6 session warned: %+v", got)
	}
}
