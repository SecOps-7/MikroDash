package asn

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// stage puts the database at src into dir under name, or skips when the source
// is not on this machine.
func stage(t *testing.T, dir, src, name string) {
	t.Helper()
	in, err := os.Open(src)
	if err != nil {
		t.Skipf("no database at %s to stage: %v", src, err)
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

func geoDir() string {
	if dir := os.Getenv("MIKRODASH_GEO_DIR"); dir != "" {
		return dir
	}
	return "/app/geo"
}

// ip2locationASN is the IP2Location ASN MMDB to test against. It is not part of
// this repository, so the test reads it from IP2LOCATION_TEST_ASN_MMDB and
// skips without it.
func ip2locationASN(t *testing.T) string {
	t.Helper()
	p := os.Getenv("IP2LOCATION_TEST_ASN_MMDB")
	if p == "" {
		t.Skip("IP2LOCATION_TEST_ASN_MMDB is not set")
	}
	return p
}

func TestIP2LocationIsUsedWhenDBIPIsAbsent(t *testing.T) {
	src := ip2locationASN(t)
	dir := t.TempDir()
	stage(t, dir, src, ip2locationLiteName)

	db, err := Load(dir)
	if err != nil {
		t.Fatalf("Load with only the IP2Location database: %v", err)
	}
	defer db.r.Close()
	if db.file != ip2locationLiteName {
		t.Errorf("loaded %q, want %q", db.file, ip2locationLiteName)
	}
	if got := InUseFile(dir); got != ip2locationLiteName {
		t.Errorf("InUseFile = %q, want %q", got, ip2locationLiteName)
	}
	for ip, want := range map[string]uint{"8.8.8.8": 15169, "1.1.1.1": 13335} {
		o, ok := db.Owner(ip)
		if !ok || o.Num != want || o.Org == "" || o.Cat == "" {
			t.Errorf("Owner(%s) = %+v, %v; want AS%d with a name and a category", ip, o, ok, want)
		}
	}
	if org, _, ok := db.Lookup("198.51.100.1"); ok {
		t.Errorf("TEST-NET-2 resolved to %q; unrouted space must miss", org)
	}
}

func TestCommercialIP2LocationNameIsUsedToo(t *testing.T) {
	src := ip2locationASN(t)
	dir := t.TempDir()
	stage(t, dir, src, "IP2LOCATION-ASN.MMDB")

	db, err := Load(dir)
	if err != nil {
		t.Fatalf("Load with only IP2LOCATION-ASN.MMDB: %v", err)
	}
	defer db.r.Close()
	if db.file != "IP2LOCATION-ASN.MMDB" || IsIP2LocationLiteFile(db.file) {
		t.Errorf("loaded %q, want the commercial file name", db.file)
	}
}

func TestDBIPWinsWhenBothArePresent(t *testing.T) {
	src := ip2locationASN(t)
	dbip := filepath.Join(geoDir(), mmdbName)
	dir := t.TempDir()
	stage(t, dir, dbip, mmdbName)
	stage(t, dir, src, ip2locationLiteName)

	db, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	defer db.r.Close()
	if db.file != mmdbName {
		t.Errorf("loaded %q; DB-IP is the default and must win when present", db.file)
	}
}

// A DB-IP FILE THAT IS THERE BUT BROKEN IS REPORTED, NOT REPLACED. Falling back
// would hide a damaged default behind a different database.
func TestABrokenDBIPFileDoesNotFallBack(t *testing.T) {
	src := ip2locationASN(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, mmdbName), []byte("not a database"), 0o644); err != nil {
		t.Fatal(err)
	}
	stage(t, dir, src, ip2locationLiteName)

	if db, err := Load(dir); err == nil {
		db.r.Close()
		t.Fatal("a broken DB-IP file fell back to IP2Location instead of failing")
	}
}

func TestACityDatabaseUnderTheIP2LocationNameIsRefused(t *testing.T) {
	dir := t.TempDir()
	stage(t, dir, filepath.Join(geoDir(), "dbip-city-lite.mmdb"), ip2locationLiteName)

	_, err := Load(dir)
	if err == nil {
		t.Fatal("a City database loaded as an ASN database")
	}
	if !contains(err.Error(), "ASN database is required") {
		t.Errorf("the refusal does not say what is wrong: %v", err)
	}
}

func TestNothingAtAllStillReportsTheMissingDefault(t *testing.T) {
	_, err := Load(t.TempDir())
	if !errors.Is(err, os.ErrNotExist) || !contains(err.Error(), mmdbName) {
		t.Errorf("Load of an empty directory = %v; want the missing %s", err, mmdbName)
	}
	if got := InUseFile(t.TempDir()); got != "" {
		t.Errorf("InUseFile of an empty directory = %q, want empty", got)
	}
}
