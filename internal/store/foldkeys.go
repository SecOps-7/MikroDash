package store

// Keys that are a router field to the decoder but not to anything else.
//
// ── GHSA-pc5f-rxwc-x66p ─────────────────────────────────────────────────────
//
// `encoding/json` matches an object key to a struct field ignoring case, under
// Unicode simple folding, in which U+017F (`ſ`, long s) equals `s` and U+212A
// (the Kelvin sign) equals `k`. Every check in front of routers.json compares
// keys EXACTLY: the privileged-field strip, the endpoint refusal, the sealed
// password check. So `{"hoſt": "attacker"}` passed all of them, was stored
// beside the real `host`, sorted after it, and won at decode time: a delegated
// device manager repointed a router and received its stored password.
//
// ── DROPPED AT EVERY DOOR, NOT REFUSED AT ONE ───────────────────────────────
//
// A key the decoder would read as a field, but that is not spelled as that
// field, has no legitimate writer: the browser sends the exact names, and so
// does every Go caller. So it is removed wherever a record crosses this
// package: from a patch and from the record it is merged into on every write,
// and from the bytes on every read. The read side matters as much as the
// write: a routers.json written before this fix may already hold one.
//
// The field list is read off the struct by reflection, so a field added later
// is covered without anyone remembering this file. Nested structs (`backup`)
// are followed: their keys fold the same way.

import (
	"encoding/json"
	"log"
	"reflect"
	"sort"
	"strings"
)

type foldFields struct {
	names []string
	sub   map[string]*foldFields
}

var routerFoldFields = foldFieldsOf(reflect.TypeOf(Router{}))

func foldFieldsOf(t reflect.Type) *foldFields {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	f := &foldFields{sub: map[string]*foldFields{}}
	if t.Kind() != reflect.Struct {
		return f
	}
	for i := 0; i < t.NumField(); i++ {
		sf := t.Field(i)
		if !sf.IsExported() {
			continue
		}
		name, _, _ := strings.Cut(sf.Tag.Get("json"), ",")
		if name == "-" {
			continue
		}
		if name == "" {
			name = sf.Name
		}
		f.names = append(f.names, name)
		ft := sf.Type
		for ft.Kind() == reflect.Pointer {
			ft = ft.Elem()
		}
		if ft.Kind() == reflect.Struct {
			f.sub[name] = foldFieldsOf(ft)
		}
	}
	return f
}

func (f *foldFields) drop(m map[string]any, prefix string) []string {
	var out []string
	for k, v := range m {
		exact, folded := false, false
		for _, n := range f.names {
			if n == k {
				exact = true
				break
			}
			if strings.EqualFold(n, k) {
				folded = true
			}
		}
		if !exact && folded {
			delete(m, k)
			out = append(out, prefix+k)
			continue
		}
		if sub := f.sub[k]; exact && sub != nil {
			if mm, ok := v.(map[string]any); ok {
				out = append(out, sub.drop(mm, prefix+k+".")...)
			}
		}
	}
	sort.Strings(out)
	return out
}

// DropFoldedRouterKeys removes from a router record or patch every key the
// JSON decoder would read as a Router field without being that field's exact
// name, and reports what it removed. It mutates `m`.
func DropFoldedRouterKeys(m map[string]any) []string {
	if m == nil {
		return nil
	}
	return routerFoldFields.drop(m, "")
}

// canonicalRoutersFile is DropFoldedRouterKeys over routers.json's bytes. It
// returns the input unchanged when nothing needed dropping or the file is not
// a JSON array, so the readers' own error handling still sees the original.
func canonicalRoutersFile(b []byte) []byte {
	var recs []any
	if json.Unmarshal(b, &recs) != nil {
		return b
	}
	var dropped []string
	for _, r := range recs {
		if m, ok := r.(map[string]any); ok {
			dropped = append(dropped, DropFoldedRouterKeys(m)...)
		}
	}
	if len(dropped) == 0 {
		return b
	}
	out, err := json.Marshal(recs)
	if err != nil {
		return b
	}
	log.Printf("[store] routers.json holds keys spelled like a router field but not as one; "+
		"ignored (GHSA-pc5f-rxwc-x66p): %q", dropped)
	return out
}
