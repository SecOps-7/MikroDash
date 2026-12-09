package server

// GET /api/apps/unnamed for a stored period (#176).

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
)

// unnamedAPIServer is a server whose database holds two hours of one
// router's unnamed traffic for two clients, with the detail, a rest row and
// the ledger, and the given grants.
func unnamedAPIServer(t *testing.T, grants string) *Server {
	t.Helper()
	s := gateServer(t, `{}`, appHistoryGateDDL+grants)
	h := time.Now().UnixMilli() - time.Now().UnixMilli()%hourMs - 2*hourMs
	const tv, pc = "mac:02:00:00:00:00:0a", "ip:192.168.88.12"
	if err := s.auditDB.AddAppUsage([]db.AppUsageRow{{RouterID: "r-A", App: apps.UnnamedID, Hour: h, RxBytes: 1600, TxBytes: 160}}); err != nil {
		t.Fatal(err)
	}
	if err := s.auditDB.AddAppClientUsage([]db.AppClientUsageRow{
		{RouterID: "r-A", Client: tv, App: apps.UnnamedID, Hour: h, RxBytes: 1100, TxBytes: 110, Active: 1},
		{RouterID: "r-A", Client: pc, App: apps.UnnamedID, Hour: h, RxBytes: 500, TxBytes: 50, Active: 1},
	}, []db.AppClientRow{{RouterID: "r-A", Client: tv, MAC: "02:00:00:00:00:0A", Name: "Lounge TV", LastSeen: h}}); err != nil {
		t.Fatal(err)
	}
	row := func(client, dst, proto string, port int, rx int64) db.AppUnnamedRow {
		return db.AppUnnamedRow{RouterID: "r-A", Client: client, Dst: dst, Proto: proto, Port: port, ASN: 64500,
			Reason: collect.UnnamedNoName, Span: hourMs, Start: h, RxBytes: rx, TxBytes: rx / 10}
	}
	if err := s.auditDB.AddAppUnnamed([]db.AppUnnamedRow{
		row(tv, "203.0.113.5", "udp", 3074, 600),
		row(tv, "203.0.113.6", "udp", 9000, 400),
		row(pc, "198.51.100.9", "udp", 9000, 500),
		{RouterID: "r-A", Client: tv, Reason: db.AppUnnamedRest, Span: hourMs, Start: h, RxBytes: 100, TxBytes: 10},
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.auditDB.AddRecordingHours([]db.RecordingHour{{RouterID: "r-A", Hour: h, Minutes: 1, ClientMinutes: 1}}); err != nil {
		t.Fatal(err)
	}
	return s
}

func unnamedCall(t *testing.T, s *Server, url string) (int, collect.AppUnnamed, string) {
	t.Helper()
	req := httptest.NewRequest("GET", url, nil)
	req.Header.Set("Cookie", authed)
	w := httptest.NewRecorder()
	s.appUnnamedGet(w, req)
	var out collect.AppUnnamed
	if w.Code == 200 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s: %v", url, err)
		}
	}
	return w.Code, out, w.Body.String()
}

const (
	unnamedAppsGrant    = `INSERT INTO role_pages (role_id, page, access) VALUES ('role-w','apps','write'), ('role-r','apps','read');`
	unnamedClientsGrant = `INSERT INTO role_pages (role_id, page, access) VALUES ('role-w','clients','write'), ('role-r','clients','read');`
)

