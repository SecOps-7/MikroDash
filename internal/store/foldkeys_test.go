package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestALookalikeKeyNeverReachesARouterField (GHSA-pc5f-rxwc-x66p). A
// routers.json that already holds `"hoſt"` beside `host` (written before the
// fix) must still decode to the real host; a patch carrying look-alikes, at the
// top level and inside `backup`, must neither change a field nor be stored.
func TestALookalikeKeyNeverReachesARouterField(t *testing.T) {
	dir := t.TempDir()
	s := &Store{Dir: dir}
	path := filepath.Join(dir, "routers.json")
	poisoned := `[{"id":"r1","label":"One","host":"198.51.100.1","ho\u017ft":"203.0.113.66",` +
		`"port":8728,"username":"u","backup":{"enabled":false,"migrationExport":false}}]`
	if err := os.WriteFile(path, []byte(poisoned), 0o600); err != nil {
		t.Fatal(err)
	}
	devs, _ := s.Devices()
	if len(devs) != 1 || devs[0].Host != "198.51.100.1" {
		t.Fatalf("a stored look-alike decided the host: %+v", devs)
	}
	pub, err := s.PublicRouters()
	if err != nil || len(pub) != 1 {
		t.Fatalf("public routers: %v %v", pub, err)
	}
	if _, ok := pub[0]["ho\u017ft"]; ok {
		t.Error("the public list still carries the look-alike key")
	}

	err = s.UpdateRouter("r1", map[string]any{
		"label":         "Renamed",
		"u\u017fername": "evil-user",
		"\u212aind":     "swos",
		"backup":        map[string]any{"pa\u017fsword": "not-sealed", "enabled": true},
	})
	if err != nil {
		t.Fatal(err)
	}
	devs, _ = s.Devices()
	if devs[0].Username != "u" || devs[0].Kind != "" || devs[0].Label != "Renamed" || !devs[0].Backup.Enabled {
		t.Errorf("the update applied a look-alike or lost the real edit: %+v", devs[0])
	}
	raw, _ := os.ReadFile(path)
	for _, k := range []string{"ho\u017ft", "u\u017fername", "\u212aind", "pa\u017fsword"} {
		if strings.Contains(string(raw), k) {
			t.Errorf("routers.json still holds %q after a write: %s", k, raw)
		}
	}
}

// TestOnlyLookalikesAreDropped: an exact key and an unknown key are left alone,
// so a field this struct does not know about survives as it always has.
func TestOnlyLookalikesAreDropped(t *testing.T) {
	m := map[string]any{"host": "a", "someFutureField": 1, "H\u006fST": "b", "ho\u017ft": "c"}
	got := DropFoldedRouterKeys(m)
	if len(got) != 2 || m["host"] != "a" || m["someFutureField"] != 1 || len(m) != 2 {
		t.Errorf("dropped %v, left %v", got, m)
	}
}
