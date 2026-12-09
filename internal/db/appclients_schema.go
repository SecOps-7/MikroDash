package db

// The per-client Apps Usage history (#173), migration 43. Recorded for a
// router with Reporting on AND its own per-client switch on
// (internal/server/apps_history.go); off by default.
//
//	app_client_usage   bytes each client moved to each application on a
//	                   router, per hour, and the minutes of that hour it was
//	                   active (a bitmap)
//	app_clients        what was last known of each client: MAC, address,
//	                   lease name, DHCP hostname, when it was last seen
//
// Shared by `freshSchemaDDL` and `portMigrations[43]`, the rule
// monitorruns_schema.go gives.
//
// ── WHAT IS STORED ABOUT A DEVICE, AND WHAT IS NOT ──────────────────────────
//
// This is per-device data, and the first table here that keeps any: which
// apps a device used, how much, in which minutes, and the device's MAC,
// address, lease name and DHCP hostname (the operator's decision 2, so a
// device that has left is still named in the 30-day view). The hostname is
// the name the device gave itself in its DHCP request, not a DNS lookup.
//
// Still never stored: any name the DNS cache gave, or the destination of
// traffic an app was named for. The unnamed traffic's destinations ARE kept
// under this same switch since #176 (appunnamed.go). `app_usage` keeps the router's
// totals as before; these rows add up to it, split by client.
//
// `client` is collect.ClientKey: "mac:<mac>" where a MAC is known, else
// "ip:<address>", or "other" for the addresses past the per-minute cap.
//
// ── THE ACTIVE BITMAP ───────────────────────────────────────────────────────
//
// Bit i of `active` is minute i of the hour (bit 0 the first), set when the
// client moved at least collect.AppsActiveBytes to that app in that minute.
// Two writes of one hour OR their bitmaps, never add them, so a flush that
// repeats a minute counts it once. A client's active time in an hour is the
// population count of the OR of its apps' bitmaps: overlapping apps and
// parallel connections cannot add time.
//
// Both tables belong to a router and go with it (purge.go), and age out with
// the app usage history, on the metric retention (prune.go: the operator's
// decision 5, no setting of their own).
const appClientsDDL = `
CREATE TABLE IF NOT EXISTS app_client_usage (
          router_id TEXT    NOT NULL,
          client    TEXT    NOT NULL,
          app       TEXT    NOT NULL,
          hour      INTEGER NOT NULL,
          rx_bytes  INTEGER NOT NULL DEFAULT 0,
          tx_bytes  INTEGER NOT NULL DEFAULT 0,
          active    INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (router_id, client, app, hour)
        );
CREATE INDEX IF NOT EXISTS idx_app_client_usage_router_hour ON app_client_usage(router_id, hour);
CREATE INDEX IF NOT EXISTS idx_app_client_usage_hour ON app_client_usage(hour);
CREATE TABLE IF NOT EXISTS app_clients (
          router_id TEXT    NOT NULL,
          client    TEXT    NOT NULL,
          mac       TEXT    NOT NULL DEFAULT '',
          ip        TEXT    NOT NULL DEFAULT '',
          name      TEXT    NOT NULL DEFAULT '',
          host      TEXT    NOT NULL DEFAULT '',
          last_seen INTEGER NOT NULL,
          PRIMARY KEY (router_id, client)
        );
CREATE INDEX IF NOT EXISTS idx_app_clients_seen ON app_clients(last_seen);
`
