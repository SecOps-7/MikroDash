package server

// The Apps Usage page's custom apps, categories, client filter and Unnamed
// detail (#167):
//
//	GET    /api/apps/catalogue?routerId=           every app, the rules, the categories, canEdit
//	GET    /api/apps/categories?routerId=          the categories (a shared page reads this one)
//	GET    /api/apps/clients?routerId=&period=     the clients over the last hour or a stored period
//	GET    /api/apps/live?routerId=&client=        the last hour for one client
//	GET    /api/apps/unnamed?routerId=&period=&client=&group=
//	                                               the unnamed traffic in detail: the last
//	                                               hour, or a stored period (#176)
//
// A client is a device key (collect.ClientKey: "mac:<mac>" or "ip:<address>"),
// the same on the last hour and the stored periods (#173), so a client picked
// on one tab is the same device on the others.
//	POST   /api/apps/rules/preview                 a rule judged, and what it would have named
//	POST   /api/apps/rules                         save a rule (create, or update)
//	DELETE /api/apps/rules/{id}                    delete a rule
//	POST   /api/apps/categories                    save a category
//	DELETE /api/apps/categories/{id}               delete a category
//
// ── WHO MAY DO WHAT ─────────────────────────────────────────────────────────
//
// Reading needs the Apps Usage page for the router asked about, and anything
// about one client (the client list, a client's hour or history) needs the
// Clients page instead (#173): that grant is what "may see each device's
// usage" means, and Apps Usage alone shows the network's totals. Every write,
// and the preview, needs a global administrator (the operator, #167: rules
// change what every viewer of every router sees), and is audited.
//
// ── ONE SET OF RULES, FOR EVERY ROUTER ──────────────────────────────────────
//
// The rules are the install's (internal/db/apprules.go). Each write reloads
// them into apps.Current(), which every router's collector reads at its next
// reading: a saved rule names the traffic that arrives after it, on every
// router, and nothing that came before (internal/apps/rules.go).
//
// ── THE UNNAMED DETAIL IS THE LAST HOUR ─────────────────────────────────────
//
// It is the apps collector's window, in memory (internal/collect/apps.go), so
// it needs the router's session to be running and covers the last hour only.
// No history keeps a destination. The clients' stored periods come from the
// per-client history, kept only where a router has it on (apps_history.go).

import (
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"mikrodash/internal/apps"
	"mikrodash/internal/asn"
	"mikrodash/internal/audit"
	"mikrodash/internal/collect"
	"mikrodash/internal/db"
)

// appRulesMu serialises the writes: each reads every rule, judges one against
// the rest, writes it and reloads, and two at once could each pass a check the
// other's write would have failed.
var appRulesMu sync.Mutex

func (s *Server) registerAppRules(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/apps/catalogue", s.appCatalogueGet)
	mux.HandleFunc("GET /api/apps/categories", s.appCategoriesGet)
	mux.HandleFunc("GET /api/apps/clients", s.appClientsGet)
	mux.HandleFunc("GET /api/apps/live", s.appLiveGet)
	mux.HandleFunc("GET /api/apps/unnamed", s.appUnnamedGet)
	mux.HandleFunc("POST /api/apps/rules/preview", s.appRulePreview)
	mux.HandleFunc("POST /api/apps/rules", s.appRuleSave)
	mux.HandleFunc("DELETE /api/apps/rules/{id}", s.appRuleDelete)
	mux.HandleFunc("POST /api/apps/categories", s.appCategorySave)
	mux.HandleFunc("DELETE /api/apps/categories/{id}", s.appCategoryDelete)
}

// appRuleState is every saved rule and custom category.
func (s *Server) appRuleState() ([]apps.Rule, []apps.Category, error) {
	if s.auditDB == nil {
		return nil, nil, errors.New("the database is not open")
	}
	rows, err := s.auditDB.AppRules()
	if err != nil {
		return nil, nil, err
	}
	rules := make([]apps.Rule, 0, len(rows))
	for _, row := range rows {
		var r apps.Rule
		if err := json.Unmarshal([]byte(row.Rule), &r); err != nil {
			log.Printf("[apps] rule %s is not readable, skipped: %v", row.ID, err)
			continue
		}
		r.ID = row.ID
		rules = append(rules, r)
	}
	crows, err := s.auditDB.AppCategories()
	if err != nil {
		return nil, nil, err
	}
	cats := make([]apps.Category, 0, len(crows))
	for _, c := range crows {
		cats = append(cats, apps.Category{ID: c.ID, Name: c.Name, Tone: c.Tone})
	}
	return rules, cats, nil
}

