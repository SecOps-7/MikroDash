package server

// THE OVERVIEW LINE IS WRITTEN IN THE VIEWER'S LANGUAGE (2026-12-10).
//
// The chat answered in the page's language and the Dashboard's overview card
// did not: its line is written by a server-side loop that never learned the
// viewer's language. The browser now sends `ui:lang`, and the language is part
// of the card's prompt and of its cache key.

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"mikrodash/internal/store"
)

func TestTheOverviewPromptCarriesTheViewersLanguage(t *testing.T) {
	base := overviewPrompt(store.Settings{})
	de := overviewPromptIn(base, "de")
	if !strings.HasPrefix(de, base) || !strings.Contains(de, "Answer in German.") {
		t.Errorf("the German prompt does not add the German line:\n%s", de)
	}
	for _, lang := range []string{"", "en", "xx", "de-DE"} {
		if got := overviewPromptIn(base, lang); got != base || strings.Contains(got, "Answer in") {
			t.Errorf("lang %q changed the prompt:\n%s", lang, got)
		}
	}
}

func TestUILangAcceptsOnlyKnownCodes(t *testing.T) {
	cases := []struct {
		raw      string
		lang     string
		parsable bool
	}{
		{`{"lang":"de"}`, "de", true},
		{`{"lang":"zh-CN"}`, "zh-CN", true},
		{`{"lang":"en"}`, "", true},
		{`{"lang":"Answer in pirate"}`, "", true},
		{`{}`, "", true},
		{`"de"`, "", false},
		{`not json`, "", false},
	}
	for _, c := range cases {
		lang, ok := uiLangOf(json.RawMessage(c.raw))
		if lang != c.lang || ok != c.parsable {
			t.Errorf("uiLangOf(%s) = %q, %v; want %q, %v", c.raw, lang, ok, c.lang, c.parsable)
		}
	}
}

// Two viewers of one router in two languages each keep their own line: the
// cache key differs, so neither evicts the other, and each is replayed the
// line in its own language.
func TestTwoLanguagesKeepTwoCachedLines(t *testing.T) {
	if overviewKeyIn("u|r", "de") == overviewKeyIn("u|r", "") {
		t.Fatal("German and English share a cache key")
	}
	if overviewKeyIn("", "de") != "" {
		t.Fatal("an uncached write (empty key) became cached by its language")
	}

	settings := store.Settings{}
	model := aiConfigFor(nil, settings).Model
	s := &Server{}
	now := time.Now()
	for lang, text := range map[string]string{"": "All quiet", "de": "Alles ruhig"} {
		s.overviewStore(overviewKeyIn("u|r", lang), overviewEntry{
			payload: map[string]any{"text": text},
			at:      now,
			prompt:  overviewPromptIn(overviewPrompt(settings), lang),
			model:   model,
		})
	}
	for lang, want := range map[string]string{"": "All quiet", "de": "Alles ruhig"} {
		var got any
		s.overviewWrite(settings, time.Hour, "u|r", lang, false, nil,
			func(string) bool { return false },
			func(p map[string]any) { got = p["text"] },
			func(msg string) { t.Errorf("lang %q failed: %s", lang, msg) })
		if got != want {
			t.Errorf("lang %q was shown %v, want %q", lang, got, want)
		}
	}
	if n := len(s.overviewLines); n != 2 {
		t.Errorf("%d cached lines, want 2", n)
	}
}
