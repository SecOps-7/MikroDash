package db

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"
)

// schemaVersion is the version a database created by `schemaDDL` is stamped at.
//
// ── 1..15 ARE THE NODE APP'S, 16 ONWARD ARE THIS PORT'S ─────────────────────
//
// Fifteen is where the Node app's migrations end, and the DDL is their final
// shape rather than a replay of them. Everything above it is a migration this
// port owns and applies itself, from `portMigrations` — the Node app is gone, so
// "Node owns migrations" stopped being a reason and became a reason nothing
// could ever be added.
//
// Stamping anything lower would make `Open` refuse the database it had just
// written; stamping higher than the migrations listed would claim ones that
// never ran.
const schemaVersion = 50

// portMigrations are the schema steps this port owns, keyed by the version they
// take a database TO.
//
// ── EVERY STATEMENT MUST BE SAFE TO RUN TWICE ───────────────────────────────
//
// The version row is what normally stops a replay, but a database that was
// created by `freshSchemaDDL` already HAS everything here and is stamped at the
// current version, so the two paths must agree. `IF NOT EXISTS` makes them
// agree without the two lists having to be compared.
//
// ── AND THEY RUN FROM cmd/mikrodash, NOT FROM Open ──────────────────────────
//
// `cmd/compat` opens a production /data through a READ-ONLY mount to prove this
// build can still read it. A migration inside `Open` would fail on the one tool
// whose job is to touch nothing. Same placement, and the same reason, as
// `RenamePageGrants`.
var portMigrations = map[int][]string{
	// 16: the operator's own documents — declared uplinks, pinned cabling, the
	// Wi-Fi site plan. See internal/db/routerdocs.go.
	16: {`CREATE TABLE IF NOT EXISTS router_docs (
          router_id  TEXT NOT NULL,
          kind       TEXT NOT NULL,
          data       TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (router_id, kind)
        )`},
	// 17: the AI Agent page, for the two seeded roles that already existed.
	//
	// ── seedRoles DOES NOT REACH AN INSTALL THAT IS ALREADY BUILT ────────────
	//
	// It runs inside `createSchema` and nowhere else, so editing `roleReadPages`
	// changes what a NEW database is born with and nothing about an existing
	// one. Without this, the decision to give Operator and Read Only the AI
	// Agent page would apply only to installs created after it — which is the
	// quietest possible way for a permission change to half-happen.
	//
	// `RenamePageGrants` is the precedent for touching `role_pages` outside
	// creation. This is additive rather than corrective, and it is bounded to
	// the two BUILTIN roles: a custom role somebody wrote is theirs, and an
	// upgrade must not decide what it confers.
	//
	// Safe to run twice, as every statement here must be: the primary key makes
	// the second insert a no-op rather than a duplicate row.
	//
	// FROM roles, NOT VALUES: both roles are deletable, and OR IGNORE does not
	// cover a foreign key. A VALUES insert naming a deleted role failed this
	// migration on every boot and held 18 behind it.
	17: {
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT id, 'ai-agent', 'read' FROM roles WHERE id IN ('readonly', 'operator')`,
	},
	// 18: the assistant's conversation history, per person per router.
	//
	// Scoped to BOTH because a thread that followed a router switch would hand
	// the model one device's discussion while it answered about another, and it
	// would do so confidently. Scoped to the person because a transcript is
	// theirs: it holds the questions they asked about their network.
	// 19: the WireGuard page's grants, carried across from the VPN page's.
	//
	// ── A SPLIT IS NOT A RENAME, AND `pages.Renamed` CANNOT EXPRESS IT ────
	//
	// The WireGuard peers used to live on the VPN page, so a `vpn` grant is what
	// conferred managing them. They are on their own page now and BOTH keys stay
	// live — `vpn` is the cross-protocol overview — so this is not a rename:
	// `pages.Renamed` would move the grant rather than copy it, and
	// `TestRenamedNamesNoLivePage` refuses an entry whose key is a current page.
	//
	// Without this, every install's operators keep a VPN page that no longer has
	// peers on it and silently lose the ability to manage them. NOTHING FAILS
	// when that happens, which is the exact shape of the 2026-09-01 incident
	// where readonly and operator quietly lost pages.
	//
	// ── EVERY ROLE, NOT JUST THE BUILTIN TWO ──────────────────────────────
	//
	// Migration 17 bounded itself to the builtin roles because it GRANTED
	// something new, and an upgrade must not decide what a custom role confers.
	// This one PRESERVES reach that already existed: a role that could manage
	// WireGuard peers yesterday can manage them today, at the same access level,
	// and a role that could only read still only reads.
	//
	// It is not perfectly conservative and the difference is worth stating: the
	// new page also manages WireGuard INTERFACES, which the VPN page never did,
	// so a role with `vpn` write gains creating and removing them. Carried
	// deliberately on the operator's decision of 2026-09-20 — the alternative
	// silently breaks the workflows people already have.
	//
	// Safe to run twice: the primary key makes the second insert a no-op.
	// FROM role_pages rather than VALUES, so a deleted role cannot fail it on
	// the foreign key — the trap migration 17 records at length.
	19: {
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'wireguard', access FROM role_pages WHERE page = 'vpn'`,
	},
	18: {`CREATE TABLE IF NOT EXISTS ai_messages (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          ts        INTEGER NOT NULL,
          user_id   TEXT    NOT NULL,
          router_id TEXT    NOT NULL,
          role      TEXT    NOT NULL CHECK (role IN ('user','assistant')),
          text      TEXT    NOT NULL
        )`,
		`CREATE INDEX IF NOT EXISTS idx_ai_messages_thread
         ON ai_messages(user_id, router_id, ts)`},
	// 20: Config Management — templates, deploy runs, their targets, and drift
	// baselines. One constant for this and the fresh schema: cfg_schema.go.
	20: {cfgTablesDDL},
	// 21: zero-touch provisioning — the devices it knows and the batches of
	// generic scripts. One constant for this and the fresh schema: ztp_schema.go.
	21: {ztpTablesDDL},
	// 22 IS DELIBERATELY ABSENT, and the gap is cheaper than the alternative.
	//
	// A migration numbered 22 shipped on 2026-09-22 with the localization work
	// and was reverted with it the next day. The operator's own database had
	// already run it and is stamped at 22, so a NEW migration with that number
	// would be skipped there — silently, on exactly one install, which is the
	// worst possible distribution of a missing table. Numbering the next step 23
	// costs a hole in the sequence and touches nobody's data.
	//
	// 23: the hourly rollups (#59). `rollupTablesDDL` is shared with the fresh
	// schema, so the two cannot describe different tables.
	23: {rollupTablesDDL},
	// 24: notification channels. Shared with the fresh schema for the same
	// reason as 20, 21 and 23.
	24: {notifyTablesDDL},
	// 25: A SCHEDULE NAMES THE CHANNEL IT SENDS THROUGH.
	//
	// Recipients are configured on a channel now and nowhere else, so the
	// schedule's own `recipients` list has to become a channel. That conversion
	// needs the settings store to seal the mail credentials into the new
	// channel's config, which plain SQL cannot do — so this step only adds the
	// column, and `SeedReportChannels` in internal/server does the carrying and
	// then drops `recipients`. Same division, and the same reason, as
	// `SeedNotifyChannels`: a migration that needs to encrypt cannot live here.
	//
	// DEFAULT '' rather than NULL: "" already means "no channel" everywhere
	// else in this feature, and a nullable column would make it mean two things.
	25: {
		`ALTER TABLE report_schedules ADD COLUMN channel_id TEXT NOT NULL DEFAULT ''`,
	},
	// 26: the per-interface-type filter, back as a property of the CHANNEL.
	//
	// It was an install-wide card and it went when alert types moved onto the
	// channel. Same reasoning as the alert types themselves: which interfaces
	// matter is a question about a destination, not about the whole install, and
	// two channels can reasonably disagree.
	//
	// DEFAULT '[]' is "every type", matching `routers`, so every existing
	// channel keeps covering everything it covered before.
	26: {
		`ALTER TABLE notify_channels ADD COLUMN iface_types TEXT NOT NULL DEFAULT '[]'`,
	},
	// 27: the CPU and ping-loss thresholds, and the cooldown, as properties of
	// the channel. They were three install-wide settings that decided what every
	// destination heard; a channel decides for itself now.
	//
	// DEFAULT '{}' is "the defaults", so an existing channel behaves as it did.
	// `SeedChannelTuning` then carries the install's own three numbers onto every
	// channel, so an operator who had changed them keeps what they chose.
	27: {
		`ALTER TABLE notify_channels ADD COLUMN tuning TEXT NOT NULL DEFAULT '{}'`,
	},
	// 28: the four tool pages' grants, carried across from the Tools page's.
	//
	// ── A SPLIT IS NOT A RENAME, AND THIS ONE IS ONE-TO-FOUR ──────────────
	//
	// Ping, traceroute, torch and the bandwidth test were four tabs on a single
	// `tools` page and are four pages now, so a stored `tools` grant is the only
	// record of who could run a diagnostic. `pages.Renamed` maps one key to ONE
	// key, so it cannot carry this: it would move the grant onto one of the four
	// and silently take the other three away. Migration 19 is the precedent --
	// the WireGuard page's grants copied from the VPN page's -- and the reason
	// is the same: NOTHING FAILS when a role quietly loses a page.
	//
	// AT THE ACCESS IT HAD, which preserves the old split exactly. Torch and the
	// bandwidth test needed WRITE on `tools` and still need write on their own
	// page, so a role with `tools` read keeps ping and traceroute and still
	// cannot torch; a role with `tools` write keeps all four.
	//
	// EVERY ROLE, not just the builtin two, for migration 19's reason: this
	// PRESERVES reach that already existed rather than granting something new.
	// Neither builtin role is seeded with `tools`, so in practice this touches
	// only roles an administrator wrote.
	//
	// `pages.Renamed["tools"]` then deletes the row this read from, on the same
	// startup and just after: see the note there.
	//
	// Safe to run twice: the primary key makes the second insert a no-op. FROM
	// role_pages rather than VALUES, so a deleted role cannot fail it on the
	// foreign key -- the trap migration 17 records at length.
	28: {
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'tools-ping', access FROM role_pages WHERE page = 'tools'`,
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'tools-traceroute', access FROM role_pages WHERE page = 'tools'`,
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'tools-torch', access FROM role_pages WHERE page = 'tools'`,
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'tools-btest', access FROM role_pages WHERE page = 'tools'`,
	},
	// 29: the SSO / OIDC tables. One DDL constant, shared with freshSchemaDDL,
	// so a migrated database and a new one cannot describe different tables.
	// See internal/db/sso_schema.go for what each table is for.
	29: {ssoTablesDDL},
	// 30: the migration export's size. NOT a boolean: 0 means "no such file",
	// which is also what every existing row gets, so an install that never
	// enables it is indistinguishable from one that predates the column. The
	// Backups page draws the third download link from this being non-zero.
	// `config_backups`, NOT `backups` - the Go type is BackupRow and the reads
	// say "backups", but the table has always been config_backups. Getting this
	// wrong fails at startup on every existing install and on none of the fresh
	// ones, because a fresh database is built from schema_ddl.go instead.
	30: {`ALTER TABLE config_backups ADD COLUMN secrets_bytes INTEGER NOT NULL DEFAULT 0`},
	// 31: the credential profile tables, plus the ZTP column that says which
	// profiles a device gets when it arrives. One DDL constant, shared with
	// freshSchemaDDL, so a migrated database and a new one cannot describe
	// different tables. See internal/db/credprof_schema.go.
	//
	// The ZTP column is SEPARATE from values_json, which is the template's
	// variable bag: that one is unsealed and handed to cfgdeploy, and a list of
	// profile ids has no business travelling with it.
	31: {credProfTablesDDL,
		`ALTER TABLE ztp_devices ADD COLUMN cred_profiles TEXT NOT NULL DEFAULT '[]'`},
	// 32: a profile can be linked to a SITE, and Delete finishes the job.
	//
	// `credProfTablesDDL` carries all three for a fresh database; an existing
	// one needs the two ALTERs, because IF NOT EXISTS covers a missing TABLE
	// and says nothing about a missing COLUMN. That asymmetry is exactly how
	// migration 30 shipped against a table name that had never existed - fine
	// on every fresh install, broken at startup on every real one.
	//
	// 32: the credential profile tables take their FINAL shape - sites, the
	// `via` column, `pending_delete`, and a group owned by every profile rather
	// than RouterOS's own read/write/full shared between them.
	//
	// ── WHY THIS REBUILDS RATHER THAN CONVERTS ──────────────────────────────
	//
	// The obvious migration renames the old table, copies the rows across with
	// a CASE over `perm_kind`, and drops the original. It cannot be written
	// here, and the reason is the rule at the top of this map: EVERY STATEMENT
	// MUST BE SAFE TO RUN TWICE, because a database built by `freshSchemaDDL`
	// already has the final shape and the migration tests replay from an old
	// stamp over exactly that. A copy referencing `perm_kind` fails to prepare
	// against the new table, and `map[int][]string` cannot express "only if
	// that column exists".
	//
	// So it rebuilds. The cost is the rows, and the reason that is acceptable
	// is specific rather than general: credential profiles had not shipped when
	// this was written - no tag, no push - so the only rows anywhere were test
	// data, and a profile carries nothing a router needs. A profile WITH links
	// would be a different question, because its link rows are MikroDash's only
	// record of accounts it put on devices; those were empty too.
	//
	// THIS REASONING DOES NOT TRANSFER. Once a version ships, the answer is the
	// awkward conversion, or a Go-level migration step that can ask what shape
	// it is looking at.
	32: {
		`DROP TABLE IF EXISTS cred_profile_sites`,
		`DROP TABLE IF EXISTS cred_profile_links`,
		`DROP TABLE IF EXISTS cred_profiles`,
		credProfTablesDDL,
	},
	// 33: one profile may be marked the DEFAULT, which is what the ZTP wizard
	// offers first.
	//
	// A bare ADD COLUMN is not idempotent, and it does not need to be here: the
	// runner recognises SQLite's duplicate-column complaint and carries on (see
	// isDuplicateColumn), which is what makes this safe to replay over a
	// database that already has the column from freshSchemaDDL.
	33: {`ALTER TABLE cred_profiles ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`},
	// 34: per-router monitoring coverage, so the Devices page's connectivity strip
	// can draw "not monitored" instead of inferring "up" across time MikroDash
	// was not running. See monitorruns_schema.go.
	34: {monitorRunsDDL},
	// 35: domain lists, an optional feature (Settings -> Features). See
	// dnslists_schema.go.
	35: {dnsListsDDL},
	// 36: watched devices and Wi-Fi client samples, two optional features
	// (Settings -> Features). See clientwatch_schema.go.
	36: {clientWatchDDL},
	// 37: which channel was sent an alert's breach, so its recovery goes only
	// there. See alertsent.go.
	37: {alertSentDDL},
	// 38: the Apps Usage history, recorded for routers with Reporting on.
	// See appusage_schema.go.
	38: {appUsageDDL},
	// 39: there is no choice per router of whose app usage is recorded (each
	// router's Reporting decides), so the table of that choice goes. See
	// appusage_schema.go.
	39: {appHistoryRoutersDropDDL},
	// Share links (#165 follow-up): the links and a slideshow's slides. See
	// sharelinks.go.
	40: {shareLinksDDL},
	// The Apps Usage page's custom apps, rules and categories (#167). See
	// apprules.go.
	41: {appRulesDDL},
	// 42: a link's token, sealed, and its address, so Settings can copy a link
	// again. Replays safely: see 33. See sharelinks.go.
	42: {
		`ALTER TABLE share_links ADD COLUMN token_enc TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE share_links ADD COLUMN base_url TEXT NOT NULL DEFAULT ''`,
	},
	// 43: the per-client Apps Usage history (#173), recorded for a router with
	// Reporting and its own per-client switch on. See appclients_schema.go.
	43: {appClientsDDL},
	// 44: the Clients page's grants, carried across from Apps Usage's (#173).
	//
	// The Clients view was part of Apps Usage, so an `apps` grant is the only
	// record of who could see it. It is its own page now and BOTH keys stay
	// live, so `pages.Renamed` cannot carry it: migration 19's case (VPN and
	// WireGuard) exactly. Access to Clients equals access to Apps Usage (the
	// operator's decision 7), so every role, at the access it had. Neither
	// builtin role is seeded with `apps`, so a new install grants neither.
	//
	// Safe to run twice, FROM role_pages for migration 28's reason.
	44: {
		`INSERT OR IGNORE INTO role_pages (role_id, page, access)
		 SELECT role_id, 'clients', access FROM role_pages WHERE page = 'apps'`,
	},
	// 45: two-factor sign-in (#175): authenticator-app secrets, recovery codes
	// and the install-wide switches. See twofactor_schema.go.
	45: {twoFactorDDL},
	// 46: passkeys (#175, phase 2). See passkeys.go.
	46: {passkeysDDL},
	// 47: a provider may require its id token to show a second factor (#175,
	// phase 3). Replays safely: see 33.
	47: {`ALTER TABLE sso_providers ADD COLUMN mfa_claims TEXT NOT NULL DEFAULT ''`},
	// 48: browsers trusted to skip the second step (#175, phase 5). See
	// trusted_devices.go.
	48: {trustedDevicesDDL},
	// 49: the Unnamed traffic's detail past the last hour, and the ledger of
	// the minutes app usage was recorded in (#176). See appunnamed.go.
	49: {appUnnamedDDL},
	50: {dashLayoutsDDL}, // #181: named dashboard layouts, and each person's per device
}

