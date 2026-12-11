package collect

// A NAME THE ROUTER DOES NOT HAVE STAYS OUT OF THE STREAM (issue #179).
//
// The chart's stream is one `monitor-traffic` naming every interface, and
// RouterOS refuses the whole command when one does not exist. A router whose
// WAN was left at the default `ether1` after ether1 was renamed lost its chart
// for every interface, and restarted the refused stream every ten seconds.

import (
	"strings"
	"sync"
	"testing"

	"mikrodash/internal/hub"
	"mikrodash/internal/roscache"
	"mikrodash/internal/routeros"
)

func lastInterfaceArg(t *testing.T, r *cmdReader) string {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.cmds) == 0 {
		t.Fatal("no stream was opened")
	}
	for _, a := range r.cmds[len(r.cmds)-1].Args {
		if strings.HasPrefix(a, "=interface=") {
			return strings.TrimPrefix(a, "=interface=")
		}
	}
	t.Fatal("the stream names no interface")
	return ""
}

func TestAMissingWanDoesNotStopTheOtherInterfaces(t *testing.T) {
	r := &cmdReader{}
	tr := NewTraffic(r, hub.Relay{}, "ether1", 1)
	tr.UseCache(roscache.New(r))
	var mu sync.Mutex
	have := []string{"ether1-WAN", "ether2"}
	tr.UseInterfaces("hAP ax S", func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), have...)
	})

	tr.Watch("ether2")
	if got := lastInterfaceArg(t, r); got != "ether2" {
		t.Fatalf("the stream names %q, want only ether2: the router has no ether1", got)
	}

	// The interface appears (the WAN setting was right after all, or ether1 was
	// renamed back). The next watchdog tick puts it in the stream.
	mu.Lock()
	have = append(have, "ether1")
	mu.Unlock()
	tr.watchdogTick()
	if got := lastInterfaceArg(t, r); got != "ether1,ether2" {
		t.Errorf("after ether1 appeared the stream names %q, want ether1,ether2", got)
	}
}

// Before the router's interfaces are known nothing is left out: unknown is not
// the same as none, and dropping everything would leave the chart empty until
// the first interface read.
func TestUnknownInterfacesFilterNothing(t *testing.T) {
	r := &cmdReader{}
	tr := NewTraffic(r, hub.Relay{}, "ether1", 1)
	tr.UseCache(roscache.New(r))
	tr.UseInterfaces("test", func() []string { return nil })
	tr.SetRecorded([]string{"ether3"})
	if got := lastInterfaceArg(t, r); got != "ether1,ether3" {
		t.Errorf("the stream names %q, want ether1,ether3", got)
	}
}

// A renamed interface is still known by its default name, which RouterOS
// accepts (CHR Test, 7.25.1: `=interface=ether1` streams the interface renamed
// to ether1-WAN). Knowing only current names would drop a WAN left at ether1.
func TestARenamedInterfaceIsKnownByItsDefaultName(t *testing.T) {
	s := &IfStatus{ifRows: []routeros.Reply{
		{"name": "ether1-WAN", "default-name": "ether1"},
		{"name": "bridge"},
	}}
	r := &cmdReader{}
	tr := NewTraffic(r, hub.Relay{}, "ether1", 1)
	tr.UseCache(roscache.New(r))
	tr.UseInterfaces("test", s.KnownNames)
	tr.Watch("bridge")
	if got := lastInterfaceArg(t, r); got != "bridge,ether1" {
		t.Errorf("the stream names %q, want bridge,ether1", got)
	}
}

// A name with a comma in it is quoted, because RouterOS splits the list at
// every comma and refuses the whole command otherwise (CHR Test, 7.25.1:
// `internal,"zz,comma"` streams both), and the merge reads it back whole.
func TestACommaInANameIsQuotedAndReadBack(t *testing.T) {
	cmd := monitorTrafficCmd([]string{"internal", "LAN,1"}, 1)
	if got := cmd.Args[0]; got != `=interface="LAN,1",internal` {
		t.Errorf("interface arg = %q, want the comma name quoted", got)
	}
	merged := mergeMonitorTraffic([]routeros.Cmd{cmd, monitorTrafficCmd([]string{"ether2"}, 5)})
	if got := merged.Args[0]; got != `=interface="LAN,1",ether2,internal` {
		t.Errorf("merged interface arg = %q, want three names, the comma one whole", got)
	}
}
