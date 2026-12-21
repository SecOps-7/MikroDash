package db

// Dashboard layouts per device (#181).
//
// ── TWO TABLES, TWO OWNERS ──────────────────────────────────────────────────
//
// `dashboard_layouts` is the shared library: named arrangements ("Router",
// "Switch") a device can be assigned in its settings. The assignment itself is
// on the device record in routers.json, not here, because it is a device
// setting and goes when the device does.
//
// `user_device_layouts` is one person's arrangement for one device: what they
// last left the Dashboard looking like on it. Every drag writes here, never to
// the library, so moving a card cannot change anybody else's view.
//
// A person's default is still the `user_layouts` row of kind 'dashboard'.
//
// ── created_by, updated_by AND user_id ARE USER IDS ─────────────────────────
//
// The rule every identity column follows (CLAUDE.md, and
// internal/verify/identity_test.go): a rename must not detach a person from
// what they saved.
//
// ── AN ID IS NEVER REUSED ───────────────────────────────────────────────────
//
// AUTOINCREMENT, because a device names its layout by id in routers.json and
// a delete leaves that name behind (it then reads as none). Plain INTEGER
// PRIMARY KEY hands the highest deleted id to the next insert, which would
// silently give those devices somebody's new layout.
//
// ── data IS OPAQUE ──────────────────────────────────────────────────────────
//
// `{"cards": [...]}`, the shape the dashboard route has always stored. Nothing
// here reads inside it, and a corrupt blob reads as nil, as `Layout` explains.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const dashLayoutsDDL = `
CREATE TABLE IF NOT EXISTS dashboard_layouts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  data       TEXT    NOT NULL,
  created_by TEXT    NOT NULL,
  updated_by TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_device_layouts (
  user_id    TEXT    NOT NULL,
  router_id  TEXT    NOT NULL,
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, router_id)
);
`

// ErrLayoutNameTaken is a create or rename onto a name another layout has,
// compared without case.
var ErrLayoutNameTaken = errors.New("a layout with that name already exists")

// DashLayout is one named layout.
type DashLayout struct {
	ID        int64
	Name      string
	Data      json.RawMessage // nil when the stored blob is not valid JSON
	CreatedBy string
	UpdatedBy string
	CreatedAt int64
	UpdatedAt int64
}

func (d *DB) open() error {
	if d == nil || d.sql == nil {
		return errors.New("db not open")
	}
	return nil
}

func validBlob(s string) json.RawMessage {
	if !json.Valid([]byte(s)) {
		return nil
	}
	return json.RawMessage(s)
}

// DashLayouts lists the library by name.
func (d *DB) DashLayouts() ([]DashLayout, error) {
	if err := d.open(); err != nil {
		return nil, err
	}
	rows, err := d.sql.Query(`SELECT id, name, data, created_by, updated_by, created_at, updated_at
		FROM dashboard_layouts ORDER BY name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DashLayout{}
	for rows.Next() {
		var l DashLayout
		var data string
		if err := rows.Scan(&l.ID, &l.Name, &data, &l.CreatedBy, &l.UpdatedBy, &l.CreatedAt, &l.UpdatedAt); err != nil {
			return nil, err
		}
		l.Data = validBlob(data)
		out = append(out, l)
	}
	return out, rows.Err()
}

// DashLayoutByID reads one named layout, or nil when there is none.
func (d *DB) DashLayoutByID(id int64) (*DashLayout, error) {
	if err := d.open(); err != nil {
		return nil, err
	}
	var l DashLayout
	var data string
	err := d.sql.QueryRow(`SELECT id, name, data, created_by, updated_by, created_at, updated_at
		FROM dashboard_layouts WHERE id = ?`, id).
		Scan(&l.ID, &l.Name, &data, &l.CreatedBy, &l.UpdatedBy, &l.CreatedAt, &l.UpdatedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	l.Data = validBlob(data)
	return &l, nil
}

func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

// CreateDashLayout adds a named layout and returns its id.
func (d *DB) CreateDashLayout(name string, data any, by string) (int64, error) {
	if err := d.open(); err != nil {
		return 0, err
	}
	blob, err := json.Marshal(data)
	if err != nil {
		return 0, err
	}
	now := time.Now().UnixMilli()
	res, err := d.sql.Exec(`INSERT INTO dashboard_layouts
		(name, data, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		name, string(blob), by, by, now, now)
	if isUniqueViolation(err) {
		return 0, ErrLayoutNameTaken
	}
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// UpdateDashLayout renames a layout, replaces its arrangement, or both. A nil
// name or nil data leaves that part as it is. Reports whether the layout exists.
func (d *DB) UpdateDashLayout(id int64, name *string, data any, by string) (bool, error) {
	if err := d.open(); err != nil {
		return false, err
	}
	sets := []string{"updated_by = ?", "updated_at = ?"}
	args := []any{by, time.Now().UnixMilli()}
	if name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *name)
	}
	if data != nil {
		blob, err := json.Marshal(data)
		if err != nil {
			return false, err
		}
		sets = append(sets, "data = ?")
		args = append(args, string(blob))
	}
	args = append(args, id)
	res, err := d.sql.Exec(`UPDATE dashboard_layouts SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if isUniqueViolation(err) {
		return false, ErrLayoutNameTaken
	}
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// DeleteDashLayout removes a named layout. Devices still naming it read it as
// unassigned. Reports whether it existed.
func (d *DB) DeleteDashLayout(id int64) (bool, error) {
	if err := d.open(); err != nil {
		return false, err
	}
	res, err := d.sql.Exec(`DELETE FROM dashboard_layouts WHERE id = ?`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// DeviceLayout reads one person's arrangement for one device, or nil.
func (d *DB) DeviceLayout(userID, routerID string) (json.RawMessage, error) {
	if err := d.open(); err != nil {
		return nil, err
	}
	if userID == "" || routerID == "" {
		return nil, nil
	}
	var data string
	err := d.sql.QueryRow(`SELECT data FROM user_device_layouts WHERE user_id = ? AND router_id = ?`,
		userID, routerID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return validBlob(data), nil
}

// SetDeviceLayout writes one person's arrangement for one device.
func (d *DB) SetDeviceLayout(userID, routerID string, data any) error {
	if err := d.open(); err != nil {
		return err
	}
	if userID == "" || routerID == "" {
		return errors.New("device layout: empty user or router")
	}
	blob, err := json.Marshal(data)
	if err != nil {
		return err
	}
	_, err = d.sql.Exec(`INSERT INTO user_device_layouts (user_id, router_id, data, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, router_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
		userID, routerID, string(blob), time.Now().UnixMilli())
	return err
}

// DeleteDeviceLayout is Reset: it removes one person's arrangement for one
// device. Reports whether there was one.
func (d *DB) DeleteDeviceLayout(userID, routerID string) (bool, error) {
	if err := d.open(); err != nil {
		return false, err
	}
	res, err := d.sql.Exec(`DELETE FROM user_device_layouts WHERE user_id = ? AND router_id = ?`,
		userID, routerID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// DeleteDeviceLayoutsForRouter removes everybody's arrangement for a device
// that is being deleted, so a later device cannot inherit them.
func (d *DB) DeleteDeviceLayoutsForRouter(routerID string) (int64, error) {
	if err := d.open(); err != nil {
		return 0, err
	}
	if routerID == "" {
		return 0, nil
	}
	res, err := d.sql.Exec(`DELETE FROM user_device_layouts WHERE router_id = ?`, routerID)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
