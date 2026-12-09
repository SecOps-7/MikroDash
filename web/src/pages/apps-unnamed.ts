// The Unnamed detail (#167, #176): where the traffic no app was found for
// went, by client and destination, over the last hour or a stored period.
//
// GET /api/apps/unnamed (internal/server/apps_rules.go) answers the last hour
// from the apps collector's window in memory, and the 24-hour, 7-day and
// 30-day tabs from the stored detail (internal/db/appunnamed.go), which is
// kept for a router with Per-client app history on. Each row is one client's
// traffic to one address, protocol and port, with the address's network owner
// and why it went unnamed; a stored period's rows also say when they were
// seen, and one "Other destinations (not kept)" row holds the bytes kept only
// as a total. Rows can be grouped by network owner or by port. Without the
// Clients page's grant the server sums the rows over the devices and names
// none (group "dest").
//
// No DNS name is shown: the router's cache is not a per-device log of what
// was asked, keeps no query counts, and the page reads it on the condition
// that no name leaves the server. The amounts are bytes.
//
// An administrator can pick rows and hand their networks and ports to the app
// editor (apps-manage.ts), for a new app or one that exists. The Clients
// page's copy of the dialog has no editor: it is opened for one device.

import { esc, el, pill, protoPill, fmtBytes, renderSortHeader, sortRows, type SortCol, type SortState } from '../dom';
import { fmtMonthDay, fmtTime } from '../timefmt';
import { notice } from '../confirm';
import type { AppsManage, PortRule, RulePrefill } from './apps-manage';

/** One row of GET /api/apps/unnamed. */
export interface UnnamedRow {
  dst: string; proto: string; port: string; asn: number; owner: string; reason: string;
  client: string; clientName: string; clientMac: string; rxBytes: number; txBytes: number;
  /** When a stored row was seen; all 0 on the last hour. */
  from: number; to: number; span: number;
  /** How many a grouped row covers. */
  clients: number; dests: number;
  /** The app its owner or port names now, if any (a hint, worked out when read). */
  matches: string;
}

/** The grouping asked for; "dest" is also what an Apps Usage grant alone gets. */
export type UnnamedGroup = '' | 'dest' | 'owner' | 'port';

/** GET /api/apps/unnamed. */
export interface UnnamedDetail {
  period: string; group: UnnamedGroup;
  from: number; to: number; rows: UnnamedRow[]; total: number; rxBytes: number; txBytes: number; partial: boolean;
  /** The first hour of stored detail (0: none), and when rows become daily. */
  detailSince: number; dailyBefore: number;
}

/** The tab the dialog is opened for: the last hour, or a stored period. */
export type UnnamedPeriod = 'hour' | 'day' | 'week' | 'month';

/** The rest row's reason (collect.UnnamedRest). */
export const REST = 'rest';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const PERIOD_LABEL: Record<UnnamedPeriod, string> = {
  hour: 'in the last hour', day: 'in the last 24 hours', week: 'in the last 7 days', month: 'in the last 30 days',
};

/** Ports a rule cannot claim (internal/apps webPorts). */
const WEB_PORTS = new Set([80, 443]);

/** What picked rows can name an app by: each row's network when its owner is
 *  known, else its port when that is not a web port. Rows with neither are
 *  counted, so the page can say they were left out. Pure. */
export function prefillFrom(rows: ReadonlyArray<Pick<UnnamedRow, 'asn' | 'proto' | 'port'>>): RulePrefill & { skipped: number } {
  const asns = new Set<number>();
  const ports = new Map<string, PortRule>();
  let skipped = 0;
  for (const r of rows) {
    const port = Number(r.port);
    if (r.asn > 0) asns.add(r.asn);
    else if (port > 0 && !WEB_PORTS.has(port) && (r.proto === 'tcp' || r.proto === 'udp')) {
      ports.set(r.proto + '/' + port, { proto: r.proto, from: port, to: port });
    } else skipped++;
  }
  return { asns: [...asns], ports: [...ports.values()], skipped };
}

const rowKey = (r: UnnamedRow): string => [r.client, r.dst, r.proto, r.port, r.asn, r.reason].join('|');

/** When a stored row was seen: one hour ("03-12 14:00-15:00"), one day
 *  ("03-12"), or the first to the last ("03-12 14:00 - 03-14 09:00"). "" on
 *  the last hour, which is one interval. Pure apart from the display timezone. */
