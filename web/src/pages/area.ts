// THE ONE MODULE THAT RENDERS A GENERATED PAGE.
//
// `internal/areas` declares a RouterOS menu as a page; `cmd/areagen` writes that
// declaration into `gen/areas.ts` and each page's markup shell. This fills the
// shell: the tabs, the header row, the rows, and the Add slot - for every area
// there is and every area there will be.
//
// ── IT OWNS NO WRITE PATH ───────────────────────────────────────────────────
//
// A row carries `data-id`, `data-identity` and `data-res`, and the table carries
// `data-res-rows`, so clicking one opens the resource engine's own dialog with
// its guards, its read-back, its audit row and its undo. The Add slot is the
// engine's too. There is nothing here to get wrong twice.
//
// ── COLUMNS COME FROM THE DECLARATION, VALUES FROM THE PAYLOAD ──────────────
//
// The header is the declared column order; each cell is that field's value as the
// collector sent it, and a field the router did not answer renders as a dash
// rather than as an empty cell, which reads as a value of "".
//
// ── EVERY HEADER SORTS, AND UNSORTED IS THE ROUTER'S ORDER ──────────────────
//
// A click on a column sorts it ascending, a second descending, and a third
// returns to the order the router sent, which is where every table starts. The
// state is per area and per tab, and lives here rather than in the render, so
// the periodic `area:update` redraws keep it.
//
// EXCEPT AN ORDERED RESOURCE (routing rules, IPsec policies, OSPF interface
// templates): the first row that matches decides, so the router's order IS what
// the table means, and a sorted view of it reads as a different rule set. It
// does not sort at all, as the Queues page's first-match tables do not - the
// operator's choice on 2026-09-18.
//
// ── KEY COLUMNS ARE PILLS, BY KIND ──────────────────────────────────────────
//
// `internal/areas` names a KIND per column (Table.Pills and CommonPills); the
// colours for each kind are here, once, in the hand-built pages' own pill
// styles. `PillKind` is generated from Go's list, so `PILLS` below missing a
// kind, or naming one Go does not have, fails tsc.

import type { PillTone } from '../palette';
import { t, tGo } from '../i18n';
import { el, esc, marks, resRow, renderSortHeader, sortRows, addressKey, debounce, pill, type SortCol, type SortState } from '../dom';
import { mountAdds, mountRows } from '../resource';
import { AREAS, type Area, type AreaPanel, type PillKind } from '../gen/areas';
import { actionBadge } from './firewall';
import type { Socket } from '../socket';
import type { AreaPayload, AreaRow, AreaTable, AreaGroupRowsPayload } from '../gen/payloads';

/** The tab showing on each area, by page key. Unset is the first tab, and an
 *  index past the area's tables reads as the first (tabIndex). */
const activeTab: Record<string, number> = {};

/** The last payload per area, so a tab switch redraws without waiting for a tick. */
const latest: Record<string, AreaPayload> = {};

/** The sort on each area's each tab, by `key#tab`. `col: ''` is the router's order. */
const sorts: Record<string, SortState> = {};
/** The sort each table was last DRAWN with. `renderSortHeader` flips the state
 *  before calling back, so this is how a click on a column already sorted
 *  descending is told apart from a first click, and becomes "unsorted". */
const drawn: Record<string, SortState> = {};

function sortFor(area: Area, at: number): SortState {
  const k = area.key + '#' + at;
  return (sorts[k] = sorts[k] || { col: '', dir: 'asc' });
}

/** A value to sort by: a number when the router sent one ("1500", "-3"), so 10
 *  follows 9; the string otherwise; undefined when the router sent nothing, and
 *  `sortRows` puts those first ascending and last descending. */
function sortKey(v: string | undefined): string | number | undefined {
  if (v === undefined || v === '') return undefined;
  return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
}

/** The sort keys for one column. A column holding an address anywhere sorts as
 *  addresses (`addressKey`), its other values after them as text. Decided by
 *  what the router sent rather than by a list of address columns: a list would
 *  miss the next resource's `gateway` or `remote-address`, and the value is
 *  what is being compared anyway. */
function columnKeys(rows: readonly AreaRow[], col: string): (string | number | undefined)[] {
  const keys = rows.map((r) => r.values?.[col]);
  if (!keys.some((v) => v && addressKey(v) !== undefined)) return keys.map(sortKey);
  return keys.map((v) => (v ? addressKey(v) ?? '2' + v : undefined));
}

// ── A GROUPED TABLE: A SUMMARY, AND ONE GROUP AT A TIME ────────────────────
//
// A table declared with GroupBy (Address Lists, by list) arrives as one row per
// group with its counts; a group's rows are asked for with `area:group` when it
// is opened, read filtered on the router, searched and capped on the server.
// Per area and tab: which group is open ('' for the summary), its search, and
// the last answer for it.
let sock: Socket | null = null;
const openGroup: Record<string, string> = {};
const groupSearch: Record<string, string> = {};
const groupRows: Record<string, AreaGroupRowsPayload> = {};
const groupSorts: Record<string, SortState> = {};
const groupDrawn: Record<string, SortState> = {};

