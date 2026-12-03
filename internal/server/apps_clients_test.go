package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
	"mikrodash/internal/store"
)

// totalsOf is the router totals of a take.
func totalsOf(rows []db.AppUsageRow, _ []db.AppClientUsageRow, _ []db.AppClientRow) []db.AppUsageRow {
	return rows
}

// clientMinute is one minute of two clients, the TV by MAC and an address
// with none, adding up to the router's totals.
func clientMinute(start int64) collect.AppMinute {
	return collect.AppMinute{
		Start:   start,
		Apps:    map[string]collect.AppBytes{"netflix": {Rx: 900_000, Tx: 9_000}},
		Unnamed: collect.AppBytes{Rx: 4_000},
		Clients: map[string]map[string]collect.AppBytes{
			"mac:02:00:00:00:00:0a": {"netflix": {Rx: 600_000, Tx: 6_000}},
			"ip:192.168.88.12":      {"netflix": {Rx: 300_000, Tx: 3_000}, apps.UnnamedID: {Rx: 4_000}},
		},
		Names: map[string]collect.ClientSeen{
			"mac:02:00:00:00:00:0a": {MAC: "02:00:00:00:00:0A", IP: "192.168.88.10", Name: "Lounge TV"},
			"ip:192.168.88.12":      {IP: "192.168.88.12"},
		},
	}
}

// TestPerClientRowsAddUpToTheRoutersHour (#173): with per-client history on,
// a router's client rows for an hour sum to its app_usage rows for that hour,
// app by app, unnamed included; with it off (Reporting alone), no client row
// and no name is kept; turning it off drops what was summed. Fails on the code
// before #173, whose recorder kept no client.
func TestPerClientRowsAddUpToTheRoutersHour(t *testing.T) {
	r := newAppUsageRecorder()
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	r.setReporting("r1", true)
	r.add("r1", clientMinute(h))
	if _, crows, who := r.take(); len(crows) != 0 || len(who) != 0 {
		t.Fatalf("Reporting alone kept clients: %v %v", crows, who)
	}

	r.setClients("r1", true)
	r.add("r1", clientMinute(h))
	r.add("r1", clientMinute(h+60_000))
	totals, crows, who := r.take()
	sum := map[string][2]int64{}
	for _, c := range crows {
		if c.Hour != h || c.RouterID != "r1" {
			t.Errorf("a client row out of place: %+v", c)
		}
		v := sum[c.App]
		sum[c.App] = [2]int64{v[0] + c.RxBytes, v[1] + c.TxBytes}
	}
	if len(totals) != 2 {
		t.Fatalf("totals %v, want netflix and unnamed", totals)
	}
	for _, row := range totals {
		if got := sum[row.App]; got != [2]int64{row.RxBytes, row.TxBytes} {
			t.Errorf("%s: clients sum %v, the router's hour %d/%d", row.App, got, row.RxBytes, row.TxBytes)
		}
	}
	if len(who) != 2 {
		t.Errorf("names %v, want both clients", who)
	}
	for _, c := range who {
		if c.Client == "mac:02:00:00:00:00:0a" && (c.Name != "Lounge TV" || c.LastSeen != h+60_000) {
			t.Errorf("the TV is recorded as %+v", c)
		}
	}
	if !r.recordingClients("r1") {
		t.Error("recordingClients is false with the switch on")
	}

	r.add("r1", clientMinute(h+120_000))
	r.setClients("r1", false)
	if _, crows, who := r.take(); len(crows) != 0 || len(who) != 0 {
		t.Errorf("per-client history went off and %d rows, %d names were still written", len(crows), len(who))
	}
}

