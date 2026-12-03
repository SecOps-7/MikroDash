package server

import (
	"encoding/json"
	"strings"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
	"mikrodash/internal/session"
)

// A FORM ON A ROUTER WITH IPv6 TURNED OFF DOES NOT OFFER ITS IPv6 FIELDS (#172).
//
// res:schema is driven for the PPP secret, whose `remote-ipv6-prefix` is marked
// IPv6, against a router answering `/ipv6/settings disable-ipv6`. With it off
// the field is not in the schema, and the write path's copy of the resource
// does not clear a prefix the router still holds when a save omits it. The
// control, with IPv6 on, offers the field.
func TestTheSchemaDropsIPv6FieldsWhenTheRouterHasIPv6Off(t *testing.T) {
	for _, tc := range []struct {
		disabled string
		wantV6   bool
	}{
		{"true", false},
		{"false", true},
	} {
		t.Run("disable-ipv6="+tc.disabled, func(t *testing.T) {
			probes := 0
			cn := &conn{
				srv:      &Server{hub: hub.New()},
				sess:     &Session{Username: "someone", Pages: map[string]string{"ppp": "read"}, Readable: []string{"r-A"}},
				routerID: "r-A",
			}
			me := hub.NewClient("me", 32)
			cn.srv.hub.Add(me)
			cn.c = me
			cn.rsession = session.NewForTestWithExec(cn.srv.hub, "r-A", func(cmd routeros.Cmd) ([]routeros.Reply, error) {
				if cmd.Path == "/ipv6/settings/print" {
					probes++
					return []routeros.Reply{{"disable-ipv6": tc.disabled}}, nil
				}
				return nil, nil
			})

			cn.resSchema(json.RawMessage(`{"resource":"pppSecret"}`))
			var schema struct {
				Fields []struct {
					Name string `json:"name"`
				} `json:"fields"`
			}
			found := false
			for {
				select {
				case b := <-me.Send:
					var env struct {
						Event string          `json:"event"`
						Data  json.RawMessage `json:"data"`
					}
					if json.Unmarshal(b, &env) == nil && env.Event == "res:schema" {
						found = json.Unmarshal(env.Data, &schema) == nil
					}
					continue
				default:
				}
				break
			}
			if !found {
				t.Fatal("no res:schema was sent")
			}
			offered, user := false, false
			for _, f := range schema.Fields {
				offered = offered || f.Name == "remoteIpv6Prefix"
				user = user || f.Name == "name"
			}
			if offered != tc.wantV6 {
				t.Errorf("remoteIpv6Prefix offered = %v, want %v", offered, tc.wantV6)
			}
			if !user {
				t.Error("the form lost its other fields")
			}
			if probes != 1 {
				t.Errorf("/ipv6/settings read %d times, want once", probes)
			}

			// THE WRITE PATH TAKES THE SAME COPY. An edit sent without the field
			// must not clear a prefix the router holds on an IPv6-off router.
			res := cn.forRouter(resource.PPPSecret)
			v, errs := res.Validate(map[string]string{"name": "alice"}, true)
			if len(errs) != 0 {
				t.Fatalf("validate: %v", errs)
			}
			v.Stored = map[string]string{"name": "alice", "remote-ipv6-prefix": "2001:db8:1::/64"}
			cleared := strings.Contains(strings.Join(res.BuildArgs(v), " "), "remote-ipv6-prefix")
			if cleared == !tc.wantV6 {
				t.Errorf("an edit without the field touched remote-ipv6-prefix = %v, want %v", cleared, tc.wantV6)
			}
			if probes != 1 {
				t.Errorf("/ipv6/settings read %d times after the write path asked, want once per connection", probes)
			}
		})
	}
}
