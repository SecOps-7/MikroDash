package verify

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestIdentityColumns: each shared database column gets the right KIND of
// identity written into it.
//
// ── WHY THIS CANNOT BE A ROUND-TRIP TEST ────────────────────────────────────
//
// There is no blanket rule. `grants.principal_id`, `audit_events.actor_id` and
// `user_layouts.user_id` hold a user ID; `alert_events.acknowledged_by` and
// `audit_events.actor_name` hold a USERNAME. Which is which was decided by the
// application that created the schema, and both are strings.
//
// Two bugs on 2026-08-27 were a writer reaching for the other one, and NEITHER
// was visible to any test: a round trip through one implementation agrees with
// itself whatever it wrote. Keying the nav layout on the username instead of the
// id gave one account two rows, one per half. Both were found by reading the real
// table.
//
// So this asserts the CALL SITE, not the round trip: the expression that supplies
// each column, and how many places supply it.
//
// ── WHY THE COUNT IS PART OF THE LEDGER ─────────────────────────────────────
//
// `sites` is what makes a one-place change visible. Acknowledge and
// un-acknowledge both write `alert_events.acknowledged_by`; recording only "the
// expression appears" would let one of them change to the wrong identity while
// the other kept the test green.
type identityColumn struct {
	column string
	// kind is what the column holds: an id, a username, or a value the caller
	// supplies. Documentation for the reader; the assertion is on `site`.
	kind  string
	file  string
	site  string
	sites int
	why   string
}