/** Ask for the open group. `refresh` is a fresh router read; without it (a
 *  search) the server filters the rows it read last, because each read of a
 *  large list is seconds of router time. */
function requestGroup(area: Area, at: number, refresh: boolean): void {
  const k = area.key + '#' + at;
  if (!openGroup[k] || !sock) return;
  sock.emit('area:group', { area: area.key, resource: area.tables[at]!.resource,
    group: openGroup[k], search: groupSearch[k] || '', refresh });
}

/** Whether this viewer may write each resource, from the engine's schema answer. */
const writable: Record<string, boolean> = {};
/** Whether a row can be ADDED to each resource: an OSPF neighbour cannot, so its
 *  empty table must not tell the viewer to use an Add button that is not there. */
const creatable: Record<string, boolean> = {};

/** An IPv6 table on a router whose operator has turned IPv6 off (#172): the
 *  collector does not read it, and the page shows no tab for it. */
function tableOff(area: Area, i: number): boolean {
  return !!latest[area.key]?.tables?.[i]?.ipv6Off;
}

function tabIndex(area: Area): number {
  const at = activeTab[area.key] || 0;
  // A hidden tab is not the tab on screen: the first table is. It is never an
  // IPv6 one, because every area that has one lists its IPv4 table first.
  return at < area.tables.length && !tableOff(area, at) ? at : 0;
}

// ── HAND-BUILT PANELS ───────────────────────────────────────────────────────
//
// An area can declare panels (internal/areas' Panel): tabs after its tables
// that are not tables, drawn by a module of their own (the Containers page's
// Apps store). A panel's tab index follows the tables', so the one click
// handler serves both. The module registers here; a declared panel nobody
// registered gets no tab, and TestEveryAreaPanelIsRegistered keeps the two
// lists equal in both directions.

/** What a panel's module does when its tab is shown and when it is left. */
export interface AreaPanelHook {
  show: (host: HTMLElement) => void;
  hide?: () => void;
}

const panelHooks: Record<string, AreaPanelHook> = {};
/** The panel each area is showing, so show() runs once per visit, not per tick. */
const panelShown: Record<string, string> = {};

/** Register the module that draws `panelKey` on the area `areaKey`. */
export function registerAreaPanel(areaKey: string, panelKey: string, hook: AreaPanelHook): void {
  panelHooks[areaKey + '#' + panelKey] = hook;
}

/**
 * Show one of an area's panels, as clicking its tab would. For a module that is
 * sent to a panel from outside it (an approved assistant action); false when the
 * area has no such registered panel.
 */
export function openAreaPanel(areaKey: string, panelKey: string): boolean {
  const area = AREAS.find((a) => a.key === areaKey);
  if (!area) return false;
  const i = panelsOf(area).findIndex((p) => p.key === panelKey);
  if (i < 0) return false;
  activeTab[area.key] = area.tables.length + i;
  render(area);
  return true;
}

/** The area's panels that have a module, in declared order. */
function panelsOf(area: Area): AreaPanel[] {
  return (area.panels || []).filter((p) => panelHooks[area.key + '#' + p.key]);
}

/** The panel on screen, or null when a table is. */
function activePanel(area: Area): AreaPanel | null {
  const i = (activeTab[area.key] || 0) - area.tables.length;
  const ps = panelsOf(area);
  return i >= 0 && i < ps.length ? ps[i]! : null;
}

/** Show the active panel's slot (or the table body), and tell the modules. */
function syncPanels(area: Area, panel: AreaPanel | null): void {
  const body = el('areaBody-' + area.key);
  if (body) body.style.display = panel ? 'none' : '';
  const add = el('areaAdd-' + area.key);
  if (add) add.style.display = panel ? 'none' : '';
  // Only the registered panels: an unregistered one has no tab, and its slot
  // is hidden in the markup already.
  for (const p of panelsOf(area)) {
    const host = el('areaPanel-' + area.key + '-' + p.key);
    if (host) host.style.display = panel && p.key === panel.key ? '' : 'none';
  }
  const was = panelShown[area.key] || '';
  const now = panel ? panel.key : '';
  if (was === now) return;
  if (was) panelHooks[area.key + '#' + was]?.hide?.();
  panelShown[area.key] = now;
  const host = panel ? el('areaPanel-' + area.key + '-' + panel.key) : null;
  if (panel && host) panelHooks[area.key + '#' + panel.key]!.show(host);
}

/** A dash, not an empty cell: "the router said nothing" is not "the value is ''". */
function cell(v: string | undefined): string {
  return v === undefined || v === '' ? '<span style="color:var(--text-muted)">-</span>' : esc(v);
}

/** A status word's colour, by the vocabulary the router reports. Lower-cased and
 *  without RouterOS's trailing "..." ("searching..."), so both spellings match.
 *  A word not listed is a neutral pill: it is still a state, just not one this
 *  table knows the meaning of. */
