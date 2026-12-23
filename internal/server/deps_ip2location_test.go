package server

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func copyInto(t *testing.T, src, dir, name string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Skipf("no database at %s: %v", src, err)
	}
	defer in.Close()
	out, err := os.Create(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
}

// The About page must credit the ASN database that is answering. DB-IP ASN
// Lite by default, and IP2Location only when that is the file in use.
func TestAboutCreditsTheASNDatabaseInUse(t *testing.T) {
	ip2l := os.Getenv("IP2LOCATION_TEST_ASN_MMDB")
	if ip2l == "" {
		t.Skip("IP2LOCATION_TEST_ASN_MMDB is not set")
	}
	geo := os.Getenv("MIKRODASH_GEO_DIR")
	if geo == "" {
		t.Skip("MIKRODASH_GEO_DIR is not set")
	}

	asnRow := func(dir string) Dependency {
		rows := geoDatabases(dir)
		return rows[1]
	}

	t.Run("DB-IP by default", func(t *testing.T) {
		dir := t.TempDir()
		copyInto(t, filepath.Join(geo, "dbip-asn-lite.mmdb"), dir, "dbip-asn-lite.mmdb")
		copyInto(t, ip2l, dir, "IP2LOCATION-LITE-ASN.MMDB")
		if got := asnRow(dir); got.Name != "DB-IP ASN Lite" || got.Version == "" {
			t.Errorf("ASN row = %+v, want DB-IP ASN Lite with a version", got)
		}
	})

	t.Run("IP2Location LITE fallback", func(t *testing.T) {
		dir := t.TempDir()
		copyInto(t, ip2l, dir, "IP2LOCATION-LITE-ASN.MMDB")
		got := asnRow(dir)
		if got.Name != "IP2Location LITE" || got.Licence != "CC BY-SA 4.0" ||
			got.URL != "https://www.ip2location.com" || got.Version == "" {
			t.Errorf("ASN row = %+v, want IP2Location LITE, CC BY-SA 4.0, linked to ip2location.com, with a version", got)
		}
	})

	t.Run("nothing present", func(t *testing.T) {
		if got := asnRow(t.TempDir()); got.Name != "DB-IP ASN Lite" || got.Version != "" {
			t.Errorf("ASN row = %+v, want DB-IP ASN Lite with no version", got)
		}
	})
}