// createSchema builds a new database at `path`.
//
// ── EVERY VERSION IS STAMPED, NOT JUST THE LAST ────────────────────────────
//
// `schema_version` holds one row per applied migration — live's runner inserts
// as it goes, and `MAX(version)` is what reads it back. A fresh database has run
// none of them, but it HAS arrived at the state they produce, so recording only
// v15 would let a future migration runner believe 1..14 are outstanding and
// replay them against tables that already exist.
//
// ── AND IT IS ALL ONE TRANSACTION ──────────────────────────────────────────
//
// A half-written database is worse than none: `Open` would find a file, skip
// this path for ever, and then fail on whichever table did not get made. On any
// error the file is removed, so the next start tries again from nothing.
func createSchema(path string) error {
	h, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)&_txlock=immediate")
	if err != nil {
		return fmt.Errorf("creating %s: %w", path, err)
	}
	defer h.Close()

	if err := createSchemaIn(h); err != nil {
		// Leave nothing half-built behind. The error that matters is the first
		// one; a failure to clean up is worth neither reporting nor hiding.
		_ = h.Close()
		_ = os.Remove(path)
		return fmt.Errorf("creating the schema in %s: %w", path, err)
	}
	return nil
}

func createSchemaIn(h *sql.DB) error {
	tx, err := h.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }() // a no-op once committed

	if _, err := tx.Exec(freshSchemaDDL); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	for v := 1; v <= schemaVersion; v++ {
		if _, err := tx.Exec(
			`INSERT INTO schema_version (version, applied_at) VALUES (?, ?)`, v, now); err != nil {
			return err
		}
	}
	if err := seedRoles(tx, now); err != nil {
		return err
	}
	return tx.Commit()
}