// ARP entries report the kernel's neighbour states (reachable, stale, delay,
// probe, incomplete, failed); a pinned entry's `permanent` stays neutral.
const STATE_OK = new Set(['bound', 'full', 'established', 'running', 'synchronized', 'connected', 'reachable']);
const STATE_WARN = new Set(['searching', 'requesting', 'rebinding', 'renewing', 'stopping', 'connecting',
  'init', 'attempt', '2-way', 'exstart', 'exchange', 'loading', 'waiting', 'starting', 'stale', 'delay', 'probe',
  'incomplete']);
const STATE_BAD = new Set(['error', 'down', 'expired', 'timeout', 'failed']);

/** A flag pill: "yes" in the kind's colour, "no" neutral. The payload carries a
 *  flag as true and false, and an enum that is mostly a flag (authoritative,
 *  add-default-route) as yes and no; either is the flag, and any other value
 *  of such an enum stays text. */
const flag = (tone: PillTone) => (v: string): string => {
  if (v === 'true' || v === 'yes') return pill(t('common.yes'), tone);
  if (v === 'false' || v === 'no') return pill(t('common.no'), 'muted');
  return esc(v);
};

const PILLS: Record<PillKind, (v: string) => string> = {
  state: (v) => {
    const w = v.toLowerCase().replace(/\.+$/, '');
    return pill(v, STATE_OK.has(w) ? 'ok' : STATE_WARN.has(w) ? 'warn' : STATE_BAD.has(w) ? 'err' : 'muted');
  },
  action: (v) => actionBadge(v),
  good: flag('ok'),
  warn: flag('warn'),
  bad: flag('err'),
  info: flag('rx'),
};

/** One cell: a pill when the declaration names a kind for the column, the plain
 *  value otherwise, and the dash either way when the router sent nothing. */
function valueCell(kind: PillKind | undefined, v: string | undefined): string {
  if (v === undefined || v === '' || !kind) return cell(v);
  return PILLS[kind](v);
}

function renderTabs(area: Area): void {
  const host = el('areaTabs-' + area.key);
  if (!host) return;
  // ONE TABLE IS NOT A TAB BAR. A single tab to click is furniture.
  const panels = panelsOf(area);
  // A hidden IPv6 tab keeps its index, so a click and the tab state still name
  // the declared table; it is just not drawn.
  const shown = area.tables.filter((_, i) => !tableOff(area, i)).length;
  if (shown + panels.length < 2) {
    host.innerHTML = '';
    return;
  }
  const open = activePanel(area);
  const at = open ? area.tables.length + panels.indexOf(open) : tabIndex(area);
  // A tab is named in the language in force and carries its RouterOS menu on
  // hover; a hand-built panel has no single menu.
  const tabs = [
    ...area.tables.map((t) => ({ title: tGo('area.' + area.key + '.tab.' + t.resource, t.title), menu: t.menu })),
    ...panels.map((p) => ({ title: tGo('area.' + area.key + '.tab.' + p.key, p.title), menu: '' })),
  ];
  host.innerHTML = tabs.map((tab, i) => tableOff(area, i) ? '' :
    '<button class="stab' + (i === at ? ' active' : '') + '" type="button" role="tab"' +
    ' aria-selected="' + (i === at ? 'true' : 'false') + '"' +
    (tab.menu ? ' title="' + esc(tab.menu) + '"' : '') +
    ' data-areatab="' + esc(area.key) + '" data-areatabindex="' + i + '">' +
    esc(tab.title) + '</button>').join('');
}

/** Point the Add slot at the table on screen, and let the engine fill it. */
function syncAddSlot(area: Area): void {
  const slot = el('areaAdd-' + area.key);
  if (!slot) return;
  slot.setAttribute('data-res-add', area.tables[tabIndex(area)]!.resource);
  document.dispatchEvent(new CustomEvent('mikrodash:resmount'));
}

