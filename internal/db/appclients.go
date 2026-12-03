package db

// Reading and writing the per-client Apps Usage history; see
// appclients_schema.go.

import (
	"strconv"
	"strings"
)

// AppClientUsageRow is the bytes one client moved to one application on one
// router in one hour, and the minutes of that hour it was active (bit i is
// minute i). Hour is unix milliseconds at the start of the hour.
type AppClientUsageRow struct {
	RouterID string
	Client   string
	App      string
	Hour     int64
	RxBytes  int64
	TxBytes  int64
	Active   uint64
}

// AppClientRow is what was last known of one client.
type AppClientRow struct {
	RouterID string
	Client   string
	MAC      string
	IP       string
	Name     string
	Host     string
	LastSeen int64
}

// AppClientHour is one client's hour across every app: the bytes summed and
// the active minutes OR-ed, so an overlapping app adds no time.
type AppClientHour struct {
	Client  string
	Hour    int64
	RxBytes int64
	TxBytes int64
	Active  uint64
}

// activeMask keeps the sixty minutes of an hour: a bitmap is never wider.
const activeMask = uint64(1)<<60 - 1

// AddAppClientUsage adds each row's bytes to what its hour holds and ORs its
// active minutes in, and records what is known of each client, in one
// transaction. A row with no bytes and no active minute is skipped. A
// client's name, hostname, address or MAC is replaced only by one that is not
// empty, so a device that has left keeps the last name it was seen with.
func (d *DB) AddAppClientUsage(rows []AppClientUsageRow, seen []AppClientRow) error {
	if len(rows) == 0 && len(seen) == 0 {
		return nil
	}
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	use, err := tx.Prepare(`INSERT INTO app_client_usage (router_id, client, app, hour, rx_bytes, tx_bytes, active)
	   VALUES (?, ?, ?, ?, ?, ?, ?)
	   ON CONFLICT(router_id, client, app, hour) DO UPDATE SET rx_bytes = rx_bytes + excluded.rx_bytes,
	     tx_bytes = tx_bytes + excluded.tx_bytes, active = active | excluded.active`)
	if err != nil {
		return err
	}
	defer use.Close()
	for _, r := range rows {
		rx, txb, act := max(r.RxBytes, 0), max(r.TxBytes, 0), r.Active&activeMask
		if rx == 0 && txb == 0 && act == 0 {
			continue
		}
		if _, err := use.Exec(r.RouterID, r.Client, r.App, r.Hour, rx, txb, int64(act)); err != nil {
			return err
		}
	}
	who, err := tx.Prepare(`INSERT INTO app_clients (router_id, client, mac, ip, name, host, last_seen)
	   VALUES (?, ?, ?, ?, ?, ?, ?)
	   ON CONFLICT(router_id, client) DO UPDATE SET
	     mac  = CASE WHEN excluded.mac  != '' THEN excluded.mac  ELSE mac  END,
	     ip   = CASE WHEN excluded.ip   != '' THEN excluded.ip   ELSE ip   END,
	     name = CASE WHEN excluded.name != '' THEN excluded.name ELSE name END,
	     host = CASE WHEN excluded.host != '' THEN excluded.host ELSE host END,
	     last_seen = MAX(last_seen, excluded.last_seen)`)
	if err != nil {
		return err
	}
	defer who.Close()
	for _, c := range seen {
		if _, err := who.Exec(c.RouterID, c.Client, c.MAC, c.IP, c.Name, c.Host, c.LastSeen); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// AppClientUsage is one client's hourly rows on one router with an hour in
// [from, to], oldest first.
func (d *DB) AppClientUsage(routerID, client string, from, to int64) ([]AppClientUsageRow, error) {
	rows, err := d.sql.Query(`SELECT app, hour, rx_bytes, tx_bytes, active FROM app_client_usage
	  WHERE router_id = ? AND client = ? AND hour >= ? AND hour <= ? ORDER BY hour, app`, routerID, client, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AppClientUsageRow{}
	for rows.Next() {
		r := AppClientUsageRow{RouterID: routerID, Client: client}
		var act int64
		if err := rows.Scan(&r.App, &r.Hour, &r.RxBytes, &r.TxBytes, &act); err != nil {
			return nil, err
		}
		r.Active = uint64(act)
		out = append(out, r)
	}
	return out, rows.Err()
}

// bitOrSQL is an aggregate OR of a bitmap column over a group, which SQLite
// has no function for: for each of the sixty bits, the group's MAX of that
// bit, shifted back into place. So the union of a client's apps' minutes per
// hour is computed in the query, not by reading every app's row.
func bitOrSQL(col string) string {
	parts := make([]string, 60)
	for i := range parts {
		n := strconv.Itoa(i)
		parts[i] = "(MAX((" + col + " >> " + n + ") & 1) << " + n + ")"
	}
	return strings.Join(parts, " | ")
}

// AppClientHours is every client's hours on one router in [from, to]: bytes
// summed across apps and active minutes OR-ed, oldest first.
func (d *DB) AppClientHours(routerID string, from, to int64) ([]AppClientHour, error) {
	rows, err := d.sql.Query(`SELECT client, hour, SUM(rx_bytes), SUM(tx_bytes), `+bitOrSQL("active")+`
	  FROM app_client_usage WHERE router_id = ? AND hour >= ? AND hour <= ?
	  GROUP BY client, hour ORDER BY hour, client`, routerID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AppClientHour{}
	for rows.Next() {
		var h AppClientHour
		var act int64
		if err := rows.Scan(&h.Client, &h.Hour, &h.RxBytes, &h.TxBytes, &act); err != nil {
			return nil, err
		}
		h.Active = uint64(act)
		out = append(out, h)
	}
	return out, rows.Err()
}

// AppClients is what was last known of each client on one router, by client.
func (d *DB) AppClients(routerID string) (map[string]AppClientRow, error) {
	rows, err := d.sql.Query(`SELECT client, mac, ip, name, host, last_seen FROM app_clients WHERE router_id = ?`, routerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]AppClientRow{}
	for rows.Next() {
		c := AppClientRow{RouterID: routerID}
		if err := rows.Scan(&c.Client, &c.MAC, &c.IP, &c.Name, &c.Host, &c.LastSeen); err != nil {
			return nil, err
		}
		out[c.Client] = c
	}
	return out, rows.Err()
}

// AppClientsSince is the first hour per-client usage was recorded for a
// router, 0 when none has been.
func (d *DB) AppClientsSince(routerID string) (int64, error) {
	var v *int64
	if err := d.sql.QueryRow(`SELECT MIN(hour) FROM app_client_usage WHERE router_id = ?`, routerID).Scan(&v); err != nil {
		return 0, err
	}
	if v == nil {
		return 0, nil
	}
	return *v, nil
}