// Migrate applies every port-owned migration this database has not run.
//
// Returns how many it applied, so a start that changes nothing says nothing.
// NOT FATAL at the call site: a /data this cannot write is still perfectly able
// to serve every page — the features the new tables back are what stop working,
// and they say so in the UI rather than silently.
func (d *DB) Migrate() (int, error) {
	if d == nil || d.sql == nil {
		return 0, errors.New("db not open")
	}
	have, err := d.schemaVersion()
	if err != nil {
		return 0, err
	}
	applied := 0
	// ORDERED, because a later step may depend on an earlier one. A map alone
	// would apply them in whatever order Go felt like.
	versions := make([]int, 0, len(portMigrations))
	for v := range portMigrations {
		versions = append(versions, v)
	}
	sort.Ints(versions)

	for _, v := range versions {
		if v <= have {
			continue
		}
		tx, terr := d.sql.Begin()
		if terr != nil {
			return applied, terr
		}
		for _, stmt := range portMigrations[v] {
			if _, eerr := tx.Exec(stmt); eerr != nil {
				// ── AN ADD COLUMN THAT IS ALREADY THERE IS NOT A FAILURE ────
				//
				// Every other step here is written idempotently —
				// `CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE` — because a
				// migration must survive being replayed. SQLite has no
				// `ADD COLUMN IF NOT EXISTS`, so the only way to say the same
				// thing about a column is to accept the error it raises when the
				// column is there.
				//
				// It is not theoretical: a FRESH database is built from
				// `schemaDDL`, which already has every column, and the migration
				// tests roll its version back and replay from an earlier one.
				// Migration 25 failed on exactly that and nothing else in the
				// list did, because nothing else in the list adds a column.
				//
				// Narrow on purpose: only this message, and only for an ALTER.
				// Any other error still rolls the transaction back.
				if isDuplicateColumn(eerr) && strings.HasPrefix(
					strings.ToUpper(strings.TrimSpace(stmt)), "ALTER TABLE") {
					continue
				}
				_ = tx.Rollback()
				return applied, fmt.Errorf("migration v%d: %w", v, eerr)
			}
		}
		if _, eerr := tx.Exec(
			`INSERT INTO schema_version (version, applied_at) VALUES (?, ?)`,
			v, time.Now().UnixMilli()); eerr != nil {
			_ = tx.Rollback()
			return applied, fmt.Errorf("migration v%d: recording it: %w", v, eerr)
		}
		if cerr := tx.Commit(); cerr != nil {
			return applied, cerr
		}
		applied++
	}
	return applied, nil
}

