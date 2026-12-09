package collect

// The unnamed detail a closed minute carries for the stored history (#176).

import (
	"fmt"
	"testing"

	"mikrodash/internal/apps"
)

// withinByte is two byte counts that differ by float arithmetic only.
func withinByte(a, b float64) bool { return a-b < 0.5 && b-a < 0.5 }

// unnamedOf is each client's unnamed rows summed, rest included.
func unnamedOf(rows []UnnamedBytes) map[string]AppBytes {
	out := map[string]AppBytes{}
	for _, r := range rows {
		b := out[r.Client]
		b.Rx += r.Rx
		b.Tx += r.Tx
		out[r.Client] = b
	}
	return out
}

// Every client's rows add up to its unnamed bytes in the minute, and an
// address mapped to a device is filed under the device.
func TestAMinutesUnnamedRowsAddUpPerClient(t *testing.T) {
	w := newAppsWindow()
	var closed []AppMinute
	ident := func(ip string) ClientSeen {
		if ip == "192.168.88.10" {
			return ClientSeen{MAC: "02:00:00:00:00:10"}
		}
		return ClientSeen{}
	}
	names := map[string][]string{"45.57.1.1": {"nflxvideo.net"}, "198.51.100.9": {"unknown.example"}}
	for ts := appsM; ts <= appsM+125_000; ts += 5_000 {
		c, _ := w.add(SumApps(AppsInput{Names: names, Owner: appsOwner, Cat: apps.Default(), Rates: []ConnRate{
			{Src: "192.168.88.10", Dst: "45.57.1.1", Proto: "tcp", DstPort: "443", RxMbps: 8},
			{Src: "192.168.88.10", Dst: "203.0.113.50", Proto: "udp", DstPort: "9000", RxMbps: 4},
			{Src: "192.168.88.20", Dst: "198.51.100.9", Proto: "tcp", DstPort: "8443", RxMbps: 2, TxMbps: 2},
		}}), ts, 5000, ident)
		closed = append(closed, c...)
	}
	if len(closed) < 2 {
		t.Fatalf("%d minutes closed", len(closed))
	}
	for _, m := range closed {
		if len(m.UnnamedRows) == 0 {
			t.Fatalf("minute %d carries no unnamed rows", m.Start)
		}
		got := unnamedOf(m.UnnamedRows)
		for client, by := range m.Clients {
			want := by[apps.UnnamedID]
			if !withinByte(got[client].Rx, want.Rx) || !withinByte(got[client].Tx, want.Tx) {
				t.Errorf("minute %d, %s: rows %+v, unnamed %+v", m.Start, client, got[client], want)
			}
		}
		for _, r := range m.UnnamedRows {
			if r.Client == "ip:192.168.88.10" {
				t.Errorf("an address with a MAC was filed by address: %+v", r)
			}
			if r.Dst == "45.57.1.1" {
				t.Errorf("named traffic in the unnamed rows: %+v", r)
			}
		}
	}
}

// Past the minute's cap the detail stops but the bytes do not: they are the
// client's rest row, so the rows still add up.
func TestUnnamedRowsPastTheCapBecomeTheRest(t *testing.T) {
	var rates []ConnRate
	for i := range appsUnnamedPerMinute + 50 {
		rates = append(rates, ConnRate{Src: "192.168.88.30", Dst: fmt.Sprintf("203.0.%d.%d", i/250, i%250+1),
			Proto: "udp", DstPort: "5000", RxMbps: 1})
	}
	s := SumApps(AppsInput{Rates: rates, Cat: apps.Default()})
	b := newAppsSum()
	b.addScaled(s, mbpsToBytes(1, 60), true)
	if !b.partial {
		t.Fatal("the control failed: the minute did not overflow its cap")
	}
	m := b.minute(appsM, func(string) ClientSeen { return ClientSeen{} })
	var rest *UnnamedBytes
	for i := range m.UnnamedRows {
		if m.UnnamedRows[i].Reason == UnnamedRest {
			rest = &m.UnnamedRows[i]
		}
	}
	if rest == nil || rest.Rx < 1 {
		t.Fatalf("no rest row for the %d rows past the cap", 50)
	}
	got := unnamedOf(m.UnnamedRows)["ip:192.168.88.30"]
	want := m.Clients["ip:192.168.88.30"][apps.UnnamedID]
	if !withinByte(got.Rx, want.Rx) {
		t.Errorf("rows %.1f, unnamed %.1f", got.Rx, want.Rx)
	}
}

// Without identify (per-client history off) nothing about a client leaves:
// no clients and no unnamed rows.
func TestNoUnnamedRowsWithoutPerClientHistory(t *testing.T) {
	s := SumApps(AppsInput{Cat: apps.Default(), Rates: []ConnRate{
		{Src: "192.168.88.30", Dst: "203.0.113.9", Proto: "udp", DstPort: "5000", RxMbps: 1}}})
	b := newAppsSum()
	b.addScaled(s, mbpsToBytes(1, 60), true)
	if m := b.minute(appsM, nil); m.UnnamedRows != nil || m.Clients != nil {
		t.Errorf("a minute without per-client history carries %d rows and %d clients", len(m.UnnamedRows), len(m.Clients))
	}
}

// One client's live detail (#176): its rows only, and totals that are its
// unnamed bytes, the same as its own view's.
func TestTheLiveDetailFiltersByClient(t *testing.T) {
	w := detailWindow(t)
	ts := appsM + 120_000
	all := BuildUnnamed(w, ts, nil, nil)
	one := BuildUnnamed(w, ts, nil, ipIs("192.168.88.20"))
	if len(one.Rows) == 0 || len(one.Rows) >= len(all.Rows) {
		t.Fatalf("client .20 has %d rows of %d", len(one.Rows), len(all.Rows))
	}
	for _, r := range one.Rows {
		if r.Client != "192.168.88.20" {
			t.Errorf("another client's row: %+v", r)
		}
	}
	view := BuildAppsFor(w, ts, nil, ipIs("192.168.88.20"))
	if one.RxBytes+one.TxBytes != view.UnnamedBytes || one.RxBytes+one.TxBytes >= all.RxBytes+all.TxBytes {
		t.Errorf("client .20's unnamed %d+%d, its view says %d, everyone's %d+%d",
			one.RxBytes, one.TxBytes, view.UnnamedBytes, all.RxBytes, all.TxBytes)
	}
}