export function intervalLabel(r: Pick<UnnamedRow, 'from' | 'to' | 'span'>): string {
  if (!r.span || !r.from) return '';
  const daily = r.span >= DAY;
  const at = (ts: number): string => daily ? fmtMonthDay(ts) : fmtMonthDay(ts) + ' ' + fmtTime(ts, false);
  if (r.to - r.from <= r.span) return daily ? fmtMonthDay(r.from) : at(r.from) + '-' + fmtTime(r.to, false);
  return at(r.from) + ' - ' + (daily ? fmtMonthDay(r.to - 1) : at(r.to));
}

/** The notices above the table: what the period's detail covers. Pure apart
 *  from the display timezone. */
export function coverageNotes(d: Pick<UnnamedDetail, 'period' | 'from' | 'detailSince' | 'dailyBefore'>): string[] {
  const out: string[] = [];
  if (d.period === 'hour') return out;
  if (!d.detailSince) {
    out.push('No detail is stored for this router yet: it is kept while Per-client app history is on. The total still counts it.');
    return out;
  }
  if (d.detailSince > d.from) out.push('Detail from ' + fmtMonthDay(d.detailSince) + ' ' + fmtTime(d.detailSince, false) + '; before that, totals only.');
  if (d.dailyBefore > d.from) out.push('Older than 7 days: one row per destination per day.');
  return out;
}

const REASON: Record<string, [string, 'muted' | 'warn']> = {
  'no-name': ['no DNS name', 'muted'],
  'unknown-name': ['name not known', 'warn'],
};

type Shown = UnnamedRow & { clientLabel: string; ownerLabel: string; portNum: number; key: string; total: number; interval: string };

/** The columns for a grouping, with a pick column and an interval column
 *  when they apply. Pure. */
export function unnamedColumns(group: UnnamedGroup, stored: boolean, pick: boolean): SortCol[] {
  const cols: SortCol[] = pick ? [{ label: '' }] : [];
  if (group === '') cols.push({ key: 'clientLabel', label: 'Client' });
  if (group === '' || group === 'dest') cols.push({ key: 'dst', label: 'Destination' });
  if (group !== 'owner') cols.push({ key: 'portNum', label: 'Port', cls: 'text-end' });
  if (group !== 'port') cols.push({ key: 'ownerLabel', label: 'Network owner' });
  if (group === '' || group === 'dest') cols.push({ key: 'reason', label: 'Why unnamed' });
  if (group === 'owner' || group === 'port') cols.push({ key: 'dests', label: 'Destinations', cls: 'text-end' });
  if (group !== '') cols.push({ key: 'clients', label: 'Devices', cls: 'text-end' });
  if (stored) cols.push({ key: 'from', label: 'Interval' });
  cols.push({ key: 'rxBytes', label: 'Rx', cls: 'text-end' }, { key: 'txBytes', label: 'Tx', cls: 'text-end' },
    { key: 'total', label: 'Total', cls: 'text-end' });
  return cols;
}

/** One copy of the dialog, its element ids starting with `prefix`:
 *  `appsUnnamed` on Apps Usage, `clientsUnnamed` on Clients. The app editor's
 *  controls are Apps Usage's alone and named in full, so a static check can
 *  see what binds them. */
