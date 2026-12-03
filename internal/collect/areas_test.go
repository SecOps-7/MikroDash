package collect

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mikrodash/internal/areas"
	"mikrodash/internal/resource"
	"mikrodash/internal/roscache"
	"mikrodash/internal/routeros"
)

// poolReader replays the captured /ip/pool reply, and counts what was asked.
type poolReader struct {
	rows  []routeros.Reply
	asked []string
	fail  error
}

func (p *poolReader) Connected() bool { return true }
func (p *poolReader) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	p.asked = append(p.asked, cmd.Path)
	if p.fail != nil {
		return nil, p.fail
	}
	return p.rows, nil
}

func loadPoolFixture(t *testing.T) *poolReader {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "fixtures", "CHR Test", "ipPool.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Exchanges []struct {
			Cmd  string           `json:"cmd"`
			Rows []routeros.Reply `json:"rows"`
		} `json:"exchanges"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Exchanges) == 0 || len(f.Exchanges[0].Rows) == 0 {
		t.Fatal("the ipPool fixture has no rows — this test would measure nothing")
	}
	return &poolReader{rows: f.Exchanges[0].Rows}
}

// TestBuildAreaRowsReplaysTheCapture.
//
// The captured reply is what a RouterOS 7.24 router returns for /ip/pool,
// including the read-only total/used/available it volunteers. The derivation must
// carry every declared field through under the FORM NAME — which is what the
// edit dialog and change_row speak — and drop what the resource does not declare.
func TestBuildAreaRowsReplaysTheCapture(t *testing.T) {
	r := loadPoolFixture(t)
	table := BuildAreaRows(resource.IPPool, "", []string{"name", "ranges", "used", "total"}, r.rows)

	if table.Resource != "ipPool" || table.Title != "IP Pool" {
		t.Errorf("table is %q titled %q", table.Resource, table.Title)
	}
	if len(table.Rows) != len(r.rows) {
		t.Fatalf("%d rows built from %d captured", len(table.Rows), len(r.rows))
	}
	first := table.Rows[0]
	if first.ID != "*1" || first.Identity != "dhcp-pool" {
		t.Errorf("row addressed by %q and identified by %q", first.ID, first.Identity)
	}
	for k, want := range map[string]string{
		"name": "dhcp-pool", "ranges": "198.51.100.50-198.51.100.254",
		"used": "0", "total": "205", "comment": "fixture capture",
	} {
		if first.Values[k] != want {
			t.Errorf("value %s = %q, want %q", k, first.Values[k], want)
		}
	}
	// A property the resource does not declare is NOT carried: the payload is
	// the form's vocabulary, not the router's.
	if _, ok := first.Values["available"]; !ok {
		t.Error("`available` is a declared display field and was dropped")
	}
	if _, ok := first.Values[".id"]; ok {
		t.Error("the raw .id was carried into the values as well as the row id")
	}
	// The second row's next-pool becomes `nextPool`: a hyphenated RouterOS
	// property under its form name.
	if got := table.Rows[1].Values["nextPool"]; got != "dhcp-pool" {
		t.Errorf("nextPool = %q, want the captured dhcp-pool", got)
	}
	// Columns are what was asked for, in order; the empty case is every
	// non-secret field.
	if strings.Join(table.Columns, ",") != "name,ranges,used,total" {
		t.Errorf("columns = %v", table.Columns)
	}
	all := BuildAreaRows(resource.IPPool, "", nil, r.rows)
	if len(all.Columns) != len(resource.IPPool.Fields) {
		t.Errorf("an unspecified column list gave %d columns for %d fields",
			len(all.Columns), len(resource.IPPool.Fields))
	}
	// EMPTY INPUT IS AN EMPTY TABLE, not a nil one: the browser is typed `T[]`.
	empty := BuildAreaRows(resource.IPPool, "", nil, nil)
	if empty.Rows == nil || len(empty.Rows) != 0 {
		t.Errorf("empty input built %v", empty.Rows)
	}
}

// TestTheAreasCollectorReadsOnlyWhatIsBeingLookedAt.
//
// The whole point of one collector for many pages: opening one generated page
// must not poll the menus of every other. With no area's room occupied it reads
// NOTHING, which is also what makes the demand rule safe to apply to it.
func TestTheAreasCollectorReadsOnlyWhatIsBeingLookedAt(t *testing.T) {
	if len(areas.All()) == 0 {
		t.Skip("no areas declared")
	}
	first := areas.All()[0]

	r := loadPoolFixture(t)
	nobody := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return false })
	nobody.Tick()
	if len(r.asked) != 0 {
		t.Errorf("with no page open the collector still read %v", r.asked)
	}

	r = loadPoolFixture(t)
	watched := NewAreas(r, Emit{}).WithOccupancy(func(room string) bool {
		return room == AreaRoomFor(first.Key)
	})
	watched.Tick()
	if len(r.asked) == 0 {
		t.Fatal("with the page open the collector read nothing")
	}
	if p := watched.Last(first.Key); p == nil || len(p.Tables) == 0 {
		t.Fatalf("no payload for the area being looked at: %+v", p)
	}

	// AND IT DOES NOT RE-READ BEFORE THE AREA IS DUE. A tick is five seconds and
	// an area's interval is its own; without this the loop would poll every
	// area's menus every tick, which is the cost this design avoids.
	asked := len(r.asked)
	watched.Tick()
	if len(r.asked) != asked {
		t.Errorf("a second tick re-read %d menu(s) before the area was due", len(r.asked)-asked)
	}
}

// TestAnUnreadableMenuIsSaidRatherThanShownEmpty. A menu this build lacks and one
// this account may not read are different sentences, and an empty table is a
// third thing entirely: "you have none of these".
func TestAnUnreadableMenuIsSaidRatherThanShownEmpty(t *testing.T) {
	if len(areas.All()) == 0 {
		t.Skip("no areas declared")
	}
	first := areas.All()[0]
	r := loadPoolFixture(t)
	r.fail = errDenied{}
	c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true })
	c.Tick()
	p := c.Last(first.Key)
	if p == nil || len(p.Tables) == 0 {
		t.Fatal("a refused read produced no payload at all")
	}
	if !p.Tables[0].Unsupported {
		t.Error("a refused read renders as an ordinary empty table")
	}
	if !p.Denied {
		t.Error("a permission refusal is not reported as one, so the page cannot say which it was")
	}
}

// TestATransientFailureKeepsTheLastRows (#97, carried over from the IP Addresses
// collector the area replaced). Three answers from one menu mean three things:
//
//	rows              the router's rows
//	a transient error  nothing learned: the last rows stay on the page
//	no such command    the router has no such package: there is nothing to show
//
// Treating the second like the third blanked every IPv6 row for a poll on any
// hiccup, and treating the third like the second would show addresses from a
// package the router no longer has.
func TestATransientFailureKeepsTheLastRows(t *testing.T) {
	// The IPv4 and IPv6 address tabs are what this pins; the area has more tabs
	// since #172 (Router Advertisements), so they are found by resource rather
	// than by counting.
	area, ok := areas.ByKey("ip-addresses")
	if !ok || len(area.Tables) < 2 || area.Tables[0].Resource != "ipAddress" || area.Tables[1].Resource != "ipv6Address" {
		t.Fatal("the IP Addresses area, with its IPv4 and IPv6 tabs first, is what this pins")
	}
	r := &menuScript{rows: map[string][]routeros.Reply{
		"/ip/address/print":   {{".id": "*1", "address": "198.51.100.1/24", "interface": "bridge"}},
		"/ipv6/address/print": {{".id": "*A", "address": "2001:db8::1/64", "interface": "bridge"}},
	}, fail: map[string]error{}}
	c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true })
	now := time.Unix(1_000_000, 0)
	c.now = func() time.Time { return now }
	v6 := func() (int, bool) {
		p := c.Last(area.Key)
		if p == nil || len(p.Tables) != len(area.Tables) {
			t.Fatalf("payload %+v: want every tab", p)
		}
		return len(p.Tables[1].Rows), p.Tables[1].Unsupported
	}

	c.Tick()
	if n, _ := v6(); n != 1 {
		t.Fatalf("first read: %d IPv6 rows, want 1", n)
	}

	r.fail["/ipv6/address/print"] = errors.New("connection reset by peer")
	now = now.Add(area.Poll)
	c.Tick()
	if n, unsupported := v6(); n != 1 || unsupported {
		t.Errorf("after a transient failure: %d IPv6 rows (unsupported %v), want the last 1 kept", n, unsupported)
	}
	// AND IT IS RE-READ AT THE NEXT TICK, not a whole interval later.
	r.fail["/ipv6/address/print"] = errors.New("no such command prefix")
	now = now.Add(areasTick)
	c.Tick()
	if n, unsupported := v6(); n != 0 || !unsupported {
		t.Errorf("after the router said the menu is not there: %d IPv6 rows (unsupported %v), want 0 and unsupported", n, unsupported)
	}
}

// TestAFirstReadThatFailsSendsNothing. With no rows to keep, a transient failure
// must not become an empty table: that reads as "you have none of these".
func TestAFirstReadThatFailsSendsNothing(t *testing.T) {
	area, ok := areas.ByKey("ip-addresses")
	if !ok {
		t.Fatal("no ip-addresses area")
	}
	r := &menuScript{rows: map[string][]routeros.Reply{}, fail: map[string]error{
		"/ip/address/print": errors.New("i/o timeout"),
	}}
	c := NewAreas(r, Emit{}).WithOccupancy(func(k string) bool { return k == AreaRoomFor(area.Key) })
	c.Tick()
	if p := c.Last(area.Key); p != nil {
		t.Errorf("a failed first read produced a payload: %+v", p)
	}
}

// TestEveryAreaReadNamesItsFields. A read with no proplist asks for every field,
// and in the shared cache that WIDENS the menu's entry for every other consumer,
// permanently (roscache widen). So every area read must name its fields: `.id`
// and every field the resource declares, never a secret — and in the one shape
// the cache can share. Measured from what a real tick sends, for every area.
func TestEveryAreaReadNamesItsFields(t *testing.T) {
	r := &cmdRecorder{}
	NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true }).Tick()
	// THE IPv6 PROBE IS NOT A TABLE READ (#172): one /ipv6/settings read per
	// connection when any area has an IPv6 table, and the rest one per resource.
	menus, probes := menuReads(r.cmds)
	want := 0
	for _, key := range areas.Resources() {
		want += tableReads(key)
	}
	if len(menus) != want || want == 0 {
		t.Fatalf("a tick over every area sent %d reads for %d declared resources' reads", len(menus), want)
	}
	if want := map[bool]int{true: 1, false: 0}[anyIPv6Table()]; probes != want {
		t.Errorf("a tick read the IPv6 setting %d times, want %d", probes, want)
	}
	for _, cmd := range menus {
		var res *resource.Resource
		for _, key := range areas.Resources() {
			if c := resource.ByKey(key); c != nil && c.Menu+"/print" == cmd.Path {
				res = c
			}
		}
		if res == nil {
			t.Errorf("%s: read by the areas collector and no area's resource", cmd.Path)
			continue
		}
		// A GROUPED TABLE'S POLL IS ITS SUMMARY, re-aimed deliberately on
		// 2026-09-18: it asks for the grouping field and nothing more, which is
		// the point. Re-aimed again for #172: the flags are counted by reads of
		// the grouping field filtered on the router to the flagged rows, not by
		// two more fields over every row (TestTheGroupSummaryReadsOneFieldPerRow).
		// Re-aimed a third time for #172 (2026-12-03): the menu is counted first,
		// and every summary read carries a bound scaled to that count
		// (TestTheGroupSummaryLimitScalesWithTheList), so none is served from the
		// menu's cache entry, which would drop the bound, and none can widen it.
		// Opening a group is the full read, and is held to every rule below by
		// TestAGroupsRowsAreTheFullReadFilteredOnTheRouter.
		if groupBy := groupByFor(res.Key); groupBy != "" {
			if len(cmd.Args) == 1 && cmd.Args[0] == "=count-only=" {
				continue
			}
			want := "=.proplist=" + res.FieldByName(groupBy).ROS
			if len(cmd.Args) == 0 || cmd.Args[0] != want {
				t.Errorf("%s: a summary read asks %v, want only %s", cmd.Path, cmd.Args, want)
			}
			if _, ok := cacheableFields(cmd); ok || cmd.Timeout < groupReadFloor {
				t.Errorf("%s %v: a summary read without its own bound (%s), so the cache would serve it at the default", cmd.Path, cmd.Args, cmd.Timeout)
			}
			continue
		}
		fields, ok := cacheableFields(cmd)
		if !ok || len(fields) == 0 {
			t.Errorf("%s %v: not a proplist read, so it widens the shared cache entry to every field", cmd.Path, cmd.Args)
			continue
		}
		asked := map[string]bool{}
		for _, f := range fields {
			asked[f] = true
		}
		if !asked[".id"] {
			t.Errorf("%s: no .id, so no row could be addressed", cmd.Path)
		}
		for _, f := range res.Fields {
			switch {
			// Re-aimed 2026-09-21: "never read" is Unread (a secret, or a
			// write-only field such as a file's contents), not the type alone.
			case f.Unread() && asked[f.ROS]:
				t.Errorf("%s asks the router for write-only %q", cmd.Path, f.ROS)
			case !f.Unread() && !asked[f.ROS]:
				t.Errorf("%s does not ask for %q, which %s declares, so its column would be blank", cmd.Path, f.ROS, res.Key)
			}
		}
		if len(fields) != len(asked) {
			t.Errorf("%s asks for a field twice: %v", cmd.Path, fields)
		}
	}
}

// cmdRecorder answers nothing and remembers every command.
type cmdRecorder struct{ cmds []routeros.Cmd }

func (c *cmdRecorder) Connected() bool { return true }
func (c *cmdRecorder) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	c.cmds = append(c.cmds, cmd)
	// The IPv6 probe is answered as a router with IPv6 on answers it, so it
	// settles after one read and every IPv6 table is read (#172).
	if cmd.Path == ipv6SettingsRead {
		return []routeros.Reply{{"disable-ipv6": "false"}}, nil
	}
	return nil, nil
}

const ipv6SettingsRead = "/ipv6/settings/print"

// menuReads are the table reads among cmds: every command but the IPv6 probe.
func menuReads(cmds []routeros.Cmd) (menus []routeros.Cmd, probes int) {
	for _, c := range cmds {
		if c.Path == ipv6SettingsRead {
			probes++
			continue
		}
		menus = append(menus, c)
	}
	return menus, probes
}

// anyIPv6Table reports whether an area declares a table the IPv6 probe gates.
func anyIPv6Table() bool {
	for _, a := range areas.All() {
		for _, t := range a.Tables {
			if t.IPv6 {
				return true
			}
		}
	}
	return false
}

// menuScript answers each menu from a table, or with that menu's error.
type menuScript struct {
	rows map[string][]routeros.Reply
	fail map[string]error
}

func (m *menuScript) Connected() bool { return true }
func (m *menuScript) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	if err := m.fail[cmd.Path]; err != nil {
		return nil, err
	}
	return m.rows[cmd.Path], nil
}

type errDenied struct{}

func (errDenied) Error() string { return "routeros: not enough permissions (9)" }

// TestTheAreaFingerprintCoversEveryRenderedField. An unchanged payload is not
// sent; a payload that differs anywhere the page draws MUST be. Each mutation
// below is a field somebody would see change on screen.
func TestTheAreaFingerprintCoversEveryRenderedField(t *testing.T) {
	base := AreaPayload{
		TS: 1, PollMs: 60000, Area: "ip-pools", Title: "IP Pools",
		Tables: []AreaTable{{Resource: "ipPool", Title: "IP Pool",
			Columns: []string{"name", "ranges"},
			Rows: []AreaRow{{ID: "*1", Identity: "dhcp-pool",
				Values: map[string]string{"name": "dhcp-pool", "ranges": "198.51.100.50-198.51.100.254"}}}}},
	}
	fp := areaFingerprint(base)

	// THE CLOCK IS NOT IN IT: a payload identical but for its timestamp must not
	// be re-sent, or the heartbeat becomes every tick.
	later := base
	later.TS = 99
	if areaFingerprint(later) != fp {
		t.Error("the timestamp moves the fingerprint, so every tick would re-send")
	}

	for name, mutate := range map[string]func(*AreaPayload){
		"a value":        func(p *AreaPayload) { p.Tables[0].Rows[0].Values["ranges"] = "198.51.100.1-198.51.100.9" },
		"an identity":    func(p *AreaPayload) { p.Tables[0].Rows[0].Identity = "renamed" },
		"a row id":       func(p *AreaPayload) { p.Tables[0].Rows[0].ID = "*7" },
		"a row going":    func(p *AreaPayload) { p.Tables[0].Rows = nil },
		"the columns":    func(p *AreaPayload) { p.Tables[0].Columns = []string{"name"} },
		"the tab title":  func(p *AreaPayload) { p.Tables[0].Title = "Pools" },
		"unsupported":    func(p *AreaPayload) { p.Tables[0].Unsupported = true },
		"IPv6 off":       func(p *AreaPayload) { p.Tables[0].IPv6Off = true },
		"denied":         func(p *AreaPayload) { p.Denied = true },
		"the area title": func(p *AreaPayload) { p.Title = "Pools" },
	} {
		// A DEEP COPY, so one mutation does not leak into the next.
		var copyOf AreaPayload
		b, _ := json.Marshal(base)
		_ = json.Unmarshal(b, &copyOf)
		mutate(&copyOf)
		if areaFingerprint(copyOf) == fp {
			t.Errorf("%s does not move the fingerprint, so the page would not be told", name)
		}
	}
}

// TestAreaRoomsFollowTheDeclarations, both ways: a room per area and no others.
// A sender and a waiter that disagree about the name is a page that stays empty.
func TestAreaRoomsFollowTheDeclarations(t *testing.T) {
	rooms := RoomsOf("areas")
	if len(rooms) != len(areas.Keys()) {
		t.Fatalf("%d rooms for %d areas", len(rooms), len(areas.Keys()))
	}
	for _, key := range areas.Keys() {
		want := AreaRoomFor(key)
		found := false
		for _, r := range rooms {
			if r == want {
				found = true
			}
		}
		if !found {
			t.Errorf("area %q has no room %q", key, want)
		}
	}
	for _, r := range rooms {
		if !strings.HasPrefix(string(r), "page-") {
			t.Errorf("room %q is not a page room", r)
		}
	}
	// The poll interval reaches the payload, so the page's staleness rule has
	// the interval the collector is actually using.
	r := loadPoolFixture(t)
	c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true })
	c.Tick()
	for _, a := range areas.All() {
		p := c.Last(a.Key)
		if p == nil {
			t.Fatalf("no payload for %q", a.Key)
		}
		if want := int(a.Poll / time.Millisecond); p.PollMs != want {
			t.Errorf("area %q reports pollMs %d, declared %d", a.Key, p.PollMs, want)
		}
	}
}

// TestEveryAreaRendersItsCapture: the generic replay, over every declared area.
//
// ── WHY GENERIC AND NOT ONE TEST PER AREA ───────────────────────────────────
//
// An area is a declaration, so the thing that can be wrong is the same for all
// of them: a column that names nothing the router returns, a row that renders
// with no identity to round-trip, a secret carried into a payload that goes to
// the browser. A test per area would be that list retyped forty times, and the
// fortieth would be the one nobody wrote.
//
// The fixture is found by the RESOURCE key, which is what
// `internal/verify`'s ledger requires each area's resource to have. A missing
// one fails there; here it fails loudly rather than skipping, because a replay
// that quietly tests nothing is the failure this whole file exists to prevent.
func TestEveryAreaRendersItsCapture(t *testing.T) {
	if len(areas.All()) == 0 {
		t.Fatal("no areas declared — this replay would measure nothing")
	}
	checked := 0
	for _, area := range areas.All() {
		for _, decl := range area.Tables {
			res := resource.ByKey(decl.Resource)
			if res == nil {
				t.Errorf("area %q names resource %q, which does not exist", area.Key, decl.Resource)
				continue
			}
			rows, from := captureFor(t, decl.Resource)
			table := BuildAreaRows(res, decl.Title, decl.Columns, rows)
			checked++

			// EVERY CAPTURED ROW IS RENDERED, except the id-less one RouterOS
			// returns for an empty menu. A SINGLETON's one row has no id either,
			// and is the whole point of the capture, so there it counts.
			want := 0
			for _, r := range rows {
				if r[".id"] != "" || res.Singleton {
					want++
				}
			}
			if len(table.Rows) != want {
				t.Errorf("%s/%s: %d rows from %d captured (%s)",
					area.Key, decl.Resource, len(table.Rows), want, from)
			}

			for _, row := range table.Rows {
				if row.ID == "" {
					t.Errorf("%s/%s: a row has no id, so it cannot be addressed", area.Key, decl.Resource)
				}
				// THE IDENTITY IS WHAT STOPS A WRITE HITTING THE WRONG ROW:
				// RouterOS reuses `*N` after a delete, so a row with no identity
				// is one an edit cannot confirm it is still looking at.
				if row.Identity == "" {
					t.Errorf("%s/%s: row %s has no identity to round-trip",
						area.Key, decl.Resource, row.ID)
				}
				for _, f := range res.Fields {
					if f.Type == resource.TypeSecret {
						if _, leaked := row.Values[f.Name]; leaked {
							t.Errorf("%s/%s: the secret field %q reached a payload the browser reads",
								area.Key, decl.Resource, f.Name)
						}
					}
				}
			}

			// EVERY DECLARED COLUMN MUST RESOLVE FOR AT LEAST ONE ROW. A column
			// naming a property no router returns is a header over a column of
			// dashes, and it renders perfectly happily.
			for _, col := range table.Columns {
				seen := false
				for _, row := range table.Rows {
					if row.Values[col] != "" {
						seen = true
						break
					}
				}
				if !seen && len(table.Rows) > 0 && !optionalColumn(res, col) {
					t.Errorf("%s/%s: column %q is empty for every captured row (%s) — either the "+
						"capture does not exercise it or the field names a property the router "+
						"does not return", area.Key, decl.Resource, col, from)
				}
			}
		}
	}
	if checked == 0 {
		t.Fatal("no area tables were replayed")
	}
	t.Logf("%d area table(s) replayed against their captures", checked)
}

// optionalColumn: a column whose emptiness is ordinary rather than suspicious.
// A comment and a clearable field are legitimately blank on a row nobody
// commented on, and requiring a capture to exercise every one of them would mean
// writing fixtures to satisfy a test rather than to record a router.
func optionalColumn(res *resource.Resource, col string) bool {
	for _, f := range res.Fields {
		if f.Name == col {
			return f.Clearable || !f.Required
		}
	}
	return false
}

// captureFor finds a resource's fixture by key, and returns its rows and where
// they came from. Fails rather than skips: `internal/verify` requires the
// fixture to exist, so a missing one here is a broken lookup, not an absence.
func captureFor(t *testing.T, key string) ([]routeros.Reply, string) {
	t.Helper()
	dirs, err := os.ReadDir(filepath.Join("..", "..", "testdata", "fixtures"))
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range dirs {
		path := filepath.Join("..", "..", "testdata", "fixtures", d.Name(), key+".json")
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var f struct {
			Exchanges []struct {
				Rows []routeros.Reply `json:"rows"`
			} `json:"exchanges"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		var rows []routeros.Reply
		for _, ex := range f.Exchanges {
			rows = append(rows, ex.Rows...)
		}
		if len(rows) == 0 {
			t.Fatalf("%s holds no rows, so replaying it proves nothing", path)
		}
		return rows, d.Name()
	}
	t.Fatalf("no fixture for resource %q under testdata/fixtures", key)
	return nil, ""
}

