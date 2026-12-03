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

// TestPPPDoesNotAskForTheIPv6PrefixWhenIPv6IsOff (#172): on a router whose
// operator has turned IPv6 off, the secrets are read without
// `remote-ipv6-prefix`, and the payload says IPv6 is off so the page can drop the
// column. The control, with IPv6 on, asks for it, shows it, and says so.
func TestPPPDoesNotAskForTheIPv6PrefixWhenIPv6IsOff(t *testing.T) {
	for _, tc := range []struct {
		disabled string
		wantV6   bool
	}{
		{"true", false},
		{"false", true},
	} {
		t.Run("disable-ipv6="+tc.disabled, func(t *testing.T) {
			var secretArgs []string
			rd := &argsFake{proplistReader: proplistReader{fakeReader{rows: map[string][]routeros.Reply{
				"/ipv6/settings/print": {{"disable-ipv6": tc.disabled}},
				"/ppp/active/print":    {},
				"/ppp/secret/print": {{
					".id": "*1", "name": "alice", "service": "pppoe",
					"remote-address": "198.51.100.50", "remote-ipv6-prefix": "2001:db8:1::/64",
				}},
				"/ppp/profile/print":                   {},
				"/interface/pppoe-server/server/print": {},
			}}}, onDo: func(c routeros.Cmd) {
				if c.Path == "/ppp/secret/print" {
					secretArgs = append(secretArgs, c.Args...)
				}
			}}
			var sent []byte
			p := NewPPP(rd, hub.NewRelay(func(_ string, _ hub.Named, payload any) {
				sent, _ = json.Marshal(payload)
			}), 5000)
			p.Tick()
			if sent == nil {
				t.Fatal("nothing was emitted")
			}

			asked := strings.Contains(strings.Join(secretArgs, " "), "remote-ipv6-prefix")
			if asked != tc.wantV6 {
				t.Errorf("remote-ipv6-prefix asked for = %v, want %v (args: %v)", asked, tc.wantV6, secretArgs)
			}
			var got struct {
				Secrets      []map[string]any `json:"secrets"`
				Ipv6Disabled *bool            `json:"ipv6Disabled"`
			}
			if err := json.Unmarshal(sent, &got); err != nil {
				t.Fatal(err)
			}
			if got.Ipv6Disabled == nil || *got.Ipv6Disabled == tc.wantV6 {
				t.Errorf("ipv6Disabled = %v, want %v: %s", got.Ipv6Disabled, !tc.wantV6, sent)
			}
			if len(got.Secrets) != 1 {
				t.Fatalf("%d secrets, want 1: %s", len(got.Secrets), sent)
			}
			if has := got.Secrets[0]["remoteIpv6Prefix"] != ""; has != tc.wantV6 {
				t.Errorf("remoteIpv6Prefix = %q, want shown=%v", got.Secrets[0]["remoteIpv6Prefix"], tc.wantV6)
			}
		})
	}
}

// argsFake is a proplistReader that reports every command it is given.
type argsFake struct {
	proplistReader
	onDo func(routeros.Cmd)
}

func (a *argsFake) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	a.onDo(cmd)
	return a.proplistReader.Do(cmd)
}