// TestAStoredPeriodsUnnamedDetail: every client's rows busiest first, the
// rest row last as "rest", totals from the history tables (so they match the
// card), when the detail began, and the hint where a port now names an app.
func TestAStoredPeriodsUnnamedDetail(t *testing.T) {
	s := unnamedAPIServer(t, unnamedAppsGrant+unnamedClientsGrant)
	code, u, body := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=week")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	if strings.Contains(body, "null") {
		t.Errorf("a null in %s", body)
	}
	if u.Period != "week" || u.RxBytes != 1600 || u.TxBytes != 160 || u.DetailSince == 0 || u.DailyBefore == 0 {
		t.Errorf("period %q, totals %d/%d, detail since %d, daily before %d", u.Period, u.RxBytes, u.TxBytes, u.DetailSince, u.DailyBefore)
	}
	if len(u.Rows) != 4 || u.Total != 3 || !u.Partial {
		t.Fatalf("%d rows of %d, partial %v: %+v", len(u.Rows), u.Total, u.Partial, u.Rows)
	}
	var sum int64
	for _, r := range u.Rows {
		sum += r.RxBytes
	}
	if sum != u.RxBytes {
		t.Errorf("the rows come to %d, the total is %d", sum, u.RxBytes)
	}
	first, rest := u.Rows[0], u.Rows[3]
	if first.Dst != "203.0.113.5" || first.Port != "3074" || first.ClientName != "Lounge TV" || first.Span != hourMs || first.From == 0 {
		t.Errorf("the busiest row: %+v", first)
	}
	if rest.Reason != collect.UnnamedRest || rest.RxBytes != 100 {
		t.Errorf("the rest row: %+v", rest)
	}
	// The hint: udp/3074 names an app in the catalogue; udp/9000 does not.
	if m := apps.Current().Classify(nil, 0, "udp", 3074); m.App == nil || first.Matches != m.App.Name {
		t.Errorf("udp/3074 hint %q, the catalogue says %+v", first.Matches, m.App)
	}
	if u.Rows[1].Matches != "" || rest.Matches != "" {
		t.Errorf("a hint where nothing matches: %q, %q", u.Rows[1].Matches, rest.Matches)
	}
}

// TestAStoredICMPRowHasNoPort: a protocol without ports is stored as port 0,
// and read back as none, as the live hour shows it, not as "0". Found live.
func TestAStoredICMPRowHasNoPort(t *testing.T) {
	s := unnamedAPIServer(t, unnamedAppsGrant+unnamedClientsGrant)
	h := time.Now().Truncate(time.Hour).UnixMilli()
	if err := s.auditDB.AddAppUnnamed([]db.AppUnnamedRow{{RouterID: "r-A", Client: "ip:192.168.88.30", Dst: "203.0.113.40",
		Proto: "icmp", Reason: collect.UnnamedNoName, Span: hourMs, Start: h, RxBytes: 5000}}); err != nil {
		t.Fatal(err)
	}
	for _, g := range []string{"", "&group=dest", "&group=port"} {
		_, u, body := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=week"+g)
		found := false
		for _, r := range u.Rows {
			if r.Proto == "icmp" {
				found = true
				if r.Port != "" {
					t.Errorf("group %q: icmp read back with port %q", g, r.Port)
				}
			}
		}
		if !found {
			t.Errorf("group %q: no icmp row in %s", g, body)
		}
	}
}

// TestOneClientsUnnamedDetailNeedsTheClientsPage: with a client, the rows are
// its own and the totals its own; an Apps Usage grant alone is refused.
func TestOneClientsUnnamedDetailNeedsTheClientsPage(t *testing.T) {
	const url = "/api/apps/unnamed?routerId=r-A&period=day&client=ip:192.168.88.12"
	if code, _, _ := unnamedCall(t, unnamedAPIServer(t, unnamedAppsGrant), url); code != 403 {
		t.Errorf("an Apps Usage grant read one client's detail: %d", code)
	}
	code, u, body := unnamedCall(t, unnamedAPIServer(t, unnamedClientsGrant), url)
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	if len(u.Rows) != 1 || u.Rows[0].Client != "ip:192.168.88.12" || u.RxBytes != 500 || u.Partial {
		t.Errorf("client .12: %+v, totals %d, partial %v", u.Rows, u.RxBytes, u.Partial)
	}
	if code, _, _ := unnamedCall(t, unnamedAPIServer(t, unnamedClientsGrant), "/api/apps/unnamed?routerId=r-A&period=day&client=192.168.88.12"); code != 400 {
		t.Errorf("a bare address as the client: %d", code)
	}
}