// TestPrimeReadsEveryAreaNobodyHasOpened is the seed every hand-built page gets
// from `primeAll` at connect, given to the generated ones.
//
// At connect no browser is in any room yet, so an occupancy-gated read reads
// NOTHING — which is what `Tick` did as the prime, and why every generated page
// opened on "Waiting…" while the hand-built ones opened with data. The prime is
// one reading per area, taken regardless of rooms; the ONGOING poll stays gated
// (TestTheAreasCollectorReadsOnlyWhatIsBeingLookedAt).
//
// Both directions: an area left unread fails the first half, and a prime that
// re-reads what it already holds — a poll, not a floor — fails the second.
func TestPrimeReadsEveryAreaNobodyHasOpened(t *testing.T) {
	if len(areas.All()) == 0 {
		t.Skip("no areas declared")
	}
	r := &cmdRecorder{}
	c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return false })
	c.Prime()
	for _, area := range areas.All() {
		if c.Last(area.Key) == nil {
			t.Errorf("area %q holds no payload after the prime, so its page opens empty", area.Key)
		}
	}
	// One print per menu table, and a grouped table's summary reads (#172).
	tables := 0
	for _, area := range areas.All() {
		for _, t := range area.Tables {
			tables += tableReads(t.Resource)
		}
	}
	menus, probes := menuReads(r.cmds)
	if len(menus) != tables {
		t.Errorf("the prime sent %d commands for %d declared tables: the documented cost is "+
			"one print per menu table", len(menus), tables)
	}
	if want := map[bool]int{true: 1, false: 0}[anyIPv6Table()]; probes != want {
		t.Errorf("the prime read the IPv6 setting %d times, want %d (once per connection)", probes, want)
	}

	// A FLOOR, NOT A POLL: a second prime reads nothing, and a prime after one
	// area has been read reads only the others.
	before := len(r.cmds)
	c.Prime()
	if len(r.cmds) != before {
		t.Errorf("a second prime re-read %d menu(s) that already had a payload", len(r.cmds)-before)
	}
	first := areas.All()[0]
	r2 := &cmdRecorder{}
	part := NewAreas(r2, Emit{}).WithOccupancy(func(room string) bool { return room == AreaRoomFor(first.Key) })
	part.Tick()
	tickMenus, _ := menuReads(r2.cmds)
	read := len(tickMenus)
	part.Prime()
	allMenus, _ := menuReads(r2.cmds)
	firstReads := 0
	for _, t := range first.Tables {
		firstReads += tableReads(t.Resource)
	}
	if got, want := len(allMenus)-read, tables-firstReads; got != want {
		t.Errorf("a prime after %q was read sent %d commands, want %d (every OTHER area once)",
			first.Key, got, want)
	}
}

