package collect

import (
	"encoding/json"
	"strings"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/routeros"
)

// proplistReader answers like a router does: a row carries only the properties
// the command's proplist asked for. A plain fakeReader hands back every key it
// was given, so a field the proplist forgot would still arrive and a test of it
// would pass against a collector that never asks the router for it.
type proplistReader struct{ fakeReader }

func (r proplistReader) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	rows, err := r.fakeReader.Do(cmd)
	if err != nil {
		return rows, err
	}
	var asked map[string]bool
	for _, a := range cmd.Args {
		if list, ok := strings.CutPrefix(a, "=.proplist="); ok {
			asked = map[string]bool{}
			for _, f := range strings.Split(list, ",") {
				asked[f] = true
			}
		}
	}
	if asked == nil {
		return rows, nil
	}
	out := make([]routeros.Reply, 0, len(rows))
	for _, row := range rows {
		kept := routeros.Reply{}
		for k, v := range row {
			if asked[k] {
				kept[k] = v
			}
		}
		out = append(out, kept)
	}
	return out, nil
}

// TestAPPPSecretCarriesItsIPv6Prefix: an account's `remote-ipv6-prefix` (PPP
// AAA, /ppp/secret) is asked for and reaches the payload as remoteIpv6Prefix,
// beside the IPv4 remote address it is the counterpart of.
func TestAPPPSecretCarriesItsIPv6Prefix(t *testing.T) {
	rd := proplistReader{fakeReader{rows: map[string][]routeros.Reply{
		"/ppp/active/print": {},
		"/ppp/secret/print": {{
			".id": "*1", "name": "alice", "service": "pppoe",
			"remote-address": "198.51.100.50", "remote-ipv6-prefix": "2001:db8:1::/64",
		}},
		"/ppp/profile/print":                   {},
		"/interface/pppoe-server/server/print": {},
	}}}
	var sent []byte
	p := NewPPP(rd, hub.NewRelay(func(_ string, _ hub.Named, payload any) {
		sent, _ = json.Marshal(payload)
	}), 5000)
	p.Tick()
	if sent == nil {
		t.Fatal("nothing was emitted")
	}

	var got struct {
		Secrets []map[string]any `json:"secrets"`
	}
	if err := json.Unmarshal(sent, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Secrets) != 1 {
		t.Fatalf("%d secrets, want 1: %s", len(got.Secrets), sent)
	}
	s := got.Secrets[0]
	if s["remoteIpv6Prefix"] != "2001:db8:1::/64" {
		t.Errorf("remoteIpv6Prefix = %v, want 2001:db8:1::/64 (the proplist must ask for "+
			"remote-ipv6-prefix and the payload must carry it)", s["remoteIpv6Prefix"])
	}
	if s["remoteAddress"] != "198.51.100.50" {
		t.Errorf("remoteAddress = %v; the IPv4 column must be unaffected", s["remoteAddress"])
	}
}