var identityColumns = []identityColumn{
	{
		column: "user_layouts.user_id", kind: "id",
		file: "internal/server/navprefs_api.go", site: "s.userIDFor(sess.Username)", sites: 1,
		why: "the nav preference and both saved layouts. Keying on the username gave one account " +
			"two rows, one per half - found 2026-08-27 by reading the table.",
	},
	{
		column: "audit_events.actor_name", kind: "username",
		file: "internal/server/auth_login.go", site: "audit.ForLogin(username, clientIPOf(r))", sites: 1,
		why: "a login is a PRE-authentication event: it records the CLAIMED username and a null " +
			"id, because a failed login may name a user that does not exist and that is worth seeing.",
	},
	{
		column: "audit_events.actor_id", kind: "id",
		file: "internal/server/audit.go", site: "audit.ForUser(s.userIDFor(name), name, clientIPOf(r))", sites: 1,
		why: "every non-login event records the session's user id beside the username, and the " +
			"Audit page filters on both.",
	},
	{
		column: "alert_events.acknowledged_by", kind: "username",
		file: "internal/server/alerts_api.go", site: "who = sess.Username", sites: 2,
		why: "acknowledge AND un-acknowledge. Two sites is the point: one could change to the " +
			"wrong identity while the other kept this green.",
	},
	{
		column: "grants.principal_id", kind: "caller",
		file: "internal/db/grantwrite.go", site: "s.PrincipalID", sites: 2,
		why: "supplied by the caller rather than resolved here; the writer must not substitute.",
	},
	{
		column: "report_schedules.created_by", kind: "id",
		file: "internal/server/reports.go", site: "actor = s.userIDFor(q.Sess.Username)", sites: 1,
		why: "the creator whose access decides whether the schedule keeps sending; " +
			"creatorMayRead asks the grant graph with it, which is keyed by user id.",
	},
	{
		column: "cfg_templates.created_by", kind: "id",
		file: "internal/server/cfgmgmt.go", site: "CreatedBy: s.userIDFor(sess.Username)}", sites: 1,
		why: "a template made in the editor. The column is the user id, as report_schedules' is; " +
			"the Library and History name the author through it.",
	},
	{
		column: "cfg_templates.created_by", kind: "id",
		file: "internal/server/cfgmgmt.go", site: "c.CreatedBy = id, s.userIDFor(sess.Username)", sites: 1,
		why: "a clone (Customise, Duplicate) belongs to whoever cloned it, not to the source's author.",
	},
	{
		column: "cfg_templates.created_by", kind: "id",
		file: "internal/server/cfgrouter.go", site: "CreatedBy: s.userIDFor(sess.Username)}", sites: 1,
		why: "a template captured from a router: the third writer, and the one furthest from the editor.",
	},
	{
		column: "cfg_runs.created_by", kind: "id",
		file: "internal/server/cfgjob.go", site: "CreatedBy: s.userIDFor(r.actor.Username)}", sites: 1,
		why: "who started a deploy, recorded before anything is sent. The job re-checks that same " +
			"person before every router, by the session it keeps, not by this column.",
	},
	{
		column: "ztp_devices.created_by, ztp_batches.created_by", kind: "id",
		file: "internal/server/ztp_api.go", site: "CreatedBy: s.userIDFor(sess.Username)}", sites: 2,
		why: "who pre-provisioned a device, and who made a generic script. A device's template is " +
			"deployed AS this user when it calls home, re-checked as a global administrator by id.",
	},
	{
		column: "ztp_devices.created_by", kind: "id",
		file: "internal/server/ztp_api.go", site: "d.CreatedBy = s.userIDFor(sess.Username)", sites: 1,
		why: "approving a device that called home unannounced: the approver's deploy, so the " +
			"column moves to them. The id, because ztpActor resolves it back to a user.",
	},
	{
		column: "ztp_devices.created_by", kind: "caller",
		file: "internal/server/ztp_enrol.go", site: "CreatedBy: b.CreatedBy", sites: 1,
		why: "a device calling home on a generic script is held under the batch's creator until " +
			"someone approves it; copied, never re-resolved, so it stays an id.",
	},
	{
		column: "user_device_layouts.user_id, user_layouts.user_id", kind: "id",
		file: "internal/server/dashlayouts_api.go", site: "user := s.layoutUser(sess)", sites: 3,
		why: "a person's dashboard arrangement for one device, its Reset, and Save as my " +
			"default (#181). The id, as the nav preference's row is, so a rename keeps them.",
	},
	{
		column: "dashboard_layouts.created_by, dashboard_layouts.updated_by", kind: "id",
		file: "internal/server/dashlayouts_api.go", site: ", s.layoutUser(sess))", sites: 2,
		why: "who made and who last changed a named dashboard layout (#181): create and update.",
	},
	{
		column: "sso_identities.user_id", kind: "id",
		file: "internal/server/sso_login.go", site: "UpsertSSOIdentity(row.ID, v.Subject, userID)",
		sites: 1,
		why: "the binding between an identity provider's `sub` and a local account. The id, " +
			"because every later sign-in resolves it straight into a session and a grant - a " +
			"username here would rebind the moment somebody renamed an account.",
	},
	{
		column: "grants.principal_id", kind: "id",
		file: "internal/server/sso_login.go", site: "PrincipalID: userID", sites: 1,
		why: "the grant an SSO sign-in rewrites from the role mapping, on EVERY sign-in. The " +
			"same column principals writes, reached by a second path - which is exactly the " +
			"case the header warns is invisible to a round-trip test.",
	},
	{
		column: "grants.created_by", kind: "caller",
		file: "internal/db/grantwrite.go", site: "s.CreatedBy", sites: 2,
		why: "as above, and distinct from principal_id - swapping them is silent.",
	},
	{
		column: "cred_profiles.created_by", kind: "id",
		file: "internal/server/credprof_api.go", site: "row.CreatedBy = s.userIDFor(sess.Username)",
		sites: 1,
		why: "who made a credential profile. The id, as cfg_templates.created_by is, and it is " +
			"NOT re-resolved on an edit: an edit changes what a profile is, never who made it.",
	},
	{
		column: "cred_profile_links.linked_by, cred_profile_sites.linked_by", kind: "id",
		file: "internal/server/credprof_api.go", site: "by := s.userIDFor(sess.Username)", sites: 2,
		why: "who asked for a profile to go on a router, and who linked the SITE that puts it " +
			"on one. Both are the audit actor for the apply, which may happen hours later on a " +
			"device that was switched off - so a username here would render the trail against " +
			"whoever holds that name now. TWO SITES IS THE POINT: the site writer was added " +
			"second and this ledger is what noticed.",
	},
	{
		column: "cred_profile_links.linked_by", kind: "caller",
		file: "internal/server/credprof_job.go", site: `LinkCredProfile(profileID, rid, "site", by)`,
		sites: 1,
		why: "a link the reconciler derives from a site membership inherits the id of whoever " +
			"linked the site, rather than resolving anything itself - nobody presses a button " +
			"when a router joins a site, and an apply with no actor is a login appearing on a " +
			"device with nobody named.",
	},
	{
		column: "audit_events.actor_name", kind: "username",
		file: "internal/server/credprof_job.go", site: "s.usernameForID(l.LinkedBy)", sites: 1,
		why: "the reconciler resolves the linking user's ID back to a name, because actor_id " +
			"holds the id and actor_name holds the username - the split this ledger exists " +
			"for, reached here by the only path in the app that goes id-to-name.",
	},
}

func TestIdentityColumns(t *testing.T) {
	root := repoRoot(t)

	for _, c := range identityColumns {
		full := filepath.Join(root, c.file)
		b, err := os.ReadFile(full)
		if err != nil {
			t.Errorf("%s: %s does not exist - the entry names a file that has moved or been "+
				"deleted", c.column, c.file)
			continue
		}
		// Comments are stripped so this file's own prose, and the call site
		// quoted in a comment beside the code, cannot count as a writer.
		var code strings.Builder
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "//") {
				continue
			}
			code.WriteString(line)
			code.WriteString("\n")
		}
		found := strings.Count(code.String(), c.site)
		if found != c.sites {
			t.Errorf("%s (%s): %s has %d site(s) passing %q, recorded as %d.\n"+
				"    Either a writer was ADDED - check it passes the same kind of identity - or "+
				"one changed and now writes the wrong one.\n    %s",
				c.column, c.kind, c.file, found, c.site, c.sites, c.why)
		}
	}

	// The ledger is hand-written, so an empty or truncated one would pass in
	// silence. Twenty entries is what this port writes today.
	if len(identityColumns) < 20 {
		t.Fatalf("the ledger holds %d entries; it had 20 - entries were removed rather than "+
			"the writers being fixed", len(identityColumns))
	}
	t.Logf("%d shared identity columns checked, each at its recorded number of call sites",
		len(identityColumns))
}
