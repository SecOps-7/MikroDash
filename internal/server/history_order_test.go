package server

// Undo of a delete in an ORDERED table puts the row back where it was.
//
// A plain `/add` lands at the end of the table, and in a firewall the end is a
// different rule: a `drop` restored below the `accept` it used to precede stops
// dropping. So the delete records the rows that followed it (table-wide, across
// chains, dynamic rows skipped) and the undo adds with `place-before` the first
// one still there. Each test reads the scripted router's table back, because
// "the add was sent" and "the row is in the right place" are different claims.

import (
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/resource"
	"mikrodash/internal/routeros"
	"mikrodash/internal/session"
)

// orderRouter is a firewall filter table that can be printed, removed from and
// added to, with RouterOS's `place-before` rule: the new row lands before the
// named one, or last when none is named. An unknown `place-before` is refused,
// as the router refuses it.
type orderRouter struct {
	mu     sync.Mutex
	rows   []routeros.Reply
	nextID int
	cmds   []string
}

func (m *orderRouter) session(h *hub.Hub) func(routeros.Cmd) ([]routeros.Reply, error) {
	return func(cmd routeros.Cmd) ([]routeros.Reply, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.cmds = append(m.cmds, cmd.Path+" "+strings.Join(cmd.Args, " "))
		words := map[string]string{}
		for _, a := range cmd.Args {
			if k, v, ok := strings.Cut(strings.TrimPrefix(a, "="), "="); ok && strings.HasPrefix(a, "=") {
				words[k] = v
			}
		}
		switch cmd.Path {
		case "/ip/firewall/filter/print":
			for _, a := range cmd.Args {
				if id, ok := strings.CutPrefix(a, "?.id="); ok {
					if r := rowByID(m.rows, id); r != nil {
						return []routeros.Reply{r}, nil
					}
					return []routeros.Reply{}, nil
				}
			}
			return append([]routeros.Reply(nil), m.rows...), nil
		case "/ip/firewall/filter/remove":
			out := m.rows[:0:0]
			for _, r := range m.rows {
				if r[".id"] != words[".id"] {
					out = append(out, r)
				}
			}
			m.rows = out
			return []routeros.Reply{}, nil
		case "/ip/firewall/filter/add":
			m.nextID++
			id := "*" + strconv.Itoa(100+m.nextID)
			row := routeros.Reply{".id": id}
			for k, v := range words {
				if k != "place-before" {
					row[k] = v
				}
			}
			before, has := words["place-before"]
			out := make([]routeros.Reply, 0, len(m.rows)+1)
			placed := false
			for _, r := range m.rows {
				if has && r[".id"] == before {
					out = append(out, row)
					placed = true
				}
				out = append(out, r)
			}
			if has && !placed {
				return nil, &routeros.Trap{Message: "no such item"}
			}
			if !placed {
				out = append(out, row)
			}
			m.rows = out
			if cmd.Ret != nil {
				*cmd.Ret = id
			}
			return []routeros.Reply{}, nil
		}
		// /user/active and /ip/address: nothing, so fwGuard fails open. The
		// guards have their own tests; this file is about position.
		return []routeros.Reply{}, nil
	}
}

// comments is the table as the operator reads it: each rule's comment, in order.
func (m *orderRouter) comments() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, 0, len(m.rows))
	for _, r := range m.rows {
		out = append(out, r["comment"])
	}
	return strings.Join(out, ",")
}

func (m *orderRouter) remove(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := m.rows[:0:0]
	for _, r := range m.rows {
		if r[".id"] != id {
			out = append(out, r)
		}
	}
	m.rows = out
}

func (m *orderRouter) idOf(comment string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.rows {
		if r["comment"] == comment {
			return r[".id"]
		}
	}
	return ""
}

// interleaved is a table whose chains alternate, with the router's own dynamic
// counter rule at the top, as a real filter table has.
func interleaved() *orderRouter {
	dyn := fwRow("*FFFFFFFF", "forward", "passthrough", "dyn")
	dyn["dynamic"] = "true"
	return &orderRouter{rows: []routeros.Reply{
		dyn,
		fwRow("*1", "input", "accept", "a"),
		fwRow("*2", "forward", "accept", "b"),
		fwRow("*3", "input", "accept", "c"),
		fwRow("*4", "forward", "drop", "d"),
	}}
}

func orderConn(t *testing.T, m *orderRouter) (*conn, *hub.Client) {
	t.Helper()
	cn := writerConn(t, resource.FWFilter)
	c := hub.NewClient("me", 256)
	cn.srv.hub.Add(c)
	cn.c = c
	cn.rsession = session.NewForTestWithExec(cn.srv.hub, "r-A", m.session(cn.srv.hub))
	return cn, c
}

func deleteRule(t *testing.T, cn *conn, c *hub.Client, id string) {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"resource": "fwFilter", "id": id})
	cn.resRemove(b)
	if got := sentEvents(c); got["res:error"] != "" {
		t.Fatalf("the delete of %s was refused: %v", id, got)
	}
}

func undoRule(t *testing.T, cn *conn, c *hub.Client, dir string) {
	t.Helper()
	raw := json.RawMessage(`{"resource":"fwFilter"}`)
	if dir == "redo" {
		cn.resRedo(raw)
	} else {
		cn.resUndo(raw)
	}
	got := sentEvents(c)
	if got["res:error"] != "" {
		t.Fatalf("the %s was refused: %v", dir, got)
	}
}