// loadAppRules makes the saved rules the catalogue every collector names
// with. At startup, and after every write.
func (s *Server) loadAppRules() {
	if s.auditDB == nil {
		return
	}
	rules, _, err := s.appRuleState()
	if err != nil {
		log.Printf("[apps] the custom apps could not be read: %v", err)
		return
	}
	apps.SetRules(rules)
}

// categorySet is every category an app may be put in.
func categorySet(cats []apps.Category) map[string]bool {
	out := map[string]bool{}
	for _, c := range apps.Default().Categories() {
		out[c] = true
	}
	for _, c := range cats {
		out[c.ID] = true
	}
	return out
}

// appRulesAdmin is the write gate: signed in, a global administrator, and the
// database open.
func (s *Server) appRulesAdmin(w http.ResponseWriter, r *http.Request) (*Session, bool) {
	sess, err := s.auth.Validate(r.Header.Get("Cookie"))
	if err != nil || sess == nil {
		writeJSONErr(w, http.StatusUnauthorized, "not signed in")
		return nil, false
	}
	if !s.isGlobalAdmin(sess) {
		writeJSONErr(w, http.StatusForbidden, "Administrator access required")
		return nil, false
	}
	if s.auditDB == nil {
		writeJSONErr(w, http.StatusServiceUnavailable, "the database is not open")
		return nil, false
	}
	return sess, true
}

// ── reading ─────────────────────────────────────────────────────────────────

// AppCatalogueApp is one app as the Manage apps tab lists it.
type AppCatalogueApp struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Color    string `json:"color"`
	Logo     string `json:"logo"`
	Dark     bool   `json:"dark"`
	Icon     string `json:"icon"`
	Custom   bool   `json:"custom"`
	// Rule is the saved rule for this app, nil when there is none.
	Rule *apps.Rule `json:"rule"`
}

// AppCategoryView is one category: a built-in one has no name or tone here
// (the page labels and colours those), a custom one has both.
type AppCategoryView struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Tone    string `json:"tone"`
	Builtin bool   `json:"builtin"`
	// Apps is how many apps are in it now.
	Apps int `json:"apps"`
}

func categoryViews(cat *apps.Catalogue, cats []apps.Category) []AppCategoryView {
	count := map[string]int{}
	for _, a := range cat.Apps() {
		count[a.Category]++
	}
	out := []AppCategoryView{}
	for _, c := range apps.Default().Categories() {
		out = append(out, AppCategoryView{ID: c, Builtin: true, Apps: count[c]})
	}
	for _, c := range cats {
		out = append(out, AppCategoryView{ID: c.ID, Name: c.Name, Tone: c.Tone, Apps: count[c.ID]})
	}
	return out
}

func (s *Server) appCatalogueGet(w http.ResponseWriter, r *http.Request) {
	sess := s.routerPageGate(w, r, "apps", r.URL.Query().Get("routerId"), "read")
	if sess == nil {
		return
	}
	rules, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	byID := map[string]*apps.Rule{}
	for i := range rules {
		byID[rules[i].ID] = &rules[i]
	}
	cat := apps.Current()
	list := make([]AppCatalogueApp, 0, len(cat.Apps()))
	for _, a := range cat.Apps() {
		list = append(list, AppCatalogueApp{ID: a.ID, Name: a.Name, Category: a.Category, Color: a.Color, Logo: a.Logo,
			Dark: a.Dark, Icon: a.Icon, Custom: a.Custom, Rule: byID[a.ID]})
	}
	writeJSON(w, map[string]any{"apps": list, "categories": categoryViews(cat, cats), "canEdit": s.isGlobalAdmin(sess)})
}

func (s *Server) appCategoriesGet(w http.ResponseWriter, r *http.Request) {
	if s.routerPageGate(w, r, "apps", r.URL.Query().Get("routerId"), "read") == nil {
		return
	}
	_, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]any{"categories": categoryViews(apps.Current(), cats)})
}

// appsCollector is a router's running apps collector, nil when its session is
// not running.
func (s *Server) appsCollector(rid string) *collect.Apps {
	if rs := s.liveSession(rid); rs != nil {
		return rs.Apps()
	}
	return nil
}

