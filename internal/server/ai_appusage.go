package server

// list_app_usage: the AI agent's view of the Apps Usage page (the operator,
// 2026-11-24).
//
// ── WHY IT NEEDS THE SERVER ────────────────────────────────────────────────
//
// Every other live tool reads one collector on the router's session
// (liveToolReaders). This one also reads the stored per-app history, which
// lives in the database, so its reader takes the server as well
// (liveServerReaders). One reader, one map entry; the dispatcher checks this
// map first (ai_tools.go), after the page permission like every tool.
//
// ── WHAT IT GIVES, AND WHAT IT KEEPS BACK ──────────────────────────────────
//
// The last hour from the apps collector, as the page draws it: each app's
// bytes and share, its busiest devices, and the unnamed total. Then the stored
// totals over 24 hours, 7 days and 30 days for a router with Reporting on. The
// busiest apps only, so a long tail cannot fill the model's context. No
// destinations and no DNS names: the Unnamed detail is closer to a browsing
// history than to a usage summary, and the page keeps those to itself.
//
// ── PER CLIENT, ONLY WHERE THE ROUTER RECORDS IT (#173, DECISION 8) ────────
//
// For a router whose per-client app history is on (Reporting and its own
// switch), each stored period also lists its busiest clients: name, DHCP
// hostname, address, MAC, bytes, estimated active time and their busiest
// apps. That sends per-device data to the configured model, which the AI
// Agent settings say. Behind the same two gates as the page: the router's
// switch, and the Apps Usage page permission every tool call is checked
// against. With the switch off, nothing per client is sent beyond the
// busiest devices of the last hour, as before.

import (
	"encoding/json"
	"time"

	"mikrodash/internal/aicontext"
	"mikrodash/internal/aitools"
	"mikrodash/internal/apps"
	"mikrodash/internal/collect"
	"mikrodash/internal/session"
)

// liveServerReaders are the live tools whose reader also needs the server.
// TestEveryLiveToolHasAReader holds them to the catalogue with liveToolReaders.
//
// can answers whether the asker may read a page, for a reader that returns
// data from a page other than the tool's own: Apps Usage's tool lists clients,
// which are the Clients page's data and its permission.
var liveServerReaders = map[string]func(s *Server, rs *session.Session, t aitools.Tool, can func(page string) bool) string{
	"apps": liveAppUsage,
}

// How much of each period the answer lists.
const (
	aiAppsListed  = 15
	aiAppsDevices = 3
)

type aiAppDevice struct {
	Name  string `json:"name,omitempty"`
	IP    string `json:"ip"`
	Bytes int64  `json:"bytes"`
}

type aiApp struct {
	Name     string        `json:"name"`
	Category string        `json:"category"`
	RxBytes  int64         `json:"downloadBytes"`
	TxBytes  int64         `json:"uploadBytes"`
	Total    int64         `json:"totalBytes"`
	Share    float64       `json:"sharePct"`
	Devices  int           `json:"devices,omitempty"`
	Top      []aiAppDevice `json:"busiestDevices,omitempty"`
}

type aiAppPeriod struct {
	Period       string     `json:"period"`
	From         int64      `json:"fromMs"`
	To           int64      `json:"toMs"`
	TotalBytes   int64      `json:"totalBytes"`
	UnnamedBytes int64      `json:"unnamedBytes"`
	Apps         []aiApp    `json:"apps"`
	More         int        `json:"moreApps,omitempty"`
	Clients      []aiClient `json:"clients,omitempty"`
	MoreClients  int        `json:"moreClients,omitempty"`
	Note         string     `json:"note,omitempty"`
}

// How many clients a stored period lists, and how many apps each.
const (
	aiClientsListed    = 10
	aiClientAppsListed = 3
)

type aiClientApp struct {
	Name      string `json:"name"`
	Bytes     int64  `json:"bytes"`
	ActiveMin int    `json:"activeMinutes"`
}

type aiClient struct {
	Name      string        `json:"name,omitempty"`
	Host      string        `json:"hostname,omitempty"`
	IP        string        `json:"ip,omitempty"`
	MAC       string        `json:"mac,omitempty"`
	RxBytes   int64         `json:"downloadBytes"`
	TxBytes   int64         `json:"uploadBytes"`
	Share     float64       `json:"sharePct"`
	ActiveMin int           `json:"estimatedActiveMinutes"`
	Apps      []aiClientApp `json:"busiestApps,omitempty"`
}

// aiClients is a stored period's busiest clients as the answer lists them,
// each with its busiest apps from its own history. Pure apart from appsOf.
func aiClients(list []AppClientView, appsOf func(key string) AppHistory) ([]aiClient, int) {
	out := []aiClient{}
	more := 0
	for i, c := range list {
		if i >= aiClientsListed {
			more = len(list) - aiClientsListed
			break
		}
		ac := aiClient{Name: c.Name, Host: c.Host, IP: c.IP, MAC: c.MAC, RxBytes: c.RxBytes, TxBytes: c.TxBytes,
			Share: round1(c.Share), ActiveMin: c.ActiveMin}
		if appsOf != nil {
			for j, a := range appsOf(c.Key).Apps {
				if j >= aiClientAppsListed {
					break
				}
				ac.Apps = append(ac.Apps, aiClientApp{Name: a.Name, Bytes: a.RxBytes + a.TxBytes, ActiveMin: a.ActiveMin})
			}
		}
		out = append(out, ac)
	}
	return out, more
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }

