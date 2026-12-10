// i18ngen writes web/locales/en-go.json: the English source for every string
// the Go side declares and the browser shows.
//
// ── WHY A GENERATOR ─────────────────────────────────────────────────────────
//
// Resource field labels, area tabs, dashboard card names, security-scan
// findings, alert types and template names are constants in Go. The server
// keeps sending them in English together with what identifies them (resource
// key, field name, check id), so no payload changes. The browser looks the
// string up under the key written here and shows the English it was sent when
// a language has no entry: `tGo(key, english)`.
//
// Generated rather than typed, because a label changed in Go and not here would
// leave every translator working from text the app no longer says. `-check`
// runs in tools/verify.sh through tools/gencheck.sh.
//
// ── THE RULE ────────────────────────────────────────────────────────────────
//
// A Go string that is a CONSTANT is declared text and is translated. One built
// at request time (a finding's detail, an alert's message) is server-composed
// and stays English. Values in a field's `options` are RouterOS values, never
// extracted.
//
// ── THE KEYS ────────────────────────────────────────────────────────────────
//
//	page.<pageKey>.title                          internal/pages
//	res.<resKey>.label | .title                   internal/resource
//	res.<resKey>.action.<actionKey>               internal/resource
//	res.<resKey>.field.<name>.label|help|placeholder
//	res.<resKey>.tab.<slug(tab)>                  a form's tab names
//	res.<resKey>.field.<name>.suggest.<slug(value)>  the name beside a suggested value
//	area.<pageKey>.tab.<resKey or panelKey>       internal/areas
//	card.<cardId>.title                           internal/dashcards
//	scan.<checkId>.title|why|fix                  internal/secscan
//	scan.category.<slug(category)>                a check's category
//	tpl.<cannedId>.var.<name>                     a canned template's setting labels
//	tpl.server.var.<name>                         the settings MikroDash fills itself
//	alert.<type>.label|desc                       internal/alert
//	alert.<type>.name                             the report and bell name for a stored type
//	tpl.<cannedId>.name|description               internal/cfgtpl
//
// A slug is the text lower-cased with every run of characters outside a-z0-9
// turned into one hyphen, so a tab ("Time Limits") or a suggested value
// ("1.1.1.1") is one key segment and not a path. web/src/i18n.ts keySlug is the
// same function; both are pinned to one table of cases.
//
// The file is nested on the dots, like web/locales/en.json, because that is the
// shape i18next reads; a check id that itself holds a dot (`mgmt.discovery`)
// simply nests one level deeper.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"

	"mikrodash/internal/alert"
	"mikrodash/internal/areas"
	"mikrodash/internal/cfgtpl"
	"mikrodash/internal/dashcards"
	"mikrodash/internal/pages"
	"mikrodash/internal/reports"
	"mikrodash/internal/resource"
	"mikrodash/internal/secscan"
)

const outRel = "web/locales/en-go.json"

func main() {
	out := flag.String("out", outRel, "file to write")
	check := flag.Bool("check", false, "fail if the committed file is stale instead of writing it")
	flag.Parse()

	flat, err := Collect()
	if err != nil {
		fmt.Fprintln(os.Stderr, "i18ngen:", err)
		os.Exit(1)
	}
	body, err := Render(flat)
	if err != nil {
		fmt.Fprintln(os.Stderr, "i18ngen:", err)
		os.Exit(1)
	}

	if *check {
		have, err := os.ReadFile(*out)
		if err != nil {
			fmt.Fprintf(os.Stderr, "i18ngen: %s is missing; run `go run ./cmd/i18ngen`\n", *out)
			os.Exit(1)
		}
		if !bytes.Equal(have, body) {
			fmt.Fprintf(os.Stderr, "i18ngen: %s is STALE - a Go-declared string changed and the catalog was not "+
				"regenerated.\nRun: go run ./cmd/i18ngen\n", *out)
			os.Exit(1)
		}
		fmt.Printf("i18ngen: %s is current (%d strings)\n", *out, len(flat))
		return
	}
	if err := os.WriteFile(*out, body, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "i18ngen:", err)
		os.Exit(1)
	}
	fmt.Printf("i18ngen: wrote %s - %d strings\n", *out, len(flat))
}