// TestTheUnnamedDetailGroupsByOwnerAndPort (the operator's decision 5).
func TestTheUnnamedDetailGroupsByOwnerAndPort(t *testing.T) {
	s := unnamedAPIServer(t, unnamedAppsGrant)
	_, u, _ := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=month&group=port")
	if u.Group != "port" || len(u.Rows) != 3 || u.Rows[0].Port != "9000" || u.Rows[0].Dests != 2 || u.Rows[0].Clients != 2 {
		t.Errorf("by port: %+v", u.Rows)
	}
	_, u, _ = unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=month&group=owner")
	if len(u.Rows) != 2 || u.Rows[0].ASN != 64500 || u.Rows[0].Dst != "" || u.Rows[0].Dests != 3 {
		t.Errorf("by owner: %+v", u.Rows)
	}
	if code, _, _ := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=month&group=app"); code != 400 {
		t.Errorf("an unknown group: %d", code)
	}
	// The last hour, with no session running, answers empty rather than failing.
	if code, u, body := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A"); code != 200 || u.Period != "hour" || strings.Contains(body, "null") {
		t.Errorf("the last hour: %d %s", code, body)
	}
}

// groupLiveUnnamed sums the last hour's rows as the stored ones are summed.
func TestTheLastHourGroupsLikeAStoredPeriod(t *testing.T) {
	rows := []collect.AppUnnamedRow{
		{Client: "a", Dst: "203.0.113.5", Proto: "udp", Port: "9000", ASN: 1, RxBytes: 5},
		{Client: "b", Dst: "203.0.113.6", Proto: "udp", Port: "9000", ASN: 2, RxBytes: 7},
		{Client: "a", Dst: "203.0.113.5", Proto: "tcp", Port: "443", ASN: 1, RxBytes: 1},
	}
	if g := groupLiveUnnamed(rows, "port"); len(g) != 2 || g[0].Port != "9000" || g[0].RxBytes != 12 || g[0].Clients != 2 {
		t.Errorf("by port: %+v", g)
	}
	if g := groupLiveUnnamed(rows, "owner"); len(g) != 2 || g[0].ASN != 2 || g[1].Dests != 2 || g[1].Clients != 1 {
		t.Errorf("by owner: %+v", g)
	}
}

// TestWithoutTheClientsGrantNoDeviceIsNamed: an Apps Usage grant alone reads
// every client's detail summed over the devices, by destination, with no
// device's key, name or MAC; the same holds for the last hour's grouping.
// Fails on the code that listed devices to an Apps Usage grant.
func TestWithoutTheClientsGrantNoDeviceIsNamed(t *testing.T) {
	s := unnamedAPIServer(t, unnamedAppsGrant)
	code, u, body := unnamedCall(t, s, "/api/apps/unnamed?routerId=r-A&period=week")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	for _, leak := range []string{"Lounge TV", "02:00:00:00:00:0A", "mac:", "ip:192.168.88.12"} {
		if strings.Contains(body, leak) {
			t.Errorf("an Apps Usage grant was shown %q: %s", leak, body)
		}
	}
	if u.Group != "dest" || u.Total != 3 || u.RxBytes != 1600 || u.Rows[0].Clients != 1 {
		t.Errorf("group %q, %d of %d, totals %d: %+v", u.Group, len(u.Rows), u.Total, u.RxBytes, u.Rows)
	}
	// The control: with the Clients grant too, the same read names the device.
	if _, _, body := unnamedCall(t, unnamedAPIServer(t, unnamedAppsGrant+unnamedClientsGrant), "/api/apps/unnamed?routerId=r-A&period=week"); !strings.Contains(body, "Lounge TV") {
		t.Errorf("with the Clients grant the device is not named: %s", body)
	}
	if g := groupLiveUnnamed([]collect.AppUnnamedRow{
		{Client: "192.168.88.10", ClientName: "Lounge TV", ClientMAC: "02:00:00:00:00:0A", Dst: "203.0.113.5", Proto: "udp", Port: "9", RxBytes: 2},
		{Client: "192.168.88.12", Dst: "203.0.113.5", Proto: "udp", Port: "9", RxBytes: 3},
	}, "dest"); len(g) != 1 || g[0].RxBytes != 5 || g[0].Clients != 2 || g[0].Client != "" || g[0].ClientName != "" || g[0].ClientMAC != "" {
		t.Errorf("the last hour by destination: %+v", g)
	}
}