function render(area: Area): void {
  const body = el('areaBody-' + area.key);
  if (!body) return;
  // A PANEL ON SCREEN: its module draws it; the table body and Add wait.
  const panel = activePanel(area);
  syncPanels(area, panel);
  if (panel) {
    renderTabs(area);
    return;
  }
  const at = tabIndex(area);
  const declared = area.tables[at]!;
  const payload = latest[area.key];
  const table = payload?.tables?.[at];

  // BLUE WHEN THERE IS SOMETHING TO COUNT, as every hand-built page's count pill
  // is (`active-blue`), and the plain pill for a zero.
  const badge = el('areaBadge-' + area.key);
  if (badge) {
    // A grouped table counts its entries, not its groups: the pill says how
    // much the page holds, as it does on every other page.
    const n = table?.groupBy ? (table.groups || []).reduce((sum, g) => sum + g.count, 0) : table?.rows?.length ?? 0;
    badge.textContent = String(n);
    badge.className = 'card-badge' + (n > 0 ? ' active-blue' : '');
  }

  renderTabs(area);
  // THE ADD SLOT FOLLOWS THE TAB ON SCREEN, payload or not (#172): it was synced
  // only once rows were drawn, so on a tab still waiting for its first reading
  // the Add button kept the other tab's resource and added to the wrong menu.
  syncAddSlot(area);
  // The open group's bar (back, search) is kept across redraws so the search box
  // keeps its focus; anything else drawn here replaces it.
  if (!(table?.groupBy && openGroup[area.key + '#' + at])) body.removeAttribute('data-open-group');

  if (!payload) {
    body.innerHTML = '<div class="empty-state">' + esc(t('common.waiting')) + '</div>';
    return;
  }
  // THREE DIFFERENT SENTENCES, because they have three different fixes: the
  // account cannot read the menu, this build has no such menu, or the router
  // genuinely holds none of these.
  if (payload.denied) {
    body.innerHTML = '<div class="empty-state">' + esc(t('pages.area.denied', { resource: declared.resource })) + '</div>';
    return;
  }
  if (table?.unsupported) {
    body.innerHTML = '<div class="empty-state">' + esc(t('pages.area.unsupported')) + '</div>';
    return;
  }

  // A SETTINGS MENU (a singleton) is one row with no id of its own, so it is
  // drawn as a card - a label and a value per field - rather than as a one-row
  // table. Every line carries the row's engine attributes, so clicking any of
  // them opens the one form, which edits the one row.
  if (table?.singleton) {
    const r = table.rows?.[0];
    body.innerHTML = r
      ? '<table class="table table-vcenter mb-0"><tbody data-res-rows="' + esc(declared.resource) + '">' +
        declared.columns.map((c) =>
          '<tr' + resRow(r.id, r.identity, declared.resource) + '>' +
          '<th style="width:34%">' + esc(columnText(declared.resource, c)) + '</th>' +
          '<td>' + valueCell(declared.pills[c], r.values?.[c]) + '</td></tr>').join('') +
        '</tbody></table>'
      : '<div class="empty-state">' + esc(t('pages.area.noSettings')) + '</div>';
    syncAddSlot(area);
    return;
  }

  if (table?.groupBy) {
    renderGrouped(area, at, table, body);
    syncAddSlot(area);
    return;
  }

  drawRows(area, at, table?.rows || [], body);
  syncAddSlot(area);
}

/** A grouped table: its summary, or the one group that is open. */
function renderGrouped(area: Area, at: number, table: AreaTable, body: HTMLElement): void {
  const k = area.key + '#' + at;
  const g = openGroup[k];
  const noun = columnText(area.tables[at]!.resource, table.groupBy);
  if (!g) {
    const sort = (groupSorts[k] = groupSorts[k] || { col: '', dir: 'asc' });
    const list = (table.groups || []).map((grp, pos) => ({ grp, pos }));
    const shown = sort.col
      ? sortRows(list.map((x) => ({ ...x, k: sort.col === 'name' ? x.grp.name
        : (x.grp as unknown as Record<string, number>)[sort.col] })), 'k', sort.dir)
      : list;
    const rows = shown.map(({ grp }) =>
      '<tr data-areagroup="' + esc(grp.name) + '" data-areagroupof="' + esc(area.key) + '" style="cursor:pointer"' +
      ' title="' + esc(t('pages.area.showEntries', { group: grp.name })) + '">' +
      '<td>' + pill(grp.name, 'rx') + '</td><td>' + grp.count.toLocaleString() + '</td>' +
      '<td>' + grp.dynamic.toLocaleString() + '</td><td>' + grp.disabled.toLocaleString() + '</td></tr>').join('');
    const declared = area.tables[at]!;
    body.innerHTML = '<table class="table table-vcenter mb-0">' +
      '<thead><tr id="areaThead-' + esc(area.key) + '"></tr></thead><tbody>' +
      (rows || '<tr><td colspan="4" class="empty-state">' + emptyText(declared.resource) + '</td></tr>') + '</tbody></table>';
    groupDrawn[k] = { col: sort.col, dir: sort.dir };
    renderSortHeader('areaThead-' + area.key, [
      { key: 'name', label: () => noun }, { key: 'count', label: () => t('pages.area.entries') },
      { key: 'dynamic', label: () => t('pages.area.dynamic') }, { key: 'disabled', label: () => t('pages.area.disabled') },
    ], sort, () => {
      const was = groupDrawn[k];
      if (was && was.col === sort.col && was.dir === 'desc') sort.col = '';
      render(area);
    });
    return;
  }
  // ONE GROUP. The bar is drawn once per group, so typing in its search box is
  // not interrupted by the answer to what was typed.
  if (body.getAttribute('data-open-group') !== k + '|' + g) {
    body.setAttribute('data-open-group', k + '|' + g);
    body.innerHTML = '<div class="d-flex align-items-center flex-wrap gap-2 px-3 py-2" style="border-bottom:1px solid var(--border)">' +
      '<button class="sbtn sbtn-outline" type="button" data-areagroupback="' + esc(area.key) + '">&larr; ' +
      esc(t('pages.area.allGroups', { noun: noun.toLowerCase() })) + '</button>' + pill(g, 'rx') +
      '<input type="search" class="sform-input" style="max-width:260px;margin-left:auto" id="areaGroupSearch-' +
      esc(area.key) + '" data-areagroupsearch="' + esc(area.key) + '" placeholder="' + esc(t('common.search')) + '" autocomplete="off" value="' +
      esc(groupSearch[k] || '') + '">' +
      '<span id="areaGroupNote-' + esc(area.key) + '" style="color:var(--text-muted);font-size:.75rem"></span></div>' +
      '<div id="areaGroupTable-' + esc(area.key) + '"><div class="empty-state">' + esc(t('common.loading')) + '</div></div>';
  }
  const host = el('areaGroupTable-' + area.key);
  const note = el('areaGroupNote-' + area.key);
  const reply = groupRows[k];
  if (!host) return;
  if (!reply || reply.group !== g) {
    host.innerHTML = '<div class="empty-state">' + esc(t('common.loading')) + '</div>';
    if (note) note.textContent = '';
    return;
  }
  if (reply.error) {
    host.innerHTML = '<div class="empty-state">' +
      esc(t('pages.area.groupError', { noun: noun.toLowerCase(), error: reply.error })) + '</div>';
    if (note) note.textContent = '';
    return;
  }
  // THE COUNT IS THE TRUTH, the rows a window on it: 500 of 37,111 says so.
  if (note) {
    const vars = { shown: reply.rows.length.toLocaleString(), total: reply.total.toLocaleString() };
    note.textContent = reply.total > reply.rows.length
      ? (reply.search ? t('pages.area.showingMatches', vars) : t('pages.area.showing', vars))
      : reply.search ? t('pages.area.matching', { count: reply.total, total: vars.total })
        : t('pages.area.total', { count: reply.total, total: vars.total });
  }
  drawRows(area, at, reply.rows, host);
}