// TestActiveMinutesAreABitmapOfTheHour (#173, decision 3): a client's minute
// with an app sets that minute's bit when it moved 8 KiB or more; parallel
// connections are already one figure, so they cannot add a minute; a minute
// seen twice is one bit; a quiet minute sets none; unnamed traffic has its own
// bits. Fails on the code before the rule, whose bitmaps stay zero.
func TestActiveMinutesAreABitmapOfTheHour(t *testing.T) {
	r := newAppUsageRecorder()
	r.setReporting("r1", true)
	r.setClients("r1", true)
	const h = 1_800_000_000_000 - 1_800_000_000_000%hourMs
	at := func(min int64, nf, un float64) collect.AppMinute {
		return collect.AppMinute{Start: h + min*60_000,
			Apps: map[string]collect.AppBytes{"netflix": {Rx: nf}}, Unnamed: collect.AppBytes{Rx: un},
			Clients: map[string]map[string]collect.AppBytes{"c": {"netflix": {Rx: nf}, apps.UnnamedID: {Rx: un}}}}
	}
	r.add("r1", at(0, 9000, 100))  // netflix active, unnamed quiet
	r.add("r1", at(0, 9000, 100))  // the same minute again
	r.add("r1", at(2, 100, 20000)) // netflix quiet, unnamed active
	r.add("r1", at(59, 8192, 0))   // the hour's last minute, at the threshold
	_, crows, _ := r.take()
	got := map[string]uint64{}
	for _, c := range crows {
		got[c.App] = c.Active
	}
	if got["netflix"] != 1|1<<59 {
		t.Errorf("netflix minutes %b, want minutes 0 and 59", got["netflix"])
	}
	if got[apps.UnnamedID] != 1<<2 {
		t.Errorf("unnamed minutes %b, want minute 2", got[apps.UnnamedID])
	}
}

// TestAClientParameterIsADeviceKey: the filter takes the key ClientKey
// writes, normalised, and nothing else; a bare address is refused (#173: the
// key is the same on the last hour and the stored tabs).
func TestAClientParameterIsADeviceKey(t *testing.T) {
	for in, want := range map[string]string{
		"mac:02:AA:bb:cc:dd:ee": "mac:02:aa:bb:cc:dd:ee",
		"ip:2001:DB8::10":       "ip:2001:db8::10",
		"ip:192.168.88.10":      "ip:192.168.88.10",
	} {
		if got, ok := clientKeyOf(in); !ok || got != want {
			t.Errorf("clientKeyOf(%q) = %q %v, want %q", in, got, ok, want)
		}
	}
	for _, bad := range []string{"192.168.88.10", "mac:nonsense", "ip:", "other", "mac:02:aa:bb:cc:dd:ee:ff:00"} {
		if _, ok := clientKeyOf(bad); ok {
			t.Errorf("clientKeyOf(%q) was accepted", bad)
		}
	}
}

// TestAClientsHistoryHasItsActiveTime: one client's stored period sums its
// bytes per app as the router history does, and its active time per app is
// the sum of the hours' minutes while its own total is the union per hour, so
// two apps in one minute are one minute. Unnamed (and a deleted custom app)
// has its own figure and counts in the total (decision 6).
func TestAClientsHistoryHasItsActiveTime(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 30, 0, 0, time.UTC)
	starts := appHistoryBuckets("day", now, time.UTC)
	h0 := starts[23]
	rows := []db.AppClientUsageRow{
		{App: "netflix", Hour: h0, RxBytes: 100, Active: 0b0111},
		{App: "teams", Hour: h0, RxBytes: 10, Active: 0b0110},
		{App: apps.UnnamedID, Hour: h0, RxBytes: 5, Active: 0b1000},
		{App: "u_gone", Hour: h0 - hourMs, RxBytes: 7, Active: 0b1},
		{App: "netflix", Hour: h0 - hourMs, RxBytes: 50, Active: 0b1},
	}
	h := buildClientHistory(rows, starts, now.UnixMilli(), apps.Default())
	got := map[string]int{}
	for _, a := range h.Apps {
		got[a.ID] = a.ActiveMin
	}
	if got["netflix"] != 4 || got["teams"] != 2 {
		t.Errorf("per app %v, want netflix 4, teams 2", got)
	}
	if h.ActiveMin != 5 || h.UnnamedActiveMin != 2 {
		t.Errorf("client %d min, unnamed %d min; want 5 (the union) and 2", h.ActiveMin, h.UnnamedActiveMin)
	}
	if h.UnnamedRxBytes != 12 {
		t.Errorf("unnamed bytes %d, want 12 (the deleted app's folded in)", h.UnnamedRxBytes)
	}
}