// clientParam is the client filter: "" for every client, else a device key
// (collect.ClientKey), in the form ClientKey writes it. False when it is
// neither, having answered.
func clientParam(w http.ResponseWriter, r *http.Request) (string, bool) {
	c := strings.TrimSpace(r.URL.Query().Get("client"))
	if c == "" {
		return "", true
	}
	if k, ok := clientKeyOf(c); ok {
		return k, true
	}
	writeJSONErr(w, http.StatusBadRequest, "client is a device key: mac:<MAC> or ip:<address>")
	return "", false
}

// clientKeyOf is a client parameter as collect.ClientKey writes it. Pure.
func clientKeyOf(c string) (string, bool) {
	switch {
	case strings.HasPrefix(c, "mac:"):
		if m, err := net.ParseMAC(c[4:]); err == nil && len(m) == 6 {
			return collect.ClientKey(m.String(), ""), true
		}
	case strings.HasPrefix(c, "ip:"):
		if a, err := netip.ParseAddr(c[3:]); err == nil {
			return collect.ClientKey("", a.String()), true
		}
	}
	return "", false
}

// clientsPage is the page a read answers to: Clients for one client's
// figures, Apps Usage for every client's.
func clientsPage(client string) string {
	if client != "" {
		return "clients"
	}
	return "apps"
}

func (s *Server) appLiveGet(w http.ResponseWriter, r *http.Request) {
	rid := r.URL.Query().Get("routerId")
	client, ok := clientParam(w, r)
	if !ok {
		return
	}
	if s.routerPageGate(w, r, clientsPage(client), rid, "read") == nil {
		return
	}
	var p *collect.AppUsagePayload
	if a := s.appsCollector(rid); a != nil {
		p = a.LiveFor(client)
	}
	writeJSON(w, map[string]any{"payload": p})
}

// appUnnamedGet is the Unnamed traffic in detail (#176): the last hour from
// the collector's memory, or a stored period from app_unnamed_usage, for every
// client or one, listed by destination or grouped by owner or port. Never on a
// shared link: the share handlers do not route here.
//
// ── WHICH DEVICE IS THE CLIENTS PAGE'S GRANT ────────────────────────────────
//
// A row naming a device (its key, name or MAC) is per-device data, which since
// #173 is read with the Clients page's grant on the router. One client's detail
// needs it outright; every client's, without it, is summed over the devices
// (group "dest") and names none. Grouping by owner or port names none either.
func (s *Server) appUnnamedGet(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rid := q.Get("routerId")
	client, ok := clientParam(w, r)
	if !ok {
		return
	}
	group := q.Get("group")
	if group != "" && group != "owner" && group != "port" && group != "dest" {
		writeJSONErr(w, http.StatusBadRequest, "group is dest, owner, port or nothing")
		return
	}
	sess := s.routerPageGate(w, r, clientsPage(client), rid, "read")
	if sess == nil {
		return
	}
	if group == "" && client == "" && !permitted(s.rbac.CanPage(s.userIDFor(sess.Username), "clients", "read", rid)) {
		group = "dest"
	}
	period := q.Get("period")
	var out collect.AppUnnamed
	if period == "" || period == "hour" {
		period = "hour"
		out = collect.AppUnnamed{Rows: []collect.AppUnnamedRow{}}
		if a := s.appsCollector(rid); a != nil {
			out = a.Unnamed(client)
		}
		if group != "" {
			out.Rows = groupLiveUnnamed(out.Rows, group)
			out.Total = len(out.Rows)
		}
	} else {
		var err error
		if out, err = s.storedUnnamed(rid, client, period, group); err != nil {
			writeJSONErr(w, http.StatusInternalServerError, "the unnamed traffic could not be read")
			return
		}
	}
	out.Period, out.Group = period, group
	cat := apps.Current()
	for i := range out.Rows {
		out.Rows[i].Matches = matchesNow(cat, out.Rows[i], group)
	}
	writeJSON(w, out)
}

// matchesNow is the app a row's owner or port names now (the operator's
// decision 6): the AS number and the port only, never a DNS name, as the
// catalogue and the rules stand.
func matchesNow(cat *apps.Catalogue, row collect.AppUnnamedRow, group string) string {
	if cat == nil || row.Reason == collect.UnnamedRest {
		return ""
	}
	asn, proto, port := row.ASN, row.Proto, 0
	if group != "owner" {
		port, _ = strconv.Atoi(row.Port)
	}
	if group == "port" {
		asn = 0
	}
	if m := cat.Classify(nil, asn, proto, port); m.App != nil {
		return m.App.Name
	}
	return ""
}

