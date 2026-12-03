package server

import (
	"strings"
	"testing"

	"mikrodash/internal/aiprovider"
	"mikrodash/internal/hub"
	"mikrodash/internal/rbac"
	"mikrodash/internal/routeros"
	"mikrodash/internal/session"
)

// THE AI AGENT'S WRITE PATH USES THE ROUTER'S FORM TOO (#172). On a router with
// IPv6 turned off the PPP secret form has no Remote IPv6 Prefix field, and the
// page cannot send one. The agent must not either: naming the field is refused
// as one the resource does not have, never sent to the router. With IPv6 on the
// same call passes that check.
func TestTheAgentCannotWriteAnIPv6FieldWhereIPv6IsOff(t *testing.T) {
	for _, tc := range []struct {
		disabled string
		refused  bool
	}{{"true", true}, {"false", false}} {
		t.Run("disable-ipv6="+tc.disabled, func(t *testing.T) {
			// A global administrator with write on PPP, so the call reaches the
			// field check rather than stopping at permission.
			cn := rawAdminConn(t, false)
			cn.sess.Readable = []string{"r-A"}
			cn.sess.Pages = map[string]string{"ppp": "write"}
			cn.routerID = "r-A"
			cn.srv.rbac = rbac.New(cn.srv.auditDB, func() []rbac.Router { return []rbac.Router{{ID: "r-A"}} })
			cn.userID = cn.srv.userIDFor("boss")
			// A client to send the confirmation to: with IPv6 on, the call gets past
			// the field check and raises a proposal, which is the control's point.
			if cn.srv.hub == nil {
				cn.srv.hub = hub.New()
			}
			me := hub.NewClient("me", 32)
			cn.srv.hub.Add(me)
			cn.c = me
			cn.rsession = session.NewForTestWithExec(cn.srv.hub, "r-A", func(cmd routeros.Cmd) ([]routeros.Reply, error) {
				if cmd.Path == "/ipv6/settings/print" {
					return []routeros.Reply{{"disable-ipv6": tc.disabled}}, nil
				}
				return nil, nil
			})
			var call aiprovider.ToolCall
			call.Function.Name = "change_row"
			call.Function.Arguments = `{"resource":"pppSecret","values":{"name":"x","remoteIpv6Prefix":"2001:db8:77::/64"}}`
			out := cn.runAIWriteTool(call)
			if strings.Contains(out, "permission") {
				t.Fatalf("stopped at permission, so the field check was never reached: %s", out)
			}
			refused := strings.Contains(out, "are not fields")
			if refused != tc.refused {
				t.Errorf("refused=%v, want %v; the agent was told: %s", refused, tc.refused, out)
			}
		})
	}
}