// TestPrimedMeansEveryArea. The prime pass skips a target that says it already
// has something, so "has something" must mean EVERY area: reading one page must
// not stop the others being seeded.
func TestPrimedMeansEveryArea(t *testing.T) {
	if len(areas.All()) < 2 {
		t.Skip("needs two areas to tell one from all")
	}
	first := areas.All()[0]
	c := NewAreas(&cmdRecorder{}, Emit{}).WithOccupancy(func(room string) bool { return room == AreaRoomFor(first.Key) })
	if c.Primed() {
		t.Fatal("a collector that has read nothing reports itself primed")
	}
	c.Tick()
	if c.Primed() {
		t.Error("one area read reports the whole collector primed, so the prime pass skips every other area")
	}
	c.Prime()
	if !c.Primed() {
		t.Error("every area read and the collector still reports itself unprimed, so every connect re-reads them all")
	}
}

// TestNoAreaReadNamesASecret. RouterOS returns an IPsec identity's `secret` IN
// CLEAR TEXT on print (measured on the CHR, 7.24.3), so the only thing keeping it
// off the wire to the browser is that the area read never asks for it. Every
// area's read carries a proplist, and no proplist names a secret field. The floor
// is the IPsec identity itself: if it ever stops declaring a secret, this checks
// nothing and says so.
func TestNoAreaReadNamesASecret(t *testing.T) {
	secrets := 0
	for _, key := range areas.Resources() {
		res := resource.ByKey(key)
		cmd := areaReadCmd(res)
		if len(cmd.Args) != 1 || !strings.HasPrefix(cmd.Args[0], "=.proplist=") {
			t.Errorf("%s is read without a proplist: %v", key, cmd.Args)
			continue
		}
		named := map[string]bool{}
		for _, p := range strings.Split(strings.TrimPrefix(cmd.Args[0], "=.proplist="), ",") {
			named[p] = true
		}
		for _, f := range res.Fields {
			if f.Type != resource.TypeSecret {
				continue
			}
			secrets++
			if named[f.ROS] {
				t.Errorf("%s's read names the secret %s", key, f.ROS)
			}
		}
	}
	if secrets < 4 {
		t.Errorf("only %d secret fields across the areas; the IPsec identity alone declares two", secrets)
	}
}