export function initAppsUnnamed(o: {
  prefix: string;
  routerId: () => string; canEdit: () => boolean; manage?: AppsManage;
  apps?: () => Array<{ id: string; name: string }>;
}): { open(period: UnnamedPeriod, client?: { key: string; label: string }): void } {
  const id = (s: string): string => o.prefix + s;
  let detail: UnnamedDetail | null = null;
  let query = '';
  let period: UnnamedPeriod = 'hour';
  let client: { key: string; label: string } | null = null;
  let group: UnnamedGroup = '';
  let seq = 0;
  const picked = new Set<string>();
  const sort: SortState = { col: 'total', dir: 'desc' };
  const canPick = (): boolean => o.canEdit() && !!o.manage;

  function rowsShown(): Shown[] {
    const q = query.trim().toLowerCase();
    return (detail?.rows || []).map((r) => ({
      ...r, key: rowKey(r), clientLabel: r.clientName || r.client, portNum: Number(r.port) || 0, total: r.rxBytes + r.txBytes,
      ownerLabel: r.asn ? 'AS' + r.asn + (r.owner ? ' ' + r.owner : '') : '', interval: intervalLabel(r),
    })).filter((r) => !q || [r.clientLabel, r.client, r.clientMac, r.dst, r.ownerLabel, r.port, r.matches]
      .some((s) => s.toLowerCase().includes(q)));
  }

  function cell(c: SortCol, r: Shown, edit: boolean, first: boolean): string {
    const rest = r.reason === REST;
    // The rest row names itself in its first text column, whichever that is.
    if (rest && first) return '<td><span class="muted-note">Other destinations (not kept)</span></td>';
    switch (c.key) {
      case undefined:
        return '<td class="tbl-pick">' + (edit && !rest ? '<input type="checkbox" aria-label="Pick this row" data-pick="' +
          esc(r.key) + '"' + (picked.has(r.key) ? ' checked' : '') + '>' : '') + '</td>';
      case 'clientLabel':
        // The key under a name, unless it only repeats it (ip:<the address>).
        return '<td>' + esc(r.clientLabel) + (r.clientName && r.client !== 'ip:' + r.clientName
          ? '<div class="muted-note mono">' + esc(r.client) + '</div>' : '') + '</td>';
      case 'dst': return '<td class="mono">' + esc(r.dst) + '</td>';
      case 'portNum':
        return '<td class="text-end">' + (rest ? '' : '<span class="mono">' + esc(r.port || '-') + '</span> ' + protoPill(r.proto)) + '</td>';
      case 'ownerLabel':
        return '<td>' + (rest ? '' : r.ownerLabel ? esc(r.ownerLabel) : '<span class="muted-note">unknown</span>') + '</td>';
      case 'reason': {
        if (rest) return '<td></td>';
        const why = REASON[r.reason] || [r.reason, 'muted'];
        return '<td>' + pill(why[0], why[1], true) + (r.matches ? ' ' + pill('now matches ' + r.matches, 'alt', true) : '') + '</td>';
      }
      case 'dests': return '<td class="text-end mono">' + (rest ? '' : r.dests) + '</td>';
      case 'clients': return '<td class="text-end mono">' + (rest ? '' : r.clients) + '</td>';
      case 'from': return '<td class="mono">' + esc(r.interval) + '</td>';
      case 'rxBytes': return '<td class="text-end mono au-rx">' + esc(fmtBytes(r.rxBytes)) + '</td>';
      case 'txBytes': return '<td class="text-end mono au-tx">' + esc(fmtBytes(r.txBytes)) + '</td>';
      case 'total': return '<td class="text-end mono">' + esc(fmtBytes(r.total)) + '</td>';
      default: return '<td></td>';
    }
  }

  function render(): void {
    const g: UnnamedGroup = detail?.group || group;
    const stored = period !== 'hour';
    const edit = canPick();
    const cols = unnamedColumns(g, stored, edit);
    const title = el(id('Title'));
    if (title) title.textContent = 'Unnamed traffic' + (client ? ' of ' + client.label : '') + ', ' + PERIOD_LABEL[period].replace(/^in the /, '');
    const note = el(id('Note'));
    const listed = detail ? detail.rows.filter((r) => r.reason !== REST).length : 0;
    if (note) {
      const parts = ['Where the traffic no app was found for went ' + PERIOD_LABEL[period] + ': ' +
        (detail ? fmtBytes(detail.rxBytes + detail.txBytes) : '-') + '.'];
      if (detail) parts.push(...coverageNotes(detail));
      parts.push('DNS names are not shown, and there are no query counts: the router\'s DNS cache is not a per-device log of what was asked. Amounts are bytes.');
      if (g === 'dest' && group === '') parts.push('Summed over the devices: naming them needs the Clients page.');
      if (detail && detail.total > listed) parts.push('Showing the busiest ' + listed + ' of ' + detail.total + '.');
      if (detail?.partial && !stored) parts.push('Some minutes had more destinations than are kept, so a few small ones are missing here; the totals still count them.');
      if (edit) parts.push('Pick rows to name them as an app: by their network owner, or by port when the owner is unknown.');
      note.textContent = parts.join(' ');
    }
    renderSortHeader(id('Thead'), cols, sort, render);
    const body = el(id('Table'));
    if (body) {
      const rows = rowsShown();
      const n = cols.length;
      if (!detail) body.innerHTML = '<tr><td colspan="' + n + '" class="empty-state">Loading</td></tr>';
      else if (!rows.length) {
        body.innerHTML = '<tr><td colspan="' + n + '" class="empty-state">' + (query ? 'Nothing matches' : 'No unnamed traffic ' + PERIOD_LABEL[period]) + '</td></tr>';
      } else {
        // The rest row is not a destination: it stays last whatever the sort.
        const kept = sortRows(rows.filter((r) => r.reason !== REST), sort.col, sort.dir);
        const rest = rows.filter((r) => r.reason === REST);
        const firstText = cols.findIndex((c) => c.key !== undefined);
        body.innerHTML = [...kept, ...rest].map((r) => '<tr' + (r.reason === REST ? ' class="au-unnamed-rest"' : '') + '>' +
          cols.map((c, i) => cell(c, r, edit, i === firstText)).join('') + '</tr>').join('');
      }
    }
    renderAssign();
  }

  function renderAssign(): void {
    if (!o.manage) return;
    const btn = el('appsUnnamedAssign') as HTMLButtonElement | null;
    const field = el('appsUnnamedTargetField');
    const edit = canPick();
    if (btn) { btn.hidden = !edit; btn.disabled = !picked.size; }
    if (field) field.hidden = !edit;
  }

  function load(): void {
    const rid = o.routerId();
    const mine = ++seq;
    detail = null;
    render();
    if (!rid) return;
    const q = new URLSearchParams({ routerId: rid, period });
    if (client) q.set('client', client.key);
    if (group) q.set('group', group);
    fetch('/api/apps/unnamed?' + q.toString(), { credentials: 'same-origin' })
      .then((r) => r.json().then((d) => (r.ok ? d as UnnamedDetail : Promise.reject(new Error((d && d.error) || r.statusText)))))
      .then((d) => { if (mine === seq) { detail = d; render(); } })
      .catch((e: Error) => {
        if (mine !== seq) return;
        const body = el(id('Table'));
        if (body) body.innerHTML = '<tr><td colspan="12" class="empty-state">' + esc('Could not be read: ' + e.message) + '</td></tr>';
      });
  }

  function open(p: UnnamedPeriod, c?: { key: string; label: string }): void {
    period = p;
    client = c || null;
    picked.clear();
    const g = el(id('Group')) as HTMLSelectElement | null;
    if (g) g.value = group;
    // Where picked rows go: a new app, or any app there is.
    const target = o.manage ? el('appsUnnamedTarget') as HTMLSelectElement | null : null;
    if (target && o.apps) {
      target.innerHTML = '<option value="">to a new app</option>' + o.apps().slice().sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => '<option value="' + esc(a.id) + '">to ' + esc(a.name) + '</option>').join('');
    }
    el(id('Modal'))?.classList.add('open');
    load();
  }

  if (o.manage) el(id('Table'))?.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | null;
    if (!t?.dataset?.pick) return;
    if (t.checked) picked.add(t.dataset.pick); else picked.delete(t.dataset.pick);
    renderAssign();
  });
  el(id('Search'))?.addEventListener('input', (e) => { query = (e.target as HTMLInputElement).value; render(); });
  el(id('Group'))?.addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    group = v === 'owner' || v === 'port' ? v : '';
    picked.clear();
    load();
  });
  if (o.manage) el('appsUnnamedAssign')?.addEventListener('click', () => {
    if (!o.manage) return;
    const rows = (detail?.rows || []).filter((r) => r.reason !== REST && picked.has(rowKey(r)));
    const p = prefillFrom(rows);
    if (!p.asns.length && !p.ports.length) {
      void notice('Nothing to name them by', 'None of the picked rows has a known network owner or a port other than 80 or 443, so there is nothing to name them by. ' +
        'Add the app\'s domains in Manage apps instead.');
      return;
    }
    const target = (el('appsUnnamedTarget') as HTMLSelectElement | null)?.value || '';
    el(id('Modal'))?.classList.remove('open');
    o.manage.openEditor(target || null, p);
  });

  return { open };
}