// groupLiveUnnamed sums the last hour's listed rows by destination (every
// client summed), by owner or by port, as the stored periods are. The rows
// were already cut to the busiest, so a grouped last hour is of those. No
// grouped row names a client.
func groupLiveUnnamed(rows []collect.AppUnnamedRow, group string) []collect.AppUnnamedRow {
	type acc struct {
		row            collect.AppUnnamedRow
		clients, dests map[string]bool
	}
	by := map[string]*acc{}
	var order []string
	for _, r := range rows {
		k := r.Proto + "/" + r.Port
		g := collect.AppUnnamedRow{Proto: r.Proto, Port: r.Port}
		switch group {
		case "dest":
			k = r.Dst + "|" + r.Proto + "|" + r.Port + "|" + r.Reason
			g = collect.AppUnnamedRow{Dst: r.Dst, Proto: r.Proto, Port: r.Port, ASN: r.ASN, Owner: r.Owner, Reason: r.Reason}
		case "owner":
			k = strconv.FormatUint(uint64(r.ASN), 10)
			g = collect.AppUnnamedRow{ASN: r.ASN, Owner: r.Owner}
		}
		a := by[k]
		if a == nil {
			a = &acc{row: g, clients: map[string]bool{}, dests: map[string]bool{}}
			by[k] = a
			order = append(order, k)
		}
		a.row.RxBytes += r.RxBytes
		a.row.TxBytes += r.TxBytes
		a.clients[r.Client] = true
		a.dests[r.Dst+"|"+r.Proto+"|"+r.Port] = true
	}
	out := make([]collect.AppUnnamedRow, 0, len(order))
	for _, k := range order {
		a := by[k]
		a.row.Clients, a.row.Dests = len(a.clients), len(a.dests)
		if group == "dest" {
			a.row.Dests = 0
		}
		out = append(out, a.row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].RxBytes+out[i].TxBytes > out[j].RxBytes+out[j].TxBytes
	})
	return out
}

// storedUnnamed is a stored period's detail: the rows in the period's window
// (the history's display-timezone buckets), busiest first, their totals read
// from the same tables as the history so they match the card, and what the
// detail covers.
func (s *Server) storedUnnamed(rid, client, period, group string) (collect.AppUnnamed, error) {
	out := collect.AppUnnamed{Rows: []collect.AppUnnamedRow{}}
	if s.auditDB == nil {
		return out, nil
	}
	loc, err := time.LoadLocation(s.displayTZ())
	if err != nil {
		loc = time.UTC
	}
	now := time.Now()
	starts := appHistoryBuckets(period, now, loc)
	to := now.UnixMilli()
	out.From, out.To = starts[0], to
	out.DailyBefore = db.AppUnnamedDailyBefore(now, loc)
	if client != "" {
		rows, err := s.auditDB.AppClientUsage(rid, client, starts[0], to)
		if err != nil {
			return out, err
		}
		h := buildClientHistory(rows, starts, to, apps.Current())
		out.RxBytes, out.TxBytes = h.UnnamedRxBytes, h.UnnamedTxBytes
	} else {
		rows, err := s.auditDB.AppUsage(rid, starts[0], to)
		if err != nil {
			return out, err
		}
		h := buildAppHistory(rows, starts, to, apps.Current())
		out.RxBytes, out.TxBytes = h.UnnamedRxBytes, h.UnnamedTxBytes
	}
	if _, out.DetailSince, err = s.auditDB.RecordingSince(rid); err != nil {
		return out, err
	}
	lines, total, restRx, restTx, err := s.auditDB.AppUnnamedDetail(db.AppUnnamedQuery{RouterID: rid, Client: client,
		From: starts[0], To: to, Group: group})
	if err != nil {
		return out, err
	}
	names, err := s.auditDB.AppClients(rid)
	if err != nil {
		return out, err
	}
	owners, _ := asn.Current()
	out.Total = total
	for _, l := range lines {
		row := collect.AppUnnamedRow{Dst: l.Dst, Proto: l.Proto, ASN: l.ASN, Reason: l.Reason, Client: l.Client,
			RxBytes: l.RxBytes, TxBytes: l.TxBytes, From: l.First, To: l.Last, Span: l.Span}
		// Port 0 is stored for a protocol without ports (ICMP): shown as
		// none, as the live hour shows it.
		if group != "owner" && l.Port != 0 {
			row.Port = strconv.Itoa(l.Port)
		}
		if group != "" {
			row.Clients, row.Dests = l.Clients, l.Dests
		}
		if group == "dest" {
			row.Dests = 0
		}
		// The owner's name is looked up now, from an address it was seen at,
		// so a newer DB-IP table names old rows too.
		if l.ASN != 0 && l.Dst != "" {
			if o, ok := owners.Owner(l.Dst); ok && o.Num == l.ASN {
				row.Owner = o.Org
			}
		}
		if group == "owner" {
			row.Dst = ""
		}
		if c, ok := names[l.Client]; ok {
			row.ClientName, row.ClientMAC = firstNonEmpty(c.Name, firstNonEmpty(c.Host, c.IP)), c.MAC
		}
		out.Rows = append(out.Rows, row)
	}
	if restRx+restTx > 0 {
		out.Partial = true
		out.Rows = append(out.Rows, collect.AppUnnamedRow{Reason: collect.UnnamedRest, Client: client,
			RxBytes: restRx, TxBytes: restTx, From: starts[0], To: to})
	}
	return out, nil
}