// tableReads is how many reads one poll of a resource's table makes: one, or a
// grouped table's count and its summary reads.
func tableReads(key string) int {
	if g := groupByFor(key); g != "" {
		return 1 + len(AreaGroupCmds(resource.ByKey(key), g))
	}
	return 1
}

// groupByFor is the GroupBy a resource's area table declares, or "".
func groupByFor(key string) string {
	for _, a := range areas.All() {
		for _, t := range a.Tables {
			if t.Resource == key {
				return t.GroupBy
			}
		}
	}
	return ""
}

// TestAGroupsRowsAreTheFullReadFilteredOnTheRouter: opening a group reads every
// field a row needs, as any area read does, plus ONE query word, so the router
// returns that group and not the other tens of thousands of entries.
func TestAGroupsRowsAreTheFullReadFilteredOnTheRouter(t *testing.T) {
	res := resource.ByKey("addressList")
	cmd := AreaGroupRowsCmd(res, "list", "blocklist")
	full := areaReadCmd(res)
	if cmd.Path != full.Path || len(cmd.Args) != len(full.Args)+1 || cmd.Args[0] != full.Args[0] {
		t.Fatalf("group read %v, want the full read %v plus one query word", cmd.Args, full.Args)
	}
	if q := cmd.Args[len(cmd.Args)-1]; q != "?list=blocklist" {
		t.Errorf("the query word is %q, want ?list=blocklist", q)
	}
}

