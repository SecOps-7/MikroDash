package resource

import (
	"strings"
	"testing"
)

// A WIREGUARD PEER'S ADDRESSES ARE CHECKED, AND EITHER FAMILY PASSES (#172).
//
// They were free text: IPv6 went through, and so did a typo, a port glued to an
// endpoint, or an address with an octet of 300. The shapes are the manual's
// (CLI reference, /interface/wireguard/peers): an endpoint is one IPv4 or IPv6
// address or a host name, and the address lists are comma lists of addresses or
// prefixes of either family.

func wgPeerWith(field, value string) map[string]string {
	v := map[string]string{
		"interface": "wg0", "publicKey": strings.Repeat("A", 43) + "=",
		"allowedAddress": "10.0.0.2/32", "disabled": "false",
	}
	v[field] = value
	return v
}

func TestWgPeerEndpointsTakeEitherFamilyOrAName(t *testing.T) {
	for _, field := range []string{"endpointAddress", "clientEndpoint"} {
		for _, ok := range []string{"203.0.113.7", "2001:db8::7", "::ffff:203.0.113.7",
			"vpn.example.com", "vpn.example.com.", "router1"} {
			if _, errs := WgPeer.Validate(wgPeerWith(field, ok), false); len(errs) > 0 {
				t.Errorf("%s %q was refused: %+v", field, ok, errs)
			}
		}
		for _, bad := range []string{
			"vpn.example.com:51820",                  // the port has its own field, or is the interface's
			"203.0.113.7:51820",                      // likewise
			"[2001:db8::7]:51820",                    // the bracketed form is a URL's, not RouterOS's
			"[2001:db8::7]",                          // likewise
			"10.0.0.300",                             // a bad address must not pass as a host name
			"2001:db8::7::1",                         // two `::`
			"fe80::1%ether1",                         // a zone names a link, not a peer
			"vpn example.com",                        // a space
			"-vpn.example.com",                       // a label may not start with a hyphen
			"vpn..example.com",                       // an empty label
			"10.0.0.2/32",                            // a prefix is not an endpoint
			strings.Repeat("a", 64) + ".example.com", // a label over 63
		} {
			if _, errs := WgPeer.Validate(wgPeerWith(field, bad), false); len(errs) == 0 {
				t.Errorf("%s %q was accepted", field, bad)
			}
		}
	}
}

func TestWgPeerAddressListsMixFamiliesAndRefuseMalformedItems(t *testing.T) {
	for _, field := range []string{"allowedAddress", "clientAddress", "clientAllowedAddress"} {
		for in, want := range map[string]string{
			"10.0.0.2/32":                         "10.0.0.2/32",
			"fd00::2/128":                         "fd00::2/128",
			"10.0.0.2/32,fd00::2/128":             "10.0.0.2/32,fd00::2/128",
			"10.0.0.2/32, fd00::2/128, 0.0.0.0/0": "10.0.0.2/32,fd00::2/128,0.0.0.0/0",
			"0.0.0.0/0,::/0":                      "0.0.0.0/0,::/0",
			"10.0.0.2,2001:db8::2":                "10.0.0.2,2001:db8::2", // a bare address is a host prefix
			"192.168.1.5/24":                      "192.168.1.5/24",       // kept as typed, as TypeCidr keeps it
		} {
			got, errs := WgPeer.Validate(wgPeerWith(field, in), false)
			if len(errs) > 0 {
				t.Errorf("%s %q was refused: %+v", field, in, errs)
				continue
			}
			if got.Values[field] != want {
				t.Errorf("%s %q was cleaned to %q, want %q", field, in, got.Values[field], want)
			}
		}
		for _, bad := range []string{
			"10.0.0.2/33",             // past the IPv4 length
			"fd00::/129",              // past the IPv6 length
			"10.0.0.2/32,fd00::2/129", // one bad item in a mixed list
			"10.0.0.2/32,,fd00::2/128",
			"10.0.0.2/32,",
			"10.0.0.2/32;fd00::2/128", // not the separator
			"fd00::g/64",
			"fe80::1%ether1",
			"vpn.example.com", // a name is not a prefix
			"10.0.0.0/24 10.0.1.0/24",
		} {
			if _, errs := WgPeer.Validate(wgPeerWith(field, bad), false); len(errs) == 0 {
				t.Errorf("%s %q was accepted", field, bad)
			}
		}
	}
}