// TestTheClientsListIsByDeviceOverThePeriod: stored hours summed per client,
// named from what was last known, shares of every client's bytes, "other"
// counted in the shares but not listed, an hour outside the period left out.
func TestTheClientsListIsByDeviceOverThePeriod(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 30, 0, 0, time.UTC)
	starts := appHistoryBuckets("day", now, time.UTC)
	h := starts[23]
	got := buildAppClients([]db.AppClientHour{
		{Client: "mac:02:00:00:00:00:0a", Hour: h, RxBytes: 60, Active: 0b11},
		{Client: "mac:02:00:00:00:00:0a", Hour: h - hourMs, RxBytes: 10, TxBytes: 5, Active: 0b1},
		{Client: "ip:192.168.88.12", Hour: h, RxBytes: 20},
		{Client: collect.ClientOther, Hour: h, RxBytes: 5},
		{Client: "ip:192.168.88.99", Hour: starts[0] - hourMs, RxBytes: 1000},
	}, map[string]db.AppClientRow{"mac:02:00:00:00:00:0a": {Name: "Lounge TV", IP: "192.168.88.10", LastSeen: h}},
		starts, now.UnixMilli())
	if len(got) != 2 {
		t.Fatalf("clients %+v, want the TV and .12", got)
	}
	tv := got[0]
	if tv.Key != "mac:02:00:00:00:00:0a" || tv.Name != "Lounge TV" || tv.TotalBytes != 75 || tv.ActiveMin != 3 || tv.Share != 75 {
		t.Errorf("the TV %+v, want 75 bytes, 3 minutes, 75%% of 100", tv)
	}
	if got[1].Share != 20 {
		t.Errorf(".12's share %v, want 20 (other counts in the whole)", got[1].Share)
	}
	// Its sparkline is the period's buckets, each hour in its own: the last
	// two hours hold 15 and 60, and the line adds up to the client's total.
	if len(tv.Spark) != len(starts) || tv.Spark[22] != 15 || tv.Spark[23] != 60 {
		t.Errorf("the TV's sparkline %v, want %d buckets ending 15, 60", tv.Spark, len(starts))
	}
	var sum int64
	for _, v := range tv.Spark {
		sum += v
	}
	if sum != tv.TotalBytes {
		t.Errorf("the TV's sparkline adds up to %d, its total is %d", sum, tv.TotalBytes)
	}
}