// builtinRoles is what migration 7 inserted, verbatim.
//
// THE SCHEMA ALONE IS NOT ENOUGH, and a fresh install proved it: `grants.role_id`
// REFERENCES `roles(id)`, so with an empty roles table `grantFirstAdmin` failed
// with "FOREIGN KEY constraint failed" and the first administrator held no
// grants — the same symptom as having no database at all. Tables without their
// seed are a schema, not an install.
var builtinRoles = []struct {
	id, name, desc string
	builtin        int
}{
	{"administrator", "Administrator",
		"Full access to everything, including users, groups, roles and sites.", 1},
	{"operator", "Operator", "Acknowledge alerts, read reports and run diagnostics.", 0},
	{"readonly", "Read Only", "View live data only. No reports, no settings.", 0},
}

// roleReadPages is live's READ_ONLY_PAGES, **with today's page keys**.
//
// The originals were `topology`, `wireless` and `routers`; those keys were
// renamed on 2026-09-01 and `pages.Renamed` carries the mapping for grants
// already stored. Seeding the old names and letting that ledger correct them on
// the next start would work and would be too clever: a new install would hold
// keys that name nothing for the length of one startup.
//
// `TestTheSeededRolePagesNameRealPages` fails if a later rename orphans one.
var roleReadPages = []string{
	"dashboard", "network-topology", "wifi-clients", "interfaces", "dhcp",
	// `wireguard` sits beside `vpn` rather than replacing it: the VPN page is
	// the cross-protocol overview and the WireGuard page is where the peers
	// are, so a new install's read roles need both. Migration 19 is what does
	// the same for installs that already exist.
	"vpn", "wireguard", "connections", "routing", "bandwidth", "firewall",
	"logs", "devices",
	// ── ai-agent IS A DELIBERATE WIDENING, DECIDED RATHER THAN INHERITED ──
	//
	// It is not in live's READ_ONLY_PAGES because live had no such page. Adding
	// it gives both seeded roles an assistant over everything they can already
	// read — which is the point, and is also why it is not silent: the page
	// itself stays invisible until an administrator enables and configures the
	// agent, so this grants reach to a feature that is off by default.
	//
	// It confers NOTHING a role could not already see. The context assembler is
	// handed the same per-page permission check the nav is, and every tool is
	// filtered by it before being advertised, so a viewer denied the Firewall
	// page gets an assistant that has never seen firewall data.
	"ai-agent",
}

