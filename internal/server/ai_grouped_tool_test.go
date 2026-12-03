package server

import (
	"strings"
	"testing"

	"mikrodash/internal/aiprovider"
	"mikrodash/internal/hub"
	"mikrodash/internal/routeros"
	"mikrodash/internal/session"
)

// groupedToolConn is a viewer who reads every page (readerOf) on a router whose
// every command is recorded and answered by `answer`.
func groupedToolConn(t *testing.T, answer func(routeros.Cmd) []routeros.Reply) (*conn, *[]routeros.Cmd) {
	t.Helper()
	sent := &[]routeros.Cmd{}
	cn := &conn{srv: &Server{hub: hub.New()}, sess: readerOf("r-A"), routerID: "r-A"}
	cn.rsession = session.NewForTestWithExec(cn.srv.hub, "r-A", func(cmd routeros.Cmd) ([]routeros.Reply, error) {
		*sent = append(*sent, cmd)
		return answer(cmd), nil
	})
	return cn, sent
}

func callTool(name, args string) aiprovider.ToolCall {
	tc := toolCall("c1", name)
	tc.Function.Arguments = args
	return tc
}

// WITHOUT `list`, THE TOOL ANSWERS EACH LIST, from the page's summary reads:
// a count, then one field of every row, then of the dynamic and of the
// disabled rows.
func TestTheAddressListToolAnswersEachListWithoutReadingEveryField(t *testing.T) {
	cn, sent := groupedToolConn(t, func(cmd routeros.Cmd) []routeros.Reply {
		switch strings.Join(cmd.Args, " ") {
		case "=count-only=":
			return []routeros.Reply{{"ret": "100000"}}
		case "=.proplist=list":
			return []routeros.Reply{{"list": "prod_blocklist"}, {"list": "prod_blocklist"}, {"list": "Trusted IPs"}}
		case "=.proplist=list ?disabled=true":
			return []routeros.Reply{{"list": "Trusted IPs"}}
		}
		return nil
	})
	out := cn.runAITool(cn.scope(), callTool("list_addressList", `{}`))
	// The list is counted first, and each summary read is bounded by that
	// count, as the page's are (collect.TestTheGroupSummaryLimitScalesWithTheList):
	// 100,000 entries are 15 s plus 40 s.
	var reads []string
	for _, c := range *sent {
		reads = append(reads, strings.Join(c.Args, " ")+" "+c.Timeout.String())
	}
	if got, want := strings.Join(reads, " | "),
		"=count-only= 15s | =.proplist=list 55s | =.proplist=list ?dynamic=true 55s | =.proplist=list ?disabled=true 55s"; got != want {
		t.Fatalf("sent %s; want %s", got, want)
	}
	for _, want := range []string{`"name":"prod_blocklist","count":2`,
		`"name":"Trusted IPs","count":1,"dynamic":0,"disabled":1`, `"totalRows":3`, "list_addressList again"} {
		if !strings.Contains(out, want) {
			t.Errorf("the answer lacks %s: %s", want, out)
		}
	}
}

// WITH `list`, ONLY THAT LIST IS READ, filtered on the router.
func TestTheAddressListToolReadsOneListOnTheRouter(t *testing.T) {
	cn, sent := groupedToolConn(t, func(routeros.Cmd) []routeros.Reply {
		return []routeros.Reply{{".id": "*A", "list": "Trusted IPs", "address": "198.51.100.7"}}
	})
	out := cn.runAITool(cn.scope(), callTool("list_addressList", `{"list":"Trusted IPs"}`))
	if len(*sent) != 1 {
		t.Fatalf("%d commands; want one read", len(*sent))
	}
	if a := (*sent)[0].Args; len(a) == 0 || a[len(a)-1] != "?list=Trusted IPs" {
		t.Errorf("the read was %v; want it filtered by ?list=Trusted IPs", a)
	}
	if !strings.Contains(out, `"id":"*A"`) || !strings.Contains(out, "198.51.100.7") {
		t.Errorf("the list's row is not in the answer: %s", out)
	}
}

// A name longer than any list is refused without reading anything.
func TestTheAddressListToolRefusesAnAbsurdName(t *testing.T) {
	cn, sent := groupedToolConn(t, func(routeros.Cmd) []routeros.Reply { return nil })
	out := cn.runAITool(cn.scope(), callTool("list_addressList", `{"list":"`+strings.Repeat("x", aiGroupArgMax+1)+`"}`))
	if len(*sent) != 0 || !strings.Contains(out, "too long") {
		t.Errorf("sent %d commands, answered %q; want a refusal and no read", len(*sent), out)
	}
}

// The control: a list tool whose menu is not grouped still reads its menu.
func TestAnUngroupedListToolStillReadsItsMenu(t *testing.T) {
	cn, sent := groupedToolConn(t, func(routeros.Cmd) []routeros.Reply {
		return []routeros.Reply{{".id": "*1", "name": "lan", "ranges": "198.51.100.10-198.51.100.20"}}
	})
	out := cn.runAITool(cn.scope(), callTool("list_ipPool", `{}`))
	if len(*sent) != 1 || len((*sent)[0].Args) != 0 || (*sent)[0].Path != "/ip/pool/print" {
		t.Errorf("sent %v; want one unfiltered print of /ip/pool", *sent)
	}
	if !strings.Contains(out, `"id":"*1"`) {
		t.Errorf("the pool is not in the answer: %s", out)
	}
}