/** A table of rows with the engine's attributes: sortable headers, pills, the
 *  dimmed disabled rows and, for an ordered resource, the move arrows. */
function drawRows(area: Area, at: number, list: AreaPayload['tables'][number]['rows'], host: HTMLElement): void {
  const declared = area.tables[at]!;
  // AN ORDERED RESOURCE (routing rules) gets the reorder arrows the Firewall page
  // draws, named `data-res-move` so the resource engine owns the move: the first
  // rule that matches decides, so position is part of what a row does. A viewer
  // who may not write gets none. Its headers carry no sort key, so they do not
  // sort, and the table is always in the router's order.
  const arrows = declared.ordered && writable[declared.resource];
  const sort = sortFor(area, at);
  const sorted = !declared.ordered && sort.col !== '';
  const cols: SortCol[] = [
    ...(arrows ? [{ label: () => '', style: 'width:1%' }] : []),
    ...declared.columns.map((c) => declared.ordered
      ? { label: () => columnText(declared.resource, c) }
      : { key: c, label: () => columnText(declared.resource, c) }),
  ];
  const last = list.length - 1;
  const move = (pos: number): string => '<td style="white-space:nowrap">' +
    '<button class="fw-move" data-res-move="up" title="' + esc(t('common.moveUp')) + '"' + (pos === 0 ? ' disabled' : '') + '>&#9650;</button>' +
    '<button class="fw-move" data-res-move="down" title="' + esc(t('common.moveDown')) + '"' + (pos === last ? ' disabled' : '') + '>&#9660;</button></td>';
  const keys = sorted ? columnKeys(list, sort.col) : [];
  const shown = sorted
    ? sortRows(list.map((r, pos) => ({ k: keys[pos], r, pos })), 'k', sort.dir)
    : list.map((r, pos) => ({ r, pos }));
  // A DISABLED OR INVALID ROW IS DIMMED, as the hand-built pages dim theirs:
  // almost every RouterOS menu has `disabled`, and `invalid` is the router saying
  // a row refers to something that is gone. The column still says which.
  const rows = shown.map(({ r, pos }) =>
    '<tr' + (r.values?.disabled === 'true' || r.values?.invalid === 'true' ? ' style="opacity:.55"' : '') +
    resRow(r.id, r.identity, declared.resource) + '>' + (arrows ? move(pos) : '') +
    declared.columns.map((c) => '<td>' + valueCell(declared.pills[c], r.values?.[c]) + '</td>').join('') +
    '</tr>').join('');

  host.innerHTML = '<table class="table table-vcenter mb-0">' +
    '<thead><tr id="areaThead-' + esc(area.key) + '"></tr></thead>' +
    '<tbody data-res-rows="' + esc(declared.resource) + '">' +
    (rows || '<tr><td colspan="' + (declared.columns.length + (arrows ? 1 : 0)) + '" class="empty-state">' +
      emptyText(declared.resource) + '</td></tr>') +
    '</tbody></table>';
  drawn[area.key + '#' + at] = { col: sort.col, dir: sort.dir };
  renderSortHeader('areaThead-' + area.key, cols, sort, () => {
    // The helper has already moved the state: a click on the column that was
    // drawn descending has just flipped it to ascending, and means "unsorted".
    const was = drawn[area.key + '#' + at];
    if (was && was.col === sort.col && was.dir === 'desc') sort.col = '';
    render(area);
  });
}