// TestBuildAreaGroupsCountsEachList, from rows shaped as the summary reads
// return them: the list of every row, the list of the dynamic rows and of the
// disabled ones, and the id-less row of an empty menu.
func TestBuildAreaGroupsCountsEachList(t *testing.T) {
	res := resource.ByKey("addressList")
	byFlag := map[string][]routeros.Reply{
		"":         {{"list": "blocklist"}, {"list": "blocklist"}, {"list": "blocklist"}, {"list": "admins"}, {}},
		"dynamic":  {{"list": "blocklist"}, {"list": "blocklist"}},
		"disabled": {{"list": "blocklist"}, {"list": "admins"}, {"list": "added-between-the-reads"}},
	}
	tb := BuildAreaGroups(res, "", []string{"list", "address"}, "list", byFlag)
	if tb.GroupBy != "list" || len(tb.Rows) != 0 {
		t.Fatalf("groupBy %q, %d rows; want list and no rows", tb.GroupBy, len(tb.Rows))
	}
	want := []AreaGroup{{"admins", 1, 0, 1}, {"blocklist", 3, 2, 1}}
	if len(tb.Groups) != 2 || tb.Groups[0] != want[0] || tb.Groups[1] != want[1] {
		t.Errorf("groups %+v, want %+v (sorted by name, the empty row and a list only a flagged read saw skipped)",
			tb.Groups, want)
	}
	if empty := BuildAreaGroups(res, "", nil, "list", nil); empty.Groups == nil || empty.Rows == nil {
		t.Error("an empty grouped table carries a nil slice; Go never sends a null array")
	}
}

