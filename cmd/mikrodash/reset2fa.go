package main

// `mikrodash reset-2fa`: the way back in when every second factor is lost (#175).
//
// ── ON THE HOST, ON PURPOSE ────────────────────────────────────────────────
//
// Somebody who can run this already owns /data: they can read the database
// and the key that seals it. So it adds no new power, and it needs no password
// or code, which is the point: it is for the day there is neither. Run it
// inside the container, where the binary and /data already are:
//
//	docker exec MikroDash mikrodash reset-2fa -user <username>
//
// An environment variable that switched two-factor sign-in off was considered
// and rejected: one left set would quietly disable it on every restart.
//
// ── THE RUNNING SERVER SEES IT AT ONCE ─────────────────────────────────────
//
// Every second-step check reads the database, so there is nothing to restart.
// The person is not signed in by this; they sign in with their password, and
// set a factor up again from My Account.

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"sort"
	"time"

	"mikrodash/internal/db"
	"mikrodash/internal/store"
)

// resetTwoFactor runs the subcommand and returns the process's exit code.
func resetTwoFactor(args []string, out io.Writer) int {
	fs := flag.NewFlagSet("reset-2fa", flag.ContinueOnError)
	fs.SetOutput(out)
	data := fs.String("data", "/data", "the MikroDash data directory")
	user := fs.String("user", "", "the username whose second factors are removed")
	list := fs.Bool("list", false, "list the users who have a second factor, and change nothing")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	st, err := store.Open(*data)
	if err != nil {
		fmt.Fprintf(out, "reset-2fa: opening %s: %v\n", *data, err)
		return 1
	}
	users, err := st.Users()
	if err != nil {
		fmt.Fprintf(out, "reset-2fa: reading users: %v\n", err)
		return 1
	}
	d, err := db.Open(*data)
	if err != nil {
		fmt.Fprintf(out, "reset-2fa: opening the database: %v\n", err)
		return 1
	}
	defer d.Close()

	if *list {
		names := []string{}
		for _, u := range users {
			if st, err := d.TwoFactorStatusFor(u.ID); err == nil && st.Any() {
				names = append(names, u.Username)
			}
		}
		sort.Strings(names)
		if len(names) == 0 {
			fmt.Fprintln(out, "No user has a second factor.")
		}
		for _, n := range names {
			fmt.Fprintln(out, n)
		}
		return 0
	}
	if *user == "" {
		fmt.Fprintln(out, "reset-2fa: give -user <username>, or -list to see who has a second factor")
		return 2
	}
	var id string
	for _, u := range users {
		if u.Username == *user {
			id = u.ID
		}
	}
	if id == "" {
		fmt.Fprintf(out, "reset-2fa: no user named %q\n", *user)
		return 1
	}
	removed, err := d.DeleteTwoFactor(id)
	if err != nil {
		fmt.Fprintf(out, "reset-2fa: %v\n", err)
		return 1
	}
	detail, _ := json.Marshal(map[string]any{"removed": removed,
		"note": "reset from the host with mikrodash reset-2fa"})
	if err := d.InsertAuditEvent(db.Event{
		TS: time.Now().UnixMilli(), ActorName: "host", Action: "users.2fa.reset",
		TargetType: "user", TargetID: id, TargetName: *user, Outcome: "ok",
		Detail: string(detail),
	}); err != nil {
		// The reset happened; only its record did not. Said, not hidden.
		fmt.Fprintf(out, "reset-2fa: removed, but the audit row could not be written: %v\n", err)
	}
	if len(removed) == 0 {
		fmt.Fprintf(out, "%s had no second factor. Nothing changed.\n", *user)
		return 0
	}
	fmt.Fprintf(out, "Removed every second factor for %s. They can sign in with their password "+
		"and set one up again from My Account.\n", *user)
	return 0
}