func TestUndoOfADeletePutsTheRuleBackWhereItWas(t *testing.T) {
	const start = "dyn,a,b,c,d"
	for _, tc := range []struct {
		name, id string
		// meanwhile runs between the delete and the undo.
		meanwhile func(m *orderRouter)
		want      string
	}{
		{name: "a middle rule, whose follower is in the other chain", id: "*2", want: start},
		{name: "the first rule, below the router's dynamic one", id: "*1", want: start},
		{name: "the last rule", id: "*4", want: start},
		{
			name: "a rule whose follower was deleted meanwhile lands before the next survivor",
			id:   "*2", meanwhile: func(m *orderRouter) { m.remove("*3") }, want: "dyn,a,b,d",
		},
		{
			name: "a rule all of whose followers have gone lands at the end",
			id:   "*2", meanwhile: func(m *orderRouter) { m.remove("*3"); m.remove("*4") }, want: "dyn,a,b",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := interleaved()
			cn, c := orderConn(t, m)
			deleteRule(t, cn, c, tc.id)
			if tc.meanwhile != nil {
				tc.meanwhile(m)
			}
			undoRule(t, cn, c, "undo")
			if got := m.comments(); got != tc.want {
				t.Errorf("after the undo the table is %s, want %s", got, tc.want)
			}
		})
	}
}

// TestRedoThenUndoKeepsThePosition. Redo removes the restored row again (under
// its NEW id), and the undo after it must still know where it goes: the redo
// re-records the followers from the table as it is then.
func TestRedoThenUndoKeepsThePosition(t *testing.T) {
	m := interleaved()
	cn, c := orderConn(t, m)
	deleteRule(t, cn, c, "*3")
	undoRule(t, cn, c, "undo")
	if got := m.comments(); got != "dyn,a,b,c,d" {
		t.Fatalf("after the first undo the table is %s", got)
	}
	// A rule e is written between c and d before the redo, so only a list read
	// AT the redo knows about it.
	m.mu.Lock()
	m.rows = append(m.rows[:4:4], fwRow("*50", "input", "accept", "e"), m.rows[4])
	m.mu.Unlock()
	if got := m.comments(); got != "dyn,a,b,c,e,d" {
		t.Fatalf("the setup table is %s", got)
	}
	undoRule(t, cn, c, "redo")
	if got := m.comments(); got != "dyn,a,b,e,d" {
		t.Fatalf("after the redo the table is %s, want c gone", got)
	}
	// d, the only follower the original delete recorded, goes. A list kept from
	// the delete would now put c at the end; the redo's own reading puts it
	// before e.
	m.remove("*4")
	undoRule(t, cn, c, "undo")
	if got := m.comments(); got != "dyn,a,b,c,e" {
		t.Errorf("after redo then undo the table is %s, want dyn,a,b,c,e", got)
	}
	if m.idOf("c") == "*3" {
		t.Error("the restored rule kept its old id; the fake is not exercising a re-add")
	}
}

// TestTheRestoredPositionIsConfirmed. A row that the add put somewhere other
// than before its anchor is an unknown outcome, not a success, so the history
// is dropped rather than describing a table that is not there.
func TestTheRestoredPositionIsConfirmed(t *testing.T) {
	m := interleaved()
	cn, c := orderConn(t, m)
	deleteRule(t, cn, c, "*2")
	inner := m.session(cn.srv.hub)
	// A router that accepts the place-before and appends anyway.
	cn.rsession = session.NewForTestWithExec(cn.srv.hub, "r-A", func(cmd routeros.Cmd) ([]routeros.Reply, error) {
		if cmd.Path == "/ip/firewall/filter/add" {
			kept := cmd.Args[:0:0]
			for _, a := range cmd.Args {
				if !strings.HasPrefix(a, "=place-before=") {
					kept = append(kept, a)
				}
			}
			cmd.Args = kept
		}
		return inner(cmd)
	})
	cn.resUndo(json.RawMessage(`{"resource":"fwFilter"}`))
	if got := sentEvents(c); got["res:error"] != "outcome-unknown" {
		t.Errorf("a restore that landed in the wrong place sent %v, want outcome-unknown", got)
	}
}

// TestFollowersAreRecordedOnlyForOrderedTables. Order means nothing in a DNS table,
// so its delete costs no extra read and its undo sends no place-before.
func TestFollowersAreRecordedOnlyForOrderedTables(t *testing.T) {
	if resource.DNSStatic.Ordered {
		t.Fatal("dnsStatic is ordered now; this test is measuring nothing")
	}
	cn := &conn{} // no session: any read would panic
	if got := cn.followersBeforeRemove(resource.DNSStatic, "*1"); got != nil {
		t.Errorf("an unordered table recorded followers %v", got)
	}
	order := interleaved().rows
	if got := strings.Join(followersOf(order, "*1"), ","); got != "*2,*3,*4" {
		t.Errorf("followers of *1 are %s, want *2,*3,*4 (table-wide, nearest first)", got)
	}
	if got := followersOf(order, "*9"); got != nil {
		t.Errorf("a row not in the table has followers %v", got)
	}
}