// Collect is every declared string by its dotted key. An empty string is not
// declared text and is skipped.
func Collect() (map[string]string, error) {
	flat := map[string]string{}
	var errs []error
	put := func(key, value string) {
		if value == "" {
			return
		}
		// A resource may declare a field twice under one name (a create-only
		// input and a display copy, as certificate's keySize is). The same text
		// is one string; different text under one key would lose one of them.
		if have, dup := flat[key]; dup {
			if have != value {
				errs = append(errs, fmt.Errorf("key %s is declared twice: %q and %q", key, have, value))
			}
			return
		}
		if strings.Contains(value, "{{") {
			errs = append(errs, fmt.Errorf("%s: %q holds {{, which i18next would read as a placeholder", key, value))
		}
		flat[key] = value
	}

	for _, p := range pages.All {
		put("page."+p.Key+".title", p.Title)
	}

	for _, r := range resource.All() {
		base := "res." + r.Key
		put(base+".label", r.Label)
		put(base+".title", r.Title)
		for _, a := range r.Actions {
			put(base+".action."+a.Key, a.Label)
		}
		for _, f := range r.Fields {
			fb := base + ".field." + f.Name
			put(fb+".label", f.Label)
			put(fb+".help", f.Help)
			put(fb+".placeholder", f.Placeholder)
			put(base+".tab."+slug(f.Tab), f.Tab)
			if f.OptionsFrom != nil {
				// The values are RouterOS's and stay as they are; only the name
				// shown beside one is declared text.
				for v, name := range f.OptionsFrom.Labels {
					put(fb+".suggest."+slug(v), name)
				}
			}
		}
	}

	for _, a := range areas.All() {
		for _, t := range a.Tables {
			title := t.Title
			if title == "" {
				if r := resource.ByKey(t.Resource); r != nil {
					title = r.Label
				}
			}
			put("area."+a.Key+".tab."+t.Resource, title)
		}
		for _, p := range a.Panels {
			put("area."+a.Key+".tab."+p.Key, p.Title)
		}
	}

	for _, c := range dashcards.All {
		put("card."+c.ID+".title", c.Label)
	}

	for _, c := range secscan.Checks {
		put("scan."+c.ID+".title", c.Title)
		put("scan."+c.ID+".why", c.Why)
		put("scan."+c.ID+".fix", c.Fix)
		put("scan.category."+slug(c.Category), c.Category)
	}

	// The report and the bell name a stored alert type with LabelFor, which is
	// a function of the key alone: so the name is as constant as a label is.
	named := map[string]bool{}
	for _, t := range alert.Types() {
		put("alert."+t.Key+".label", t.Label)
		put("alert."+t.Key+".desc", t.Desc)
		if !t.Backup && !t.Security {
			named[t.Key] = true
		}
	}
	for _, k := range reports.LabelOverrideKeys() {
		named[k] = true
	}
	for k := range named {
		put("alert."+k+".name", reports.LabelFor(k))
	}

	for _, c := range cfgtpl.CannedTemplates() {
		put("tpl."+c.ID+".name", c.Name)
		put("tpl."+c.ID+".description", c.Description)
		for _, v := range c.Variables {
			put("tpl."+c.ID+".var."+v.Name, v.Label)
		}
	}
	for name, v := range cfgtpl.ServerVars {
		put("tpl.server.var."+name, v.Label)
	}

	for k := range flat {
		if strings.Contains(k, ":") || strings.Contains(k, "..") || strings.HasSuffix(k, ".") {
			errs = append(errs, fmt.Errorf("key %q cannot be an i18next key", k))
		}
	}
	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return flat, nil
}

// slug is a key-safe segment for text that is not one. An empty result is
// returned as is; put refuses nothing, so Collect checks the keys it builds.
func slug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			dash = false
			b.WriteRune(r)
		} else {
			dash = true
		}
	}
	return b.String()
}

// Render nests the keys on their dots and writes them sorted, two-space
// indented, with a trailing newline. A key that is both a string and the parent
// of another (`a.b` and `a.b.c`) cannot be nested and is an error.
func Render(flat map[string]string) ([]byte, error) {
	keys := make([]string, 0, len(flat))
	for k := range flat {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	root := map[string]any{}
	for _, k := range keys {
		parts := strings.Split(k, ".")
		node := root
		for i, p := range parts[:len(parts)-1] {
			next, ok := node[p]
			if !ok {
				m := map[string]any{}
				node[p] = m
				node = m
				continue
			}
			m, isMap := next.(map[string]any)
			if !isMap {
				return nil, fmt.Errorf("key %s sits under %s, which is itself a string", k, strings.Join(parts[:i+1], "."))
			}
			node = m
		}
		last := parts[len(parts)-1]
		if _, exists := node[last]; exists {
			return nil, fmt.Errorf("key %s is also the parent of other keys", k)
		}
		node[last] = flat[k]
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(root); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
