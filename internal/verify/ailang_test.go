package verify

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"testing"
)

// TestAILanguagesMatchTheBrowsersLanguages: the languages the AI Agent can be
// asked to answer in (aiLanguages, Go) are exactly the browser's LANGS minus
// English. A language added on one side only would be shown in the picker and
// answered in English, or be accepted by the server and never offered.
func TestAILanguagesMatchTheBrowsersLanguages(t *testing.T) {
	root := repoRoot(t)
	web, err := os.ReadFile(filepath.Join(root, "web", "src", "i18n-langs.ts"))
	if err != nil {
		t.Fatal(err)
	}
	var browser []string
	for _, m := range regexp.MustCompile(`(?m)^\s*\{ code: '([^']+)'`).FindAllSubmatch(web, -1) {
		if string(m[1]) != "en" {
			browser = append(browser, string(m[1]))
		}
	}
	if len(browser) == 0 {
		t.Fatal("no language codes found in web/src/i18n-langs.ts; this check needs re-aiming")
	}
	goSrc, err := os.ReadFile(filepath.Join(root, "internal", "server", "ai_lang.go"))
	if err != nil {
		t.Fatal(err)
	}
	var server []string
	for _, m := range regexp.MustCompile(`(?m)^\s*"([A-Za-z-]+)":\s+"`).FindAllSubmatch(goSrc, -1) {
		server = append(server, string(m[1]))
	}
	sort.Strings(browser)
	sort.Strings(server)
	if len(server) != len(browser) {
		t.Fatalf("aiLanguages has %v, LANGS minus en has %v", server, browser)
	}
	for i := range server {
		if server[i] != browser[i] {
			t.Fatalf("aiLanguages has %v, LANGS minus en has %v", server, browser)
		}
	}
}