// groupScript answers the address-list menus as a router holding three
// blocklist entries (two dynamic, one disabled) and one disabled admins entry
// would, by the query each read carries, and records every command.
type groupScript struct {
	sent  []routeros.Cmd
	count string // what `count-only` answers; "" leaves the floor
}

func (g *groupScript) Connected() bool { return true }
func (g *groupScript) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	g.sent = append(g.sent, cmd)
	if cmd.Path == "/ipv6/settings/print" {
		return []routeros.Reply{{"disable-ipv6": "false"}}, nil
	}
	if cmd.Path != "/ip/firewall/address-list/print" {
		return nil, nil
	}
	if len(cmd.Args) == 1 && cmd.Args[0] == "=count-only=" {
		if cmd.Ret != nil {
			*cmd.Ret = g.count
		}
		return nil, nil
	}
	type row struct {
		list         string
		dynamic, dis bool
	}
	all := []row{{"blocklist", true, false}, {"blocklist", true, true}, {"blocklist", false, false},
		{"admins", false, true}}
	args := strings.Join(cmd.Args, " ")
	var out []routeros.Reply
	for _, r := range all {
		if (strings.Contains(args, "?dynamic=true") && !r.dynamic) ||
			(strings.Contains(args, "?disabled=true") && !r.dis) {
			continue
		}
		out = append(out, routeros.Reply{"list": r.list, "dynamic": fmt.Sprint(r.dynamic),
			"disabled": fmt.Sprint(r.dis)})
	}
	return out, nil
}

