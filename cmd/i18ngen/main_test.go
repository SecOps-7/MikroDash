package main

import (
	"strings"
	"testing"

	"mikrodash/internal/alert"
	"mikrodash/internal/areas"
	"mikrodash/internal/dashcards"
	"mikrodash/internal/pages"
	"mikrodash/internal/resource"
	"mikrodash/internal/secscan"
)

// declared counts the non-empty strings the sources declare, written out
// separately from Collect so the two cannot share a mistake.
func declared(t *testing.T) int {
	n := 0
	add := func(s string) {
		if s != "" {
			n++
		}
	}
	for _, p := range pages.All {
		add(p.Title)
	}
	for _, r := range resource.All() {
		add(r.Label)
		add(r.Title)
		for _, a := range r.Actions {
			add(a.Label)
		}
		seen := map[string]bool{}
		for _, f := range r.Fields {
			if seen[f.Name] {
				continue // a field declared twice under one name is one key
			}
			seen[f.Name] = true
			add(f.Label)
			add(f.Help)
			add(f.Placeholder)
		}
	}
	for _, a := range areas.All() {
		n += len(a.Tables) + len(a.Panels)
	}
	// Form tabs and suggestion names: distinct per resource (by slug).
	for _, r := range resource.All() {
		tabs, sugg := map[string]bool{}, map[string]bool{}
		for _, f := range r.Fields {
			if f.Tab != "" {
				tabs[slug(f.Tab)] = true
			}
			if f.OptionsFrom != nil {
				for v := range f.OptionsFrom.Labels {
					sugg[f.Name+"/"+slug(v)] = true
				}
			}
		}
		n += len(tabs) + len(sugg)
	}
	cats := map[string]bool{}
	for _, c := range secscan.Checks {
		cats[slug(c.Category)] = true
	}
	n += len(cats)
	for _, c := range dashcards.All {
		add(c.Label)
	}
	for _, c := range secscan.Checks {
		add(c.Title)
		add(c.Why)
		add(c.Fix)
	}
	return n
}

func TestEveryDeclaredStringHasAKey(t *testing.T) {
	flat, err := Collect()
	if err != nil {
		t.Fatal(err)
	}

	// A real resource and a real field: the label is the field's own.
	r := resource.ByKey("dnsStatic")
	if r == nil {
		t.Fatal("dnsStatic is gone; pick another resource")
	}
	f := r.FieldByName("forwardTo")
	if f == nil {
		t.Fatal("dnsStatic.forwardTo is gone; pick another field")
	}
	if got := flat["res.dnsStatic.field.forwardTo.label"]; got != f.Label {
		t.Errorf("field label key = %q, want %q", got, f.Label)
	}
	if got := flat["res.dnsStatic.field.forwardTo.help"]; got != f.Help {
		t.Errorf("field help key = %q, want %q", got, f.Help)
	}

	// The keys the nav already asks for (Task 6) are generated.
	if flat["page.dashboard.title"] != "Dashboard" {
		t.Errorf("page.dashboard.title = %q", flat["page.dashboard.title"])
	}

	// Every declared string has one key: the counts, per source summed. The
	// extra keys are the alert and template sources, counted by their own prefix.
	counted := 0
	for k := range flat {
		if !strings.HasPrefix(k, "alert.") && !strings.HasPrefix(k, "tpl.") {
			counted++
		}
	}
	if want := declared(t); counted != want {
		t.Errorf("resource, page, area, card and scan keys = %d, declared strings = %d", counted, want)
	}

	for k, v := range flat {
		if strings.Contains(v, "{{") {
			t.Errorf("%s holds a placeholder: %q", k, v)
		}
	}
}

// The area tabs and the page list name the same page, so the nav and the page
// header cannot disagree between the two.
func TestAnAreaTitleIsItsPageTitle(t *testing.T) {
	for _, a := range areas.All() {
		var title string
		for _, p := range pages.All {
			if p.Key == a.Key {
				title = p.Title
			}
		}
		if title != a.Title {
			t.Errorf("area %s is titled %q, its page %q", a.Key, a.Title, title)
		}
	}
}

func TestRenderRefusesAKeyThatIsAlsoAParent(t *testing.T) {
	if _, err := Render(map[string]string{"a.b": "x", "a.b.c": "y"}); err == nil {
		t.Error("a.b and a.b.c were nested without complaint")
	}
	out, err := Render(map[string]string{"b.y": "2", "a.x": "1"})
	if err != nil {
		t.Fatal(err)
	}
	want := "{\n  \"a\": {\n    \"x\": \"1\"\n  },\n  \"b\": {\n    \"y\": \"2\"\n  }\n}\n"
	if string(out) != want {
		t.Errorf("got %q", out)
	}
}

// The bell names an alert with alert.LabelFor and the report with
// reports.LabelFor. The browser translates both under alert.<type>.name, which
// is only honest while the two agree in English.
func TestTheBellAndTheReportNameAnAlertAlike(t *testing.T) {
	flat, err := Collect()
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for k, v := range flat {
		if !strings.HasPrefix(k, "alert.") || !strings.HasSuffix(k, ".name") {
			continue
		}
		n++
		typ := strings.TrimSuffix(strings.TrimPrefix(k, "alert."), ".name")
		if got := alert.LabelFor(typ); got != v {
			t.Errorf("%s: the bell says %q, the report %q", typ, got, v)
		}
	}
	if n == 0 {
		t.Error("no alert names were generated")
	}
}

// The browser builds the same segment (web/src/i18n.ts keySlug); web/test pins
// the same table.
func TestSlug(t *testing.T) {
	for in, want := range map[string]string{
		"General": "general", "Time Limits": "time-limits", "1.1.1.1": "1-1-1-1",
		"2606:4700::1111": "2606-4700-1111", "Management access": "management-access", "  a--b ": "a-b", "": "",
	} {
		if got := slug(in); got != want {
			t.Errorf("slug(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNewSourcesAreKeyed(t *testing.T) {
	flat, err := Collect()
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"res.fwFilter.tab.general", "scan.category.management-access", "tpl.server.var.mgmt_src"} {
		if flat[k] == "" {
			t.Errorf("no key %s", k)
		}
	}
	for k := range flat {
		if strings.HasSuffix(k, ".category") && strings.HasPrefix(k, "tpl.") {
			t.Errorf("%s: nothing reads a template's category string", k)
		}
	}
}
