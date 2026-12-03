package collect

import (
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/routeros"
)

// TestRoutingSkipsTheIPv6TableWhenIPv6IsOff (#172): on a router whose operator
// has turned IPv6 off (`/ipv6/settings disable-ipv6=yes`), the collector does not
// read `/ipv6/route` at all, and its IPv4 routes are unchanged. The control,
// with IPv6 on, reads the table and shows its rows, so the test can fail both
// ways.
func TestRoutingSkipsTheIPv6TableWhenIPv6IsOff(t *testing.T) {
	for _, tc := range []struct {
		disabled string
		wantV6   bool
	}{
		{"true", false},
		{"false", true},
	} {
		t.Run("disable-ipv6="+tc.disabled, func(t *testing.T) {
			var asked []string
			rd := &countingFake{fakeReader: fakeReader{rows: map[string][]routeros.Reply{
				"/ipv6/settings/print": {{"disable-ipv6": tc.disabled}},
				"/ip/route/print": {{".id": "*1", "dst-address": "0.0.0.0/0",
					"gateway": "198.51.100.1", "static": "true"}},
				"/ipv6/route/print": {{".id": "*2", "dst-address": "::/0",
					"gateway": "fe80::1", "static": "true"}},
			}}, asked: &asked}
			var got *RoutingPayload
			r := NewRouting(rd, hub.NewRelay(func(_ string, _ hub.Named, p any) {
				rp := p.(RoutingPayload)
				got = &rp
			}), 10000)
			r.Tick()
			if got == nil {
				t.Fatal("nothing was emitted")
			}

			readV6 := 0
			for _, p := range asked {
				if p == "/ipv6/route/print" {
					readV6++
				}
			}
			if (readV6 > 0) != tc.wantV6 {
				t.Errorf("/ipv6/route read %d times, want read=%v (asked: %v)", readV6, tc.wantV6, asked)
			}
			fam := map[string]int{}
			for _, rt := range got.Routes {
				fam[rt.Family]++
			}
			if fam["ipv4"] != 1 {
				t.Errorf("%d IPv4 routes, want 1: the IPv4 table must not move (%+v)", fam["ipv4"], got.Routes)
			}
			if (fam["ipv6"] > 0) != tc.wantV6 {
				t.Errorf("%d IPv6 routes, want shown=%v (%+v)", fam["ipv6"], tc.wantV6, got.Routes)
			}

			// THE ANSWER IS PER CONNECTION. A router that turns IPv6 back on
			// while we are away has its table read on the next connection.
			if tc.wantV6 {
				return
			}
			rd.rows["/ipv6/settings/print"] = []routeros.Reply{{"disable-ipv6": "false"}}
			asked = asked[:0]
			r.Reconnected()
			r.Stop()
			seen := false
			for _, p := range asked {
				seen = seen || p == "/ipv6/route/print"
			}
			if !seen {
				t.Errorf("after a reconnect with IPv6 back on, /ipv6/route was not read (asked: %v)", asked)
			}
		})
	}
}

// countingFake is a fakeReader that records every path it is asked for.
type countingFake struct {
	fakeReader
	asked *[]string
}

func (c *countingFake) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	*c.asked = append(*c.asked, cmd.Path)
	return c.fakeReader.Do(cmd)
}