// TestTheGroupSummaryReadsOneFieldPerRow. Reading `list,dynamic,disabled` for
// every one of the CHR's 33,541 entries took 15.0 s and dropped the session; one
// field for every row and one for each flag's rows took 8.7 s in all. The
// summary must be those reads, each naming only the grouping field, and must
// still count each list's entries, dynamic and disabled ones.
func TestTheGroupSummaryReadsOneFieldPerRow(t *testing.T) {
	g := &groupScript{}
	c := NewAreas(g, Emit{}).WithOccupancy(func(room string) bool { return room == AreaRoomFor("address-lists") })
	c.Tick()
	p := c.Last("address-lists")
	if p == nil {
		t.Fatal("no payload")
	}
	var v4 *AreaTable
	for i := range p.Tables {
		if p.Tables[i].Resource == "addressList" {
			v4 = &p.Tables[i]
		}
	}
	want := []AreaGroup{{"admins", 1, 0, 1}, {"blocklist", 3, 2, 1}}
	if v4 == nil || len(v4.Groups) != 2 || v4.Groups[0] != want[0] || v4.Groups[1] != want[1] {
		t.Fatalf("IPv4 groups %+v, want %+v", v4, want)
	}
	var reads []string
	for _, cmd := range g.sent {
		if cmd.Path == "/ip/firewall/address-list/print" {
			reads = append(reads, strings.Join(cmd.Args, " "))
		}
	}
	wantReads := "=count-only= | =.proplist=list | =.proplist=list ?dynamic=true | =.proplist=list ?disabled=true"
	if got := strings.Join(reads, " | "); got != wantReads {
		t.Errorf("summary reads\n  %s\nwant\n  %s", got, wantReads)
	}
	// The IPv6 table is grouped too, and read the same way.
	for _, r := range AreaGroupCmds(resource.ByKey("addressList6"), "list") {
		if a := strings.Join(r.Cmd.Args, " "); !strings.HasPrefix(a, "=.proplist=list") || strings.Contains(a, ",") {
			t.Errorf("an IPv6 summary read names more than the list: %s", a)
		}
	}
}

// TestTheGroupSummaryLimitScalesWithTheList (#172, 2026-12-03). The `list` read
// over the CHR's 33,541 entries took 7.1 s, so the fixed 15 s bound fails at
// about 70,000. The menu is counted first and every summary read is bounded by
// that count, through the cache as well as without it: a cached read would go
// to the router with the default bound and lose the scaled one.
func TestTheGroupSummaryLimitScalesWithTheList(t *testing.T) {
	if got := groupReadLimit(0); got != groupReadFloor {
		t.Errorf("an empty list is bounded at %s, want the %s floor", got, groupReadFloor)
	}
	if got := groupReadLimit(100_000); got != groupReadFloor+40*time.Second {
		t.Errorf("100,000 entries are bounded at %s, want %s", got, groupReadFloor+40*time.Second)
	}
	if got := groupReadLimit(10_000_000); got != groupReadMax {
		t.Errorf("ten million entries are bounded at %s, want the %s cap", got, groupReadMax)
	}
	for _, cached := range []bool{false, true} {
		g := &groupScript{count: "100000"}
		c := NewAreas(g, Emit{}).WithOccupancy(func(room string) bool { return room == AreaRoomFor("address-lists") })
		if cached {
			c.UseCache(roscache.New(g))
		}
		c.Tick()
		var bounds []string
		for _, cmd := range g.sent {
			if cmd.Path == "/ip/firewall/address-list/print" {
				bounds = append(bounds, fmt.Sprintf("%s %s", strings.Join(cmd.Args, " "), cmd.Timeout))
			}
		}
		want := "=count-only= 15s | =.proplist=list 55s | =.proplist=list ?dynamic=true 55s | =.proplist=list ?disabled=true 55s"
		if got := strings.Join(bounds, " | "); got != want {
			t.Errorf("cached=%v: the reads and their bounds\n  %s\nwant\n  %s", cached, got, want)
		}
	}
}

