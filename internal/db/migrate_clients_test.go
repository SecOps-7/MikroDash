package db

import "testing"

// Migration 44: the Clients page's grants, carried across from Apps Usage's
// (#173).
//
// The Clients view was part of Apps Usage until 2026-12-03, so an `apps` grant
// is what conferred it. It is its own page now and both keys stay live, which
// `pages.Renamed` cannot express (migration 19's case). Without the migration
// every role that could read Apps Usage quietly loses Clients, and nothing
// fails: administrators are structural and keep the page, so whoever tests it
// sees nothing wrong.
//
// The access is carried as it stands: a role that reads Apps Usage reads
// Clients, one that writes it writes Clients.
func TestMigrationFortyFourCarriesAppsGrantsOntoClients(t *testing.T) {
	d := openTest(t, t.TempDir())

	// Wind back to an install that predates the page: two custom roles holding
	// `apps` at different access, no `clients` rows, the version behind.
	for _, stmt := range []string{
		`DELETE FROM role_pages WHERE page = 'clients'`,
		`INSERT OR IGNORE INTO roles (id, name, description, builtin, created_at)
		 VALUES ('lan-read', 'LAN read', 'a role the operator wrote', 0, 1764000000000)`,
		`INSERT OR IGNORE INTO roles (id, name, description, builtin, created_at)
		 VALUES ('lan-admin', 'LAN admin', 'a role the operator wrote', 0, 1764000000000)`,
		`INSERT OR IGNORE INTO role_pages (role_id, page, access) VALUES ('lan-read', 'apps', 'read')`,
		`INSERT OR IGNORE INTO role_pages (role_id, page, access) VALUES ('lan-admin', 'apps', 'write')`,
		`DELETE FROM schema_version WHERE version >= 44`,
	} {
		if _, err := d.sql.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}

	// THE CONTROL: the wind-back is the whole premise.
	var before int
	if err := d.sql.QueryRow(`SELECT count(*) FROM role_pages WHERE page = 'clients'`).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if before != 0 {
		t.Fatalf("%d clients grant(s) before the migration; the wind-back did not take", before)
	}

	if _, err := d.Migrate(); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if v, _ := d.SchemaVersion(); v < 44 {
		t.Errorf("schema is v%d after Migrate, want at least 44", v)
	}

	for id, access := range map[string]string{"lan-read": "read", "lan-admin": "write"} {
		var got string
		err := d.sql.QueryRow(
			`SELECT access FROM role_pages WHERE role_id = ? AND page = 'clients'`, id).Scan(&got)
		if err != nil {
			t.Errorf("role %q holds apps %q and no clients grant: %v - it silently lost the "+
				"Clients view when that became a page", id, access, err)
			continue
		}
		if got != access {
			t.Errorf("role %q holds apps %q but clients %q: the access must be carried, not changed",
				id, access, got)
		}
	}

	// A role with no `apps` grant gains nothing.
	var readonly int
	if err := d.sql.QueryRow(
		`SELECT count(*) FROM role_pages WHERE role_id = 'readonly' AND page = 'clients'`).Scan(&readonly); err != nil {
		t.Fatal(err)
	}
	if readonly != 0 {
		t.Error("Read Only holds no apps grant and was given clients")
	}

	// Safe to run twice.
	if _, err := d.sql.Exec(`DELETE FROM schema_version WHERE version >= 44`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Migrate(); err != nil {
		t.Fatalf("Migrate a second time: %v", err)
	}
	var n int
	if err := d.sql.QueryRow(
		`SELECT count(*) FROM role_pages WHERE page = 'clients' AND role_id = 'lan-admin'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("a second run left %d clients rows for lan-admin, want 1", n)
	}
}