// ── writing ─────────────────────────────────────────────────────────────────

type appRuleBody struct {
	RouterID string    `json:"routerId"`
	Rule     apps.Rule `json:"rule"`
	// Create: a new custom app, whose id the server gives. Otherwise the rule
	// with Rule.ID is replaced; a built-in app's additions are made the first
	// time they are saved.
	Create bool `json:"create"`
}

func readAppRuleBody(w http.ResponseWriter, r *http.Request) (appRuleBody, bool) {
	var b appRuleBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&b); err != nil {
		writeJSONErr(w, http.StatusBadRequest, "invalid request")
		return b, false
	}
	if b.Create {
		b.Rule.ID = ""
		b.Rule.Builtin = false
	}
	return b, true
}

func findRule(rules []apps.Rule, id string) *apps.Rule {
	for i := range rules {
		if rules[i].ID == id {
			return &rules[i]
		}
	}
	return nil
}

func hasBlocking(cs []apps.Conflict) bool {
	for _, c := range cs {
		if c.Blocking {
			return true
		}
	}
	return false
}

// judgeRule is a rule cleaned and judged against the saved ones. The status
// is 0 when it may be saved.
func judgeRule(b appRuleBody, rules []apps.Rule, cats []apps.Category) (apps.Rule, []apps.Conflict, int, string) {
	prev := findRule(rules, b.Rule.ID)
	if !b.Create && !b.Rule.Builtin && prev == nil {
		return b.Rule, nil, http.StatusNotFound, "there is no custom app " + b.Rule.ID
	}
	if prev != nil && prev.Builtin != b.Rule.Builtin {
		return b.Rule, nil, http.StatusBadRequest, "a custom app cannot become a built-in one, or the reverse"
	}
	rule, conflicts, err := apps.Default().Check(b.Rule, rules, categorySet(cats))
	if err != nil {
		return rule, conflicts, http.StatusBadRequest, err.Error()
	}
	return rule, conflicts, 0, ""
}

func (s *Server) appRulePreview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.appRulesAdmin(w, r); !ok {
		return
	}
	b, ok := readAppRuleBody(w, r)
	if !ok {
		return
	}
	rules, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	rule, conflicts, status, msg := judgeRule(b, rules, cats)
	if status != 0 {
		writeJSONErr(w, status, msg)
		return
	}
	dests, bytes := 0, int64(0)
	if a := s.appsCollector(b.RouterID); a != nil {
		dests, bytes = a.Preview(rule)
	}
	writeJSON(w, map[string]any{"ok": true, "rule": rule, "conflicts": conflicts,
		"matches": map[string]any{"destinations": dests, "bytes": bytes}})
}

func (s *Server) appRuleSave(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.appRulesAdmin(w, r)
	if !ok {
		return
	}
	b, ok := readAppRuleBody(w, r)
	if !ok {
		return
	}
	appRulesMu.Lock()
	defer appRulesMu.Unlock()
	rules, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	rule, conflicts, status, msg := judgeRule(b, rules, cats)
	if status != 0 {
		writeJSONErr(w, status, msg)
		return
	}
	if hasBlocking(conflicts) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "conflicts": conflicts,
			"error": "another rule already claims some of this; see the conflicts"})
		return
	}
	raw, err := json.Marshal(rule)
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	prev := findRule(rules, rule.ID)
	if err := s.auditDB.PutAppRule(rule.ID, string(raw), s.userIDFor(sess.Username), time.Now().UnixMilli()); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.loadAppRules()
	ev := audit.Event{Action: "apps.rule.create", TargetType: "app-rule", TargetID: rule.ID, TargetName: rule.Name,
		After: ruleAudit(rule)}
	if prev != nil {
		ev.Action, ev.Before = "apps.rule.update", ruleAudit(*prev)
	}
	s.httpRecorder(r, sess).Record(ev)
	writeJSON(w, map[string]any{"ok": true, "rule": rule, "conflicts": conflicts})
}