// aiLastHour is the collector's window as the answer lists it. Pure.
func aiLastHour(p *collect.AppUsagePayload) aiAppPeriod {
	out := aiAppPeriod{Period: "last hour", From: p.From, To: p.To, TotalBytes: p.RxBytes + p.TxBytes,
		UnnamedBytes: p.UnnamedBytes, Apps: []aiApp{}}
	for i, a := range p.Apps {
		if i >= aiAppsListed {
			out.More = len(p.Apps) - aiAppsListed
			break
		}
		app := aiApp{Name: a.Name, Category: a.Category, RxBytes: a.RxBytes, TxBytes: a.TxBytes,
			Total: a.TotalBytes, Share: round1(a.Share), Devices: a.Devices}
		for j, d := range p.Devices[a.ID] {
			if j >= aiAppsDevices {
				break
			}
			app.Top = append(app.Top, aiAppDevice{Name: d.Name, IP: d.IP, Bytes: d.RxBytes + d.TxBytes})
		}
		out.Apps = append(out.Apps, app)
	}
	return out
}

// aiStored is one stored period as the answer lists it. Pure.
func aiStored(label string, h AppHistory) aiAppPeriod {
	total := h.UnnamedRxBytes + h.UnnamedTxBytes
	for _, a := range h.Apps {
		total += a.RxBytes + a.TxBytes
	}
	out := aiAppPeriod{Period: label, From: h.From, To: h.To, TotalBytes: total,
		UnnamedBytes: h.UnnamedRxBytes + h.UnnamedTxBytes, Apps: []aiApp{}}
	for i, a := range h.Apps {
		if i >= aiAppsListed {
			out.More = len(h.Apps) - aiAppsListed
			break
		}
		app := aiApp{Name: a.Name, Category: a.Category, RxBytes: a.RxBytes, TxBytes: a.TxBytes,
			Total: a.RxBytes + a.TxBytes}
		if total > 0 {
			app.Share = round1(100 * float64(app.Total) / float64(total))
		}
		out.Apps = append(out.Apps, app)
	}
	return out
}

func liveAppUsage(s *Server, rs *session.Session, t aitools.Tool, can func(page string) bool) string {
	var periods []aiAppPeriod
	var hourTS int64
	if col := rs.Apps(); col != nil {
		if p := col.LiveFor(""); p != nil {
			periods = append(periods, aiLastHour(p))
			hourTS = p.TS
		}
	}
	if len(periods) == 0 {
		periods = append(periods, aiAppPeriod{Period: "last hour", Apps: []aiApp{},
			Note: "Not measured: app usage is measured while the Apps Usage page is open or the router's Reporting is on."})
	}

	recording := s.appUsage.recording(rs.RouterID)
	// PER-DEVICE FIGURES ARE THE CLIENTS PAGE'S, and need its permission: a
	// role with Apps Usage but not Clients gets app totals only.
	clientsOn := s.appUsage.recordingClients(rs.RouterID)
	allowed := can("clients")
	perClient := clientsOn && allowed
	if s.auditDB != nil {
		loc, err := time.LoadLocation(s.displayTZ())
		if err != nil {
			loc = time.UTC
		}
		now := time.Now()
		for _, pr := range [][2]string{{"day", "last 24 hours"}, {"week", "last 7 days"}, {"month", "last 30 days"}} {
			starts := appHistoryBuckets(pr[0], now, loc)
			rows, err := s.auditDB.AppUsage(rs.RouterID, starts[0], now.UnixMilli())
			if err != nil {
				continue
			}
			p := aiStored(pr[1], buildAppHistory(rows, starts, now.UnixMilli(), apps.Current()))
			if !recording {
				p.Note = "This router's Reporting is off, so its app usage is not stored; any totals are from before it was turned off."
			}
			if perClient && pr[0] != "month" {
				p.Clients, p.MoreClients = s.aiPeriodClients(rs.RouterID, starts, now.UnixMilli())
			}
			periods = append(periods, p)
		}
	}

	body, err := json.Marshal(struct {
		Tool       string        `json:"tool"`
		Menu       string        `json:"menu"`
		AgeSeconds float64       `json:"readingAgeSeconds"`
		Note       string        `json:"note"`
		Periods    []aiAppPeriod `json:"periods"`
	}{
		Tool: t.Name, Menu: "/ip/firewall/connection", AgeSeconds: ageSeconds(hourTS, time.Now()),
		Note: "Bytes, not rates. Apps are named from the router's DNS cache, then well-known ports, then " +
			"the network owner; a device using its own encrypted DNS is often unnamed." + clientsNote(clientsOn, allowed),
		Periods: periods,
	})
	if err != nil {
		return "That data could not be encoded."
	}
	// UNTRUSTED like every tool result: device names come from DHCP leases.
	return aicontext.Wrap(string(body))
}

// aiPeriodClients is one stored period's busiest clients, for a router whose
// per-client history is on.
func (s *Server) aiPeriodClients(rid string, starts []int64, to int64) ([]aiClient, int) {
	hours, err := s.auditDB.AppClientHours(rid, starts[0], to)
	if err != nil {
		return nil, 0
	}
	names, err := s.auditDB.AppClients(rid)
	if err != nil {
		return nil, 0
	}
	return aiClients(buildAppClients(hours, names, starts, to), func(key string) AppHistory {
		rows, err := s.auditDB.AppClientUsage(rid, key, starts[0], to)
		if err != nil {
			return AppHistory{}
		}
		return buildClientHistory(rows, starts, to, apps.Current())
	})
}

// clientsNote says what the per-client figures are, or why there are none.
func clientsNote(on, allowed bool) string {
	if on && !allowed {
		return " You do not have access to the Clients page, so the stored periods list no clients."
	}
	if !on {
		return " Per-client history is off for this router, so the stored periods list no clients."
	}
	return " The last 24 hours and 7 days list the busiest clients (devices, by MAC where known). " +
		"Estimated active minutes count a minute when the device moved at least 8 KiB to an app; " +
		"it is network activity, not screen time, and a device's total counts each minute once."
}