// And the fingerprint: a count that changes is a page that changes.
func TestTheAreaFingerprintCoversGroups(t *testing.T) {
	p := AreaPayload{Area: "address-lists", Tables: []AreaTable{{Resource: "addressList", GroupBy: "list",
		Groups: []AreaGroup{{"blocklist", 3, 2, 1}}}}}
	fp := areaFingerprint(p)
	p.Tables[0].Groups[0].Count = 4
	if areaFingerprint(p) == fp {
		t.Error("a group's count changed and the fingerprint did not, so the page would never hear of it")
	}
}

// countingScript is menuScript that counts the reads of each menu.
type countingScript struct {
	menuScript
	asked map[string]int
}

func (c *countingScript) Do(cmd routeros.Cmd) ([]routeros.Reply, error) {
	c.asked[cmd.Path]++
	return c.menuScript.Do(cmd)
}

// TestAnIPv6TabIsNotReadWhereIPv6IsOff (#172). An IPv6 menu answers an empty
// table, not an error, on a router with IPv6 turned off, so only
// `/ipv6/settings disable-ipv6` can tell "off" from "none yet". Where it says
// off, the IPv6 table is not read and is marked for the page to hide; the IPv4
// table beside it is read as ever, and the setting is read once per connection.
func TestAnIPv6TabIsNotReadWhereIPv6IsOff(t *testing.T) {
	area, ok := areas.ByKey("ip-addresses")
	if !ok {
		t.Fatal("the IP Addresses area is what this pins")
	}
	run := func(disabled string) (*countingScript, AreaPayload) {
		r := &countingScript{menuScript: menuScript{rows: map[string][]routeros.Reply{
			"/ip/address/print":    {{".id": "*1", "address": "198.51.100.1/24", "interface": "bridge"}},
			"/ipv6/address/print":  {{".id": "*A", "address": "2001:db8::1/64", "interface": "bridge"}},
			"/ipv6/settings/print": {{"disable-ipv6": disabled}},
		}, fail: map[string]error{}}, asked: map[string]int{}}
		c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true })
		now := time.Unix(1_000_000, 0)
		c.now = func() time.Time { return now }
		c.Tick()
		now = now.Add(area.Poll + time.Second)
		c.Tick()
		p := c.Last(area.Key)
		if p == nil {
			t.Fatal("no payload")
		}
		return r, *p
	}
	byRes := func(p AreaPayload, res string) AreaTable {
		for _, tb := range p.Tables {
			if tb.Resource == res {
				return tb
			}
		}
		t.Fatalf("no %s table", res)
		return AreaTable{}
	}

	r, p := run("true")
	if v6 := byRes(p, "ipv6Address"); !v6.IPv6Off || len(v6.Rows) != 0 {
		t.Errorf("the IPv6 tab is not marked off where IPv6 is off: %+v", v6)
	}
	if r.asked["/ipv6/address/print"] != 0 {
		t.Errorf("/ipv6/address was read %d times on a router with IPv6 off", r.asked["/ipv6/address/print"])
	}
	if v4 := byRes(p, "ipAddress"); v4.IPv6Off || len(v4.Rows) != 1 {
		t.Errorf("the IPv4 tab was affected: %+v", v4)
	}
	if n := r.asked["/ipv6/settings/print"]; n != 1 {
		t.Errorf("the IPv6 setting was read %d times over two polls, want once per connection", n)
	}

	// CONTROL: IPv6 on, the tab is read and shown.
	r, p = run("false")
	if v6 := byRes(p, "ipv6Address"); v6.IPv6Off || len(v6.Rows) != 1 {
		t.Errorf("the IPv6 tab is hidden or empty where IPv6 is on: %+v", v6)
	}
	if r.asked["/ipv6/address/print"] == 0 {
		t.Error("/ipv6/address was not read where IPv6 is on")
	}
}

// heldReader answers every read with no rows, but only once `release` is closed,
// and says on `started` that a read has begun: a router taking its time.
type heldReader struct {
	release chan struct{}
	started chan struct{}
}

func (h *heldReader) Connected() bool { return true }
func (h *heldReader) Do(routeros.Cmd) ([]routeros.Reply, error) {
	select {
	case h.started <- struct{}{}:
	default:
	}
	<-h.release
	return nil, nil
}

// TestARefreshAfterAWriteDoesNotWaitForTheRead (#172). The write path refreshes
// the area BEFORE it answers `res:ok`, and the browser closes the Add dialog on
// that answer. Read inline, the answer waited for the whole area: on the CHR the
// Address Lists area re-reads 33,541 IPv4 entries, and an IPv6 entry's dialog
// stayed open for ten seconds after the router had stored the row
// (2026-12-02). RefreshNow must return while the read is still in flight, and
// the read must still happen.
func TestARefreshAfterAWriteDoesNotWaitForTheRead(t *testing.T) {
	if _, ok := areas.ByKey("address-lists"); !ok {
		t.Fatal("the Address Lists area is what this pins")
	}
	r := &heldReader{release: make(chan struct{}), started: make(chan struct{}, 1)}
	defer close(r.release)
	c := NewAreas(r, Emit{}).WithOccupancy(func(string) bool { return true })

	returned := make(chan struct{})
	go func() {
		c.RefreshNow("address-lists")
		close(returned)
	}()
	select {
	case <-returned:
	case <-time.After(2 * time.Second):
		t.Fatal("RefreshNow waited for the router's answer, so the write's res:ok waits for the whole area")
	}
	select {
	case <-r.started:
	case <-time.After(2 * time.Second):
		t.Fatal("RefreshNow returned without reading the area at all")
	}
}