// TestASharedPageCannotAskForOneClient (decision 7): the shared history read
// refuses a client parameter rather than answering with every client's
// figures. Fails on the code before #173, which ignored it and answered 200.
func TestASharedPageCannotAskForOneClient(t *testing.T) {
	s := gateServer(t, `{}`, appHistoryGateDDL)
	s.appUsage = newAppUsageRecorder()
	w := httptest.NewRecorder()
	s.shareAppHistory(w, url.Values{"period": {"day"}, "client": {"mac:02:00:00:00:00:0a"}}, nil, "r-A")
	if w.Code != http.StatusForbidden {
		t.Errorf("a shared read with a client answered %d: %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	s.shareAppHistory(w, url.Values{"period": {"day"}}, nil, "r-A")
	if w.Code != 200 {
		t.Errorf("a shared read without one answered %d", w.Code)
	}
}

// TestOneClientsFiguresNeedTheClientsPage (decision 7, and the Clients page
// of 2026-12-03): anything about one client - the client list, a client's
// history or its last hour - is the Clients page's grant, and an Apps Usage
// grant alone reads only every client's figures. The answer says whether the
// router is recorded per client. Fails on the code before the split, which
// served the client reads to an Apps Usage grant.
func TestOneClientsFiguresNeedTheClientsPage(t *testing.T) {
	grant := appHistoryGateDDL + `
INSERT INTO role_pages (role_id, page, access) VALUES ('role-w','clients','write'), ('role-r','clients','read');`
	appsOnly := appHistoryGateDDL + `
INSERT INTO role_pages (role_id, page, access) VALUES ('role-w','apps','write'), ('role-r','apps','read');`
	for _, c := range []struct {
		name, ddl, url string
		want           int
	}{
		{"no grant", appHistoryGateDDL, "/api/apps/history?routerId=r-A&period=week&client=mac:02:00:00:00:00:0a", 403},
		{"Apps Usage alone", appsOnly, "/api/apps/history?routerId=r-A&period=week&client=mac:02:00:00:00:00:0a", 403},
		{"Apps Usage alone, every client", appsOnly, "/api/apps/history?routerId=r-A&period=week", 200},
		{"a bare address", grant, "/api/apps/history?routerId=r-A&period=week&client=192.168.88.10", 400},
		{"granted", grant, "/api/apps/history?routerId=r-A&period=week&client=mac:02:00:00:00:00:0a", 200},
		{"clients, granted", grant, "/api/apps/clients?routerId=r-A&period=week", 200},
		{"clients, Apps Usage alone", appsOnly, "/api/apps/clients?routerId=r-A&period=week", 403},
		{"clients, no grant", appHistoryGateDDL, "/api/apps/clients?routerId=r-A&period=week", 403},
		{"live, Apps Usage alone", appsOnly, "/api/apps/live?routerId=r-A&client=mac:02:00:00:00:00:0a", 403},
		{"live, granted", grant, "/api/apps/live?routerId=r-A&client=mac:02:00:00:00:00:0a", 200},
	} {
		s := gateServer(t, `{}`, c.ddl)
		s.appUsage = newAppUsageRecorder()
		on := true
		s.declareReporting(store.Router{ID: "r-A", ReportingEnabled: &on, AppClientsEnabled: true})
		req := httptest.NewRequest("GET", c.url, nil)
		req.Header.Set("Cookie", authed)
		w := httptest.NewRecorder()
		switch {
		case strings.Contains(c.url, "/clients"):
			s.appClientsGet(w, req)
		case strings.Contains(c.url, "/live"):
			s.appLiveGet(w, req)
		default:
			s.appHistoryGet(w, req)
		}
		if w.Code != c.want {
			t.Errorf("%s: %d %s, want %d", c.name, w.Code, w.Body.String(), c.want)
			continue
		}
		// A last hour with no session running is {"payload":null}, the
		// endpoint's own answer, and says nothing about recording.
		if strings.Contains(c.url, "/live") {
			continue
		}
		if c.want == 200 && !strings.Contains(w.Body.String(), `"clientsRecording":true`) &&
			!strings.Contains(w.Body.String(), `"recording":true`) {
			t.Errorf("%s: the answer does not say per-client history is on: %s", c.name, w.Body.String())
		}
		if c.want == 200 && strings.Contains(w.Body.String(), "null") {
			t.Errorf("%s: a null in %s", c.name, w.Body.String())
		}
	}
}

// TestTheAIToolListsClientsOnlyWhereTheyAreRecorded (decision 8): with the
// router's per-client history on, a stored period lists its busiest clients
// with their active time and apps, capped; the note says what active time is.
// Off, nothing per client is listed and the note says so.
func TestTheAIToolListsClientsOnlyWhereTheyAreRecorded(t *testing.T) {
	list := make([]AppClientView, aiClientsListed+2)
	for i := range list {
		list[i] = AppClientView{Key: "ip:198.51.100." + strconv.Itoa(i), IP: "198.51.100." + strconv.Itoa(i), RxBytes: 10, ActiveMin: i}
	}
	got, more := aiClients(list, func(string) AppHistory {
		return AppHistory{Apps: []AppHistoryApp{{Name: "Netflix", RxBytes: 9, ActiveMin: 4}, {Name: "a"}, {Name: "b"}, {Name: "c"}}}
	})
	if len(got) != aiClientsListed || more != 2 {
		t.Fatalf("%d clients, %d more; want %d and 2", len(got), more, aiClientsListed)
	}
	if len(got[3].Apps) != aiClientAppsListed || got[3].Apps[0].ActiveMin != 4 || got[3].ActiveMin != 3 {
		t.Errorf("client %+v", got[3])
	}
	if !strings.Contains(clientsNote(true, true), "8 KiB") || !strings.Contains(clientsNote(false, true), "off") {
		t.Error("the notes do not say what they should")
	}
}