/**
 * A column header from a field name: `nextPool` reads as "Next Pool".
 *
 * The RESOURCE's own labels are the better source and the browser does not have
 * them - `res:schema` carries them, but only once a form has been opened, which
 * is after the table has been drawn. Splitting the camelCase name is the honest
 * approximation, and it is what the field is called in the tool catalogue too.
 */
function columnLabel(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Columns whose header is the camelCase split and NOT the resource's own label
 * (`Src Address` where the form says "Source"). The header's English did not change
 * when headers were translated, so these keep their wording under keys of their own.
 * Every other column takes the resource field's Go label, which is translated with
 * the forms and is the same English as the split. `web/test/area-columns.test.ts`
 * holds both halves: a column in neither place fails.
 */
const SPLIT_HEADERS: Record<string, () => string> = {
  'arp.macAddress': () => t('pages.area.col.macAddress'),
  'certificate.expiresAfter': () => t('pages.area.col.expiresAfter'),
  'clock.dstActive': () => t('pages.area.col.dstActive'),
  'clock.gmtOffset': () => t('pages.area.col.gmtOffset'),
  'clock.timeZoneAutodetect': () => t('pages.area.col.timeZoneAutodetect'),
  'clock.timeZoneName': () => t('pages.area.col.timeZoneName'),
  'container.remoteImage': () => t('pages.area.col.remoteImage'),
  'container.restartCount': () => t('pages.area.col.restartCount'),
  'containerConfig.layerDir': () => t('pages.area.col.layerDir'),
  'containerConfig.memoryCurrent': () => t('pages.area.col.memoryCurrent'),
  'containerConfig.registryUrl': () => t('pages.area.col.registryUrl'),
  'containerConfig.tmpdir': () => t('pages.area.col.tmpdir'),
  'containerConfig.username': () => t('common.username'),
  'containerMount.dst': () => t('pages.area.col.dst'),
  'containerMount.src': () => t('pages.area.col.src'),
  'dhcpNetwork.address': () => t('pages.area.col.address'),
  'dhcpNetwork.dnsServer': () => t('pages.area.col.dnsServer'),
  'dhcpv6Binding.duid': () => t('pages.area.col.duid'),
  'dhcpv6Binding.iaType': () => t('pages.area.col.iaType'),
  'dhcpv6Binding.iaid': () => t('pages.area.col.iaid'),
  'dhcpv6Client.poolName': () => t('pages.area.col.poolName'),
  'ifList.builtin': () => t('pages.area.col.builtin'),
  'ipService.name': () => t('common.name'),
  'ipService.proto': () => t('pages.area.col.proto'),
  'ipsecIdentity.authMethod': () => t('pages.area.col.authMethod'),
  'ipsecIdentity.myId': () => t('pages.area.col.myId'),
  'ipsecIdentity.remoteId': () => t('pages.area.col.remoteId'),
  'ipsecPolicy.dstAddress': () => t('pages.area.col.dstAddress'),
  'ipsecPolicy.ph2State': () => t('pages.area.col.ph2State'),
  'ipsecPolicy.srcAddress': () => t('pages.area.col.srcAddress'),
  'ipv6Nd.advertiseDns': () => t('pages.area.col.advertiseDns'),
  'ipv6Nd.managedAddressConfiguration': () => t('pages.area.col.managedAddressConfiguration'),
  'ipv6Nd.raInterval': () => t('pages.area.col.raInterval'),
  'ipv6Nd.raLifetime': () => t('pages.area.col.raLifetime'),
  'ipv6Neighbor.macAddress': () => t('pages.area.col.macAddress'),
  'logAction.isDefault': () => t('pages.area.col.isDefault'),
  'logAction.remote': () => t('pages.area.col.remote'),
  'logRule.isDefault': () => t('pages.area.col.isDefault'),
  'ntpClient.vrf': () => t('pages.area.col.vrf'),
  'ntpServer.iburst': () => t('pages.area.col.iburst'),
  'ospfArea.areaId': () => t('pages.area.col.areaId'),
  'ospfInstance.routerId': () => t('pages.area.col.routerId'),
  'ospfNeighbor.adjacency': () => t('pages.area.col.adjacency'),
  'ospfNeighbor.routerId': () => t('pages.area.col.routerId'),
  'ospfTemplate.type': () => t('pages.area.col.type'),
  'routingRule.dstAddress': () => t('pages.area.col.dstAddress'),
  'routingRule.srcAddress': () => t('pages.area.col.srcAddress'),
  'routingTable.fib': () => t('pages.area.col.fib'),
  'scheduler.runCount': () => t('pages.area.col.runCount'),
  'script.runCount': () => t('pages.area.col.runCount'),
  'snmp.engineId': () => t('pages.area.col.engineId'),
  'vrrp.vrid': () => t('pages.area.col.vrid'),
  'wgInterface.mtu': () => t('pages.area.col.mtu'),
};

/** A column's header in the language in force. */
export function columnText(resource: string, name: string): string {
  const own = SPLIT_HEADERS[resource + '.' + name];
  return own ? own() : tGo('res.' + resource + '.field.' + name + '.label', columnLabel(name));
}

/** The empty table's sentence: the Add hint only for a viewer who may add. */
function emptyText(resource: string): string {
  if (!(writable[resource] && creatable[resource] !== false)) return esc(t('pages.area.empty'));
  const m = marks({ add: '<strong>' + esc(t('common.add')) + '</strong>' });
  return m.html(t('pages.area.emptyAdd', m.vars));
}

/**
 * The nav entry for each area, composed into its declared group.
 *
 * GENERATED RATHER THAN WRITTEN INTO shell.html, because the shell is a fixed
 * document and an area is not: forty areas would be forty hand-edits of one file,
 * and the entry would be the half somebody forgets. `applyPageVisibility` then
 * hides or shows it exactly as it does a hand-built page's.
 *
 * ── CALLED BY main.ts BEFORE wireNav, AND ONLY THERE ────────────────────────
 *
 * `wireNav` binds a click listener to each `.nav-item` that exists when it runs.
 * This was called from `initAreaPages`, two hundred lines later, so every
 * generated entry appeared in the nav and did nothing when clicked: the pages
 * were reachable only by URL, which is how every check had opened them. Found
 * on 2026-09-18 clicking Address Lists. `web/test/area-nav-wired.test.ts` pins
 * the order.
 */
/**
 * A router switch. Every table here holds the LEFT router's rows, groups and
 * permissions, and would draw them under the new router's name until its first
 * payload. Forgotten, and each area redrawn as waiting; the permissions are
 * asked again on `router:switched` (resource.ts), and until then nothing is
 * writable.
 */
export function resetAreaPages(): void {
  for (const m of [latest, openGroup, groupSearch, groupRows, writable, creatable] as Record<string, unknown>[]) {
    for (const k of Object.keys(m)) delete m[k];
  }
  for (const area of AREAS) render(area);
}

export function mountAreaNav(): void {
  for (const area of AREAS) {
    paintTitle(area);
    if (document.querySelector('.nav-item[data-page="' + area.key + '"]')) continue;
    const group = document.querySelector('#navgrp-' + area.navGroup);
    if (!group) continue;
    const a = document.createElement('a');
    a.className = 'nav-item';
    a.setAttribute('data-page', area.key);
    a.setAttribute('data-cat', area.navGroup);
    a.setAttribute('href', '#');
    // THE ICON IS THE AREA'S OWN, declared beside it in internal/areas and
    // generated into gen/areas.ts. It is written unescaped because it is markup,
    // and that is safe only because it is a build-time constant: nothing a
    // router sends ever reaches it. The title is data-shaped, so it is escaped.
    a.innerHTML = '<span class="nav-icon"><svg viewBox="0 0 24 24">' + area.icon +
      '</svg></span><span class="nav-label">' + esc(areaNavTitle(area)) + '</span>';
    // The RouterOS menu on hover, for an area that has one menu: titleNav writes it.
    if (area.menu) a.setAttribute('data-menu', area.menu);
    group.appendChild(a);
  }
  titleNav();
}

/**
 * EVERY NAV ENTRY'S TOOLTIP: its label in the language in force, then the RouterOS
 * menu the page is (`data-menu`), where it is one menu.
 *
 * The label because the open rail is 190px and a long translation ends in an
 * ellipsis there ("Тест пропускной способности"); the menu so that a translated
 * label can still be matched to WinBox's. Hand-built entries carry `data-menu` in
 * shell.html, generated ones get it from mountAreaNav. Written after the labels:
 * at mount, and on a language change from relabelAreaNav, which runs after
 * applyI18n has rewritten the hand-built labels.
 */
export function titleNav(): void {
  for (const item of document.querySelectorAll('.nav-item[data-page], .nav-group-hdr')) {
    const label = item.querySelector('.nav-label')?.textContent?.trim() ?? '';
    const text = [label, item.getAttribute('data-menu') ?? ''].filter(Boolean).join(' · ');
    if (text) item.setAttribute('title', text);
  }
}

/** The page's own heading: the shell leaves it empty, as its text is Go text with a
 *  catalog key (see cmd/areagen), written here in the language in force. */
function paintTitle(area: Area): void {
  const h = document.querySelector('[data-area-title="' + area.key + '"]');
  if (h) h.textContent = areaNavTitle(area);
}

/** Every generated page's heading, for a page that mounts the areas without the
 *  nav (the shared view, entry/share.ts): mountAreaNav paints them in the app. */
export function paintAreaTitles(): void {
  for (const area of AREAS) paintTitle(area);
}

/** The nav's name for a generated page. `page.<key>.title` is generated beside the
 *  page list; until a language has it, the English the page declares shows. */
function areaNavTitle(area: Area): string {
  return tGo('page.' + area.key + '.title', area.title);
}

/** The generated pages' nav labels, written again after a language change. */
export function relabelAreaNav(): void {
  for (const area of AREAS) {
    const label = document.querySelector('.nav-item[data-page="' + area.key + '"] .nav-label');
    if (label && !label.hasAttribute('data-i18n')) label.textContent = areaNavTitle(area);
    paintTitle(area);
    // Everything the page draws itself (tab strip, headers, empty and group text, counts) is
    // written again from the payload it already holds. A page not mounted returns early.
    render(area);
  }
  titleNav();
}

export function initAreaPages(socket: Socket, isVisible: (page: string) => boolean): void {
  if (AREAS.length === 0) return;
  sock = socket;
  mountAdds(socket);
  mountRows(socket);

  document.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement | null)?.closest?.('[data-areatab]');
    if (!b) return;
    const key = b.getAttribute('data-areatab') || '';
    const area = AREAS.find((a) => a.key === key);
    if (!area) return;
    activeTab[key] = Number(b.getAttribute('data-areatabindex') || 0);
    render(area);
  });

  // A GROUP OPENED, OR THE SUMMARY BACK.
  document.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement | null;
    const row = t?.closest?.('[data-areagroup]');
    const back = t?.closest?.('[data-areagroupback]');
    const key = row?.getAttribute('data-areagroupof') || back?.getAttribute('data-areagroupback') || '';
    const area = AREAS.find((a) => a.key === key);
    if (!area) return;
    const k = area.key + '#' + tabIndex(area);
    openGroup[k] = row ? row.getAttribute('data-areagroup') || '' : '';
    groupSearch[k] = '';
    delete groupRows[k];
    render(area);
    requestGroup(area, tabIndex(area), true);
  });

  // THE SEARCH RUNS ON THE SERVER, a moment after typing stops.
  const searchFor: Record<string, () => void> = {};
  document.addEventListener('input', (ev) => {
    const box = ev.target as HTMLInputElement | null;
    const key = box?.getAttribute?.('data-areagroupsearch');
    const area = key ? AREAS.find((a) => a.key === key) : undefined;
    if (!area || !box) return;
    groupSearch[area.key + '#' + tabIndex(area)] = box.value;
    (searchFor[area.key] = searchFor[area.key] || debounce(() => requestGroup(area, tabIndex(area), false), 300))();
  });

  // AN ANSWER COUNTS ONLY FOR THE GROUP AND SEARCH ON SCREEN: a slow answer to
  // an earlier keystroke must not overwrite the one after it.
  socket.on('area:grouprows', (d) => {
    const area = AREAS.find((a) => a.key === d.area);
    if (!area) return;
    const at = area.tables.findIndex((t) => t.resource === d.resource);
    const k = area.key + '#' + at;
    if (at < 0 || openGroup[k] !== d.group || (groupSearch[k] || '') !== d.search) return;
    groupRows[k] = d;
    if (isVisible(area.key) && tabIndex(area) === at) render(area);
  });

  // AFTER A WRITE, the open group is read again: an edited comment changes no
  // count, so no area:update would come to refresh it.
  socket.on('res:ok', (d) => {
    for (const area of AREAS) {
      const at = tabIndex(area);
      if (area.tables[at]?.resource === d?.resource && isVisible(area.key)) requestGroup(area, at, true);
    }
  });

  socket.on('area:update', (d) => {
    if (!d || !d.area) return;
    const area = AREAS.find((a) => a.key === d.area);
    if (!area) return;
    latest[d.area] = d;
    if (isVisible(d.area)) {
      render(area);
      // The summary moved, so the open group may have too.
      requestGroup(area, tabIndex(area), true);
    }
  });

  // The page draws its empty state from `permitted`; every gate is re-checked
  // server-side against a fresh read regardless.
  socket.on('res:schema', (d) => {
    if (!d || !d.key) return;
    const owns = AREAS.some((a) => a.tables.some((t) => t.resource === d.key));
    if (!owns) return;
    writable[d.key] = !!d.permitted;
    creatable[d.key] = d.creatable !== false;
    for (const area of AREAS) {
      if (isVisible(area.key)) render(area);
    }
  });

  document.addEventListener('mikrodash:pagechange', (e) => {
    const key = (e as CustomEvent).detail;
    const area = AREAS.find((a) => a.key === key);
    if (!area) return;
    render(area);
    syncAddSlot(area);
  });
}