// operatorWritePages: the two pages whose actions the role holds — dashboard
// (acknowledge) and firewall (diagnose). Everything else it sees, it reads.
var operatorWritePages = map[string]bool{"dashboard": true, "firewall": true}

// seedRoles inserts the three builtin roles and the two page matrices.
//
// ── READ ONLY GETS NO `reports` ROW, AND THAT IS THE LIVE COMMENT'S POINT ───
//
// "Read Only has NO reports row: today's viewer holds router:read and nothing
// else, and a reports row confers router:history, which would hand every
// existing viewer historical reports and exports they do not have." Operator
// gets it; neither gets settings. Reproducing the matrix exactly matters more
// than making it tidy — a generous approximation here silently widens every
// install's least-privileged role.
//
// Administrator gets NO role_pages rows at all: its reach is structural, so a
// page added in a later release is covered with no data change.
func seedRoles(tx *sql.Tx, now int64) error {
	for _, r := range builtinRoles {
		if _, err := tx.Exec(
			`INSERT OR IGNORE INTO roles (id, name, description, builtin, created_at)
			 VALUES (?, ?, ?, ?, ?)`, r.id, r.name, r.desc, r.builtin, now); err != nil {
			return fmt.Errorf("seeding role %s: %w", r.id, err)
		}
	}

	page := func(role, p, access string) error {
		_, err := tx.Exec(
			`INSERT OR IGNORE INTO role_pages (role_id, page, access) VALUES (?, ?, ?)`,
			role, p, access)
		return err
	}
	for _, p := range roleReadPages {
		if err := page("readonly", p, "read"); err != nil {
			return fmt.Errorf("seeding readonly/%s: %w", p, err)
		}
	}
	for _, p := range append(append([]string{}, roleReadPages...), "reports") {
		access := "read"
		if operatorWritePages[p] {
			access = "write"
		}
		if err := page("operator", p, access); err != nil {
			return fmt.Errorf("seeding operator/%s: %w", p, err)
		}
	}
	return nil
}

// isDuplicateColumn recognises SQLite's complaint that a column already exists.
//
// BY MESSAGE, because modernc.org/sqlite does not export a typed error for it
// and the driver's own error struct carries the same string. Matched on the
// stable part of the wording — SQLite has said "duplicate column name" since
// long before this app existed — rather than on the whole sentence, which also
// names the column.
func isDuplicateColumn(err error) bool {
	return err != nil && strings.Contains(err.Error(), "duplicate column name")
}