// ruleAudit is a rule as the audit trail records it.
func ruleAudit(r apps.Rule) map[string]any {
	return map[string]any{"builtin": r.Builtin, "name": r.Name, "category": r.Category, "color": r.Color,
		"icon": r.Icon, "domains": r.Domains, "asns": r.ASNs, "ports": r.Ports}
}

func (s *Server) appRuleDelete(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.appRulesAdmin(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	appRulesMu.Lock()
	defer appRulesMu.Unlock()
	rules, _, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	prev := findRule(rules, id)
	if prev == nil {
		writeJSONErr(w, http.StatusNotFound, "there is no rule "+id)
		return
	}
	if err := s.auditDB.DeleteAppRule(id); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	// A custom app's stored hours become unnamed traffic: the bytes were
	// moved, and the app that named them is gone (internal/db/apprules.go).
	if !prev.Builtin {
		if err := s.auditDB.FoldAppUsage(id, apps.UnnamedID); err != nil {
			log.Printf("[apps] folding %s's history into unnamed: %v", id, err)
		}
	}
	s.loadAppRules()
	s.httpRecorder(r, sess).Record(audit.Event{Action: "apps.rule.delete", TargetType: "app-rule", TargetID: id,
		TargetName: prev.Name, Before: ruleAudit(*prev)})
	writeJSON(w, map[string]any{"ok": true})
}

func (s *Server) appCategorySave(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.appRulesAdmin(w, r)
	if !ok {
		return
	}
	var body struct {
		Category apps.Category `json:"category"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeJSONErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	appRulesMu.Lock()
	defer appRulesMu.Unlock()
	_, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	var prev *apps.Category
	for i := range cats {
		if cats[i].ID == body.Category.ID {
			prev = &cats[i]
		}
	}
	if body.Category.ID != "" && prev == nil {
		writeJSONErr(w, http.StatusNotFound, "there is no category "+body.Category.ID)
		return
	}
	c, err := apps.CheckCategory(body.Category, apps.Default().Categories(), cats)
	if err != nil {
		writeJSONErrFrom(w, http.StatusBadRequest, err)
		return
	}
	if err := s.auditDB.PutAppCategory(c.ID, c.Name, c.Tone, s.userIDFor(sess.Username), time.Now().UnixMilli()); err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	ev := audit.Event{Action: "apps.category.create", TargetType: "app-category", TargetID: c.ID, TargetName: c.Name,
		After: map[string]any{"name": c.Name, "tone": c.Tone}}
	if prev != nil {
		ev.Action, ev.Before = "apps.category.update", map[string]any{"name": prev.Name, "tone": prev.Tone}
	}
	s.httpRecorder(r, sess).Record(ev)
	writeJSON(w, map[string]any{"ok": true, "category": c})
}

func (s *Server) appCategoryDelete(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.appRulesAdmin(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	appRulesMu.Lock()
	defer appRulesMu.Unlock()
	rules, cats, err := s.appRuleState()
	if err != nil {
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	name := ""
	for _, c := range cats {
		if c.ID == id {
			name = c.Name
		}
	}
	if name == "" {
		writeJSONErr(w, http.StatusNotFound, "there is no category "+id)
		return
	}
	// A category in use is not deleted from under its apps: they are moved
	// out of it first, deliberately.
	for _, rule := range rules {
		if rule.Category == id {
			writeJSONErr(w, http.StatusConflict, "this category still holds apps; move them to another category first")
			return
		}
	}
	if err := s.auditDB.DeleteAppCategory(id); err != nil {
		if errors.Is(err, db.ErrAppRuleNotFound) {
			writeJSONErr(w, http.StatusNotFound, "there is no category "+id)
			return
		}
		writeJSONErrFrom(w, http.StatusInternalServerError, err)
		return
	}
	s.httpRecorder(r, sess).Record(audit.Event{Action: "apps.category.delete", TargetType: "app-category",
		TargetID: id, TargetName: name, Before: map[string]any{"name": name}})
	writeJSON(w, map[string]any{"ok": true})
}
