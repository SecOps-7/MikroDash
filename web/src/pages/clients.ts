// The Clients page (#173): every device with traffic over a period, and one
// device's usage by application or category.
//
// It was a view on Apps Usage and is its own page so it is its own grant: the
// page key `clients` is what "may see each device's usage" means, and every
// read here is gated on it (internal/server/apps_rules.go). Migration 44
// carried every stored Apps Usage grant onto it. Never on a shared link.
//
// ── TWO VIEWS, ONE PAGE ─────────────────────────────────────────────────────
//
//   THE LIST    GET /api/apps/clients?period=: the last hour from the apps
//               collector's window, a stored period from the per-client
//               history. Read again at every `apps:update` on the Last hour.
//   A CLIENT    clicked from the list: its breakdown by Applications or
//               Categories, from GET /api/apps/live?client= on the Last hour
//               (again at every reading) and GET /api/apps/history?client= on
//               a stored tab. The client survives a change of period and the
//               period a change of client; "All clients" goes back.
//
// A client is a device key ("mac:..." or "ip:..."), the same on every tab. The
// breakdown is drawn with Apps Usage's own views and rows (apps.ts), so the two
// pages cannot disagree about what an app's row says.
//
// ESTIMATED ACTIVE TIME is shown here and nowhere else (the operator's
// decision 9), with the rule and its limits in its tooltip (ACTIVE_TIP). The
// stored tabs need the router's Per-client app history switch (Devices ->
// edit); the page says when it is off, and since when it has recorded.

import type { Socket } from '../socket';
import type { AppUsagePayload } from '../gen/payloads';
import type { PillTone } from '../palette';
import { esc, el, fmtBytes, sparkPoints, renderSortHeader, sortRows, type SortCol, type SortState } from '../dom';
import { fmtMonthDay, fmtTime } from '../timefmt';
import { initAppsUnnamed, type UnnamedPeriod } from './apps-unnamed';
import {
  hourView, historyView, categoryRows, appRow, catRow, shareCell, badge, rates, call, catLabel, paintRing, ringSlices,
  toneColour, tilesThatFit, watchTiles, tableApps, UNNAMED_ID,
  COLS, CAT_COLS, SPAN, EMPTY_HISTORY, type AppHistory, type AppsView, type AppsPeriod,
} from './apps';

/** The tones the ring and the tiles take, in turn, busiest client first:
 *  palette roles, no new colours. As the Apps Usage Clients view had them. */
export const CLIENT_TONES: readonly PillTone[] = ['rx', 'tx', 'alt', 'warn', 'pink', 'ok', 'err'];

/** One client over a period: GET /api/apps/clients. */
export interface ClientView {
  key: string; name: string; host: string; ip: string; mac: string;
  rxBytes: number; txBytes: number; totalBytes: number; share: number;
  activeMin: number; lastSeen: number;
  /** Its bytes in each step of the period, oldest first, for its tile. */
  spark: number[];
}

/** GET /api/apps/clients. */
export interface ClientsAnswer { clients: ClientView[]; recording: boolean; since: number }

/** What "Estimated active time" means, and what it cannot say: its tooltip. */
export const ACTIVE_TIP = 'Estimated active time: the minutes in which this device moved at least 8 KiB to the app ' +
  '(download and upload together). A device\'s total counts each minute once, however many apps it used, and ' +
  'unnamed traffic counts too. It is network activity, not screen time: background sync, auto-play and updates ' +
  'count, an app idling below 8 KiB a minute does not, and connections the router keeps no byte counters for ' +
  '(FastTrack) are not seen.';

/** Minutes as the page writes a duration: "0 min", "18 min", "1 h 25 min", "3 h". Pure. */
export function fmtActive(min: number): string {
  const m = Math.max(0, Math.round(min || 0));
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  return h + ' h' + (r ? ' ' + r + ' min' : '');
}

/** A client's label: its lease name, its hostname, its address, its MAC. Pure. */
export function clientLabel(c: Pick<ClientView, 'key' | 'name' | 'host' | 'ip' | 'mac'>): string {
  return c.name || c.host || c.ip || c.mac || c.key.replace(/^(mac|ip):/, '');
}

/** The estimated active time, with the rule in its tooltip. */
const activeHtml = (min: number): string =>
  '<span class="mono au-active" title="' + esc(ACTIVE_TIP) + '">' + esc(fmtActive(min)) + '</span>';

const LIST_COLS: SortCol[] = [
  { key: 'label', label: 'Device' },
  { key: 'ip', label: 'Address' },
  { key: 'rxBytes', label: 'Rx', cls: 'text-end' },
  { key: 'txBytes', label: 'Tx', cls: 'text-end' },
  { key: 'totalBytes', label: 'Total', cls: 'text-end' },
  { key: 'share', label: 'Share' },
  { key: 'activeMin', label: 'Est. active', cls: 'text-end' },
];

/** A client's Applications table: its estimated active time beside the share. */
const APP_COLS: SortCol[] = [...COLS, { key: 'active', label: 'Est. active', cls: 'text-end' }];

export function initClientsPage(socket: Socket, isVisible: (page: string) => boolean): void {
  let routerId = '';
  let tab = 'hour';
  let query = '';
  /** The period's clients, and for which tab and router. */
  let clients: ClientsAnswer | null = null;
  let clientsFor = '';
  let listing = false;
  let listError = '';
  /** The client whose breakdown is open ("" the list): a device key. */
  let client = '';
  /** Its breakdown by application or category. */
  let view: 'apps' | 'categories' = 'apps';
  /** Its last hour, and its stored period. */
  let hourP: AppUsagePayload | null = null;
  let stored: AppHistory | null = null;
  let fetching = false, again = false;
  const listSort: SortState = { col: 'totalBytes', dir: 'desc' };
  const appSort: SortState = { col: 'total', dir: 'desc' };
  const catSort: SortState = { col: 'total', dir: 'desc' };
  const openCats = new Set<string>();

  const arcs = new Map<string, SVGCircleElement>();
  /** Each of the busiest clients' colour, by device key: the ring and the
   *  table's share bars agree. */
  let colours = new Map<string, string>();
  const setText = (id: string, v: string): void => { const n = el(id); if (n) n.textContent = v; };
  const period = (): AppsPeriod => tab as AppsPeriod;
  const span = (): string => (tab === 'hour' ? 'in the last hour' : SPAN[period()]);

  /** The open client's breakdown as Apps Usage draws a view. */
  function current(): AppsView | null {
    if (tab === 'hour') return hourP ? hourView(hourP) : null;
    return stored ? historyView(stored, period()) : null;
  }

  // ── the list ─────────────────────────────────────────────────────────────

  function renderBadge(): void {
    const n = clients ? clients.clients.length : 0;
    const b = el('clientsBadge');
    if (!b) return;
    b.textContent = String(n);
    b.className = 'card-badge' + (n ? ' active-blue' : '');
  }

  /** Why the list is empty. */
  function emptyText(): string {
    if (listError) return 'The clients could not be read: ' + listError;
    if (!routerId) return 'Select a router to see its clients.';
    if (!clients) return 'Reading the clients.';
    if (tab === 'hour') return 'No client traffic in the last hour yet.';
    if (!clients.recording && !clients.clients.length) {
      return 'Per-client history is off for this router. Turn on Per-client app history in the router\'s settings on the Devices page.';
    }
    return 'No client usage recorded ' + SPAN[period()] + ' yet.';
  }

  /** The list's cards: the period's clients summed, the busiest, the most active. */
  function renderListCards(): void {
    const list = clients ? clients.clients : [];
    let rx = 0, tx = 0;
    for (const c of list) { rx += c.rxBytes; tx += c.txBytes; }
    const any = list.length > 0;
    setText('clientsListTotal', any ? fmtBytes(rx + tx) : '-');
    const r = el('clientsListRx'); if (r) r.innerHTML = '&darr; ' + esc(any ? fmtBytes(rx) : '-');
    const t = el('clientsListTx'); if (t) t.innerHTML = '&uarr; ' + esc(any ? fmtBytes(tx) : '-');
    setText('clientsListCount', clients ? String(list.length) : '-');
    setText('clientsListCountFoot', clients ? span() : ' ');
    const top = list.reduce<ClientView | null>((b, c) => (!b || c.totalBytes > b.totalBytes ? c : b), null);
    setText('clientsListTop', top ? clientLabel(top) : '-');
    setText('clientsListTopFoot', top ? fmtBytes(top.totalBytes) + ', ' + top.share.toFixed(0) + '% of traffic' : ' ');
    const act = list.reduce<ClientView | null>((b, c) => (c.activeMin > 0 && (!b || c.activeMin > b.activeMin) ? c : b), null);
    setText('clientsListActive', act ? clientLabel(act) : '-');
    const af = el('clientsListActiveFoot');
    if (af) af.innerHTML = act ? 'Est. active ' + activeHtml(act.activeMin) : '&nbsp;';
    renderListRing(list, rx + tx);
  }

  /** The list's ring and, beside it, the busiest clients as tiles: each
   *  client's share of the period in its tone, as the Apps Usage Clients view
   *  drew them. A tile opens that client, as a row does. */
  function renderListRing(list: ClientView[], total: number): void {
    const busiest = [...list].sort((a, b) => b.totalBytes - a.totalBytes);
    colours = new Map(busiest.map((c, i) => [c.key, toneColour(CLIENT_TONES[i % CLIENT_TONES.length]!)]));
    setText('clientsRingValue', list.length ? fmtBytes(total) : '-');
    setText('clientsRingLabel', list.length ? list.length + (list.length === 1 ? ' client' : ' clients') : 'all clients');
    const svg = el('clientsRing') as unknown as SVGSVGElement | null;
    if (svg) paintRing(svg, arcs, ringSlices(busiest.map((c) => ({ id: c.key, color: colours.get(c.key)!, total: c.totalBytes })), 0), total);
    const wrap = el('clientsTiles');
    if (!wrap) return;
    wrap.innerHTML = busiest.length ? busiest.slice(0, tilesThatFit(wrap)).map((c) =>
      '<button type="button" class="au-tile" data-client="' + esc(c.key) + '" style="--app:' + colours.get(c.key) + '">' +
        '<span class="au-tile-head"><span class="au-tile-id"><span class="au-tile-name">' + esc(clientLabel(c)) + '</span>' +
        '<span class="au-tile-who mono">' + esc(c.ip || c.mac || '') + '</span></span></span>' +
        '<span class="au-tile-rate">' + esc(fmtBytes(c.totalBytes)) + '</span>' +
        '<span class="au-tile-sub">' + rates(c.rxBytes, c.txBytes) + '</span>' +
        '<span class="au-tile-who">Est. active ' + activeHtml(c.activeMin) + '</span>' +
        (c.spark && c.spark.length > 1
          ? '<svg class="au-tile-spark" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">' +
            '<polyline points="' + sparkPoints(c.spark, 120, 28, 2) + '"/></svg>' : '') +
        '<span class="au-share" aria-hidden="true"><span style="width:' + Math.min(100, c.share).toFixed(1) + '%"></span></span>' +
      '</button>').join('')
      : '<div class="au-empty">' + esc(emptyText()) + '</div>';
  }

  function renderList(): void {
    renderListCards();
    renderSortHeader('clientsThead', LIST_COLS, listSort, renderList);
    const body = el('clientsTable');
    if (!body) return;
    const q = query.trim().toLowerCase();
    const rows = (clients ? clients.clients : []).map((c) => ({ ...c, label: clientLabel(c) }))
      .filter((c) => !q || [c.label, c.host, c.ip, c.mac].some((x) => (x || '').toLowerCase().includes(q)));
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty-state">' + esc(q && clients?.clients.length ? 'No client matches' : emptyText()) + '</td></tr>';
      return;
    }
    body.innerHTML = sortRows(rows, listSort.col, listSort.dir).map((c) => {
      const sub = [c.host && c.host !== c.label ? c.host : '', c.mac].filter(Boolean).join(' · ');
      const colour = colours.get(c.key);
      return '<tr class="au-row" data-client="' + esc(c.key) + '"' + (colour ? ' style="--app:' + colour + '"' : '') +
        ' title="Show this client\'s usage by app">' +
        '<td>' + esc(c.label) + (sub ? '<div class="muted-note mono">' + esc(sub) + '</div>' : '') + '</td>' +
        '<td class="mono au-ip">' + esc(c.ip || '-') + '</td>' +
        '<td class="text-end mono au-rx">' + esc(fmtBytes(c.rxBytes)) + '</td>' +
        '<td class="text-end mono au-tx">' + esc(fmtBytes(c.txBytes)) + '</td>' +
        '<td class="text-end mono">' + esc(fmtBytes(c.totalBytes)) + '</td>' + shareCell(c.share) +
        '<td class="text-end">' + activeHtml(c.activeMin) + '</td></tr>';
    }).join('');
  }

  // ── one client ───────────────────────────────────────────────────────────

  function renderBar(v: AppsView | null): void {
    const bar = el('clientsBar');
    if (!bar) return;
    const c = clients?.clients.find((x) => x.key === client);
    const label = c ? clientLabel(c) : client.replace(/^(mac|ip):/, '');
    const sub = c ? [c.host && c.host !== label ? c.host : '', c.ip && c.ip !== label ? c.ip : '', c.mac].filter(Boolean).join(' · ') : '';
    bar.innerHTML = '<button type="button" class="sbtn sbtn-outline is-sm" data-clientsback title="Back to every client">' +
      '&larr; All clients</button>' +
      '<span class="au-client-name">' + esc(label) + '</span>' +
      (sub ? '<span class="mono">' + esc(sub) + '</span>' : '') +
      (v ? '<span class="au-client-active">Estimated active time ' + activeHtml(v.active) + ' ' + esc(v.span) + '</span>' : '');
  }

  function renderCards(v: AppsView | null): void {
    setText('clientsTotal', v ? fmtBytes(v.rx + v.tx) : '-');
    const rx = el('clientsTotalRx'); if (rx) rx.innerHTML = '&darr; ' + esc(v ? fmtBytes(v.rx) : '-');
    const tx = el('clientsTotalTx'); if (tx) tx.innerHTML = '&uarr; ' + esc(v ? fmtBytes(v.tx) : '-');
    setText('clientsApps', v ? String(v.apps.length) : '-');
    setText('clientsAppsFoot', v ? (v.unnamed ? fmtBytes(v.unnamed) + ' unnamed' : v.span) : ' ');
    const top = v?.apps[0];
    const topEl = el('clientsTop');
    if (topEl) topEl.innerHTML = top ? '<span class="au-top">' + badge(top, 'sm') + '<span>' + esc(top.name) + '</span></span>' : '-';
    const tf = el('clientsTopFoot');
    if (tf) tf.innerHTML = top ? rates(top.rx, top.tx) : '&nbsp;';
    const a = el('clientsActive');
    if (a) a.innerHTML = v ? activeHtml(v.active) : '-';
    setText('clientsActiveFoot', v ? v.span : ' ');
  }

  function renderBreakdown(v: AppsView | null): void {
    const body = el('clientsAppsTable');
    const q = query.trim().toLowerCase();
    const waiting = (n: number): void => {
      if (body) body.innerHTML = '<tr><td colspan="' + n + '" class="empty-state">' + esc(v ? (q ? 'Nothing matches'
        : 'No app traffic ' + v.span + '.') : 'Reading this client\'s usage.') + '</td></tr>';
    };
    if (view === 'categories') {
      renderSortHeader('clientsAppsThead', CAT_COLS, catSort, render);
      if (!body) return;
      const rows = v ? categoryRows({ ...v, apps: tableApps(v) })
        .filter((c) => !q || c.label.toLowerCase().includes(q) || c.apps.some((x) => x.name.toLowerCase().includes(q)))
        .map((c) => ({ ...c, count: c.apps.length })) : [];
      if (!rows.length) { waiting(CAT_COLS.length); return; }
      body.innerHTML = sortRows(rows, catSort.col, catSort.dir).map((c) => catRow(c, openCats.has(c.id), v!.hour)).join('');
      return;
    }
    renderSortHeader('clientsAppsThead', APP_COLS, appSort, render);
    if (!body) return;
    const rows = v ? tableApps(v).filter((x) => !q || x.name.toLowerCase().includes(q) || catLabel(x.category).toLowerCase().includes(q)) : [];
    if (!rows.length) { waiting(APP_COLS.length); return; }
    body.innerHTML = sortRows(rows, appSort.col, appSort.dir)
      .map((x) => appRow(x, v!.hour, false, '<td class="text-end">' + activeHtml(x.active) + '</td>')).join('');
  }

  /** The note: on a stored tab, whether this router keeps per-client history,
   *  and since when. */
  function renderNote(): void {
    const n = el('clientsNote');
    if (!n) return;
    const parts: string[] = [];
    if (tab !== 'hour' && client && stored) {
      const since = stored.clientsSince || 0;
      if (!stored.clientsRecording && !stored.apps.length) {
        parts.push('Per-client history is off for this router, so no client usage is being recorded. ' +
          'Turn on Per-client app history in the router\'s settings on the Devices page.');
      } else if (since > stored.from) {
        parts.push('Per-client usage is recorded since ' + fmtMonthDay(since) + ' ' + fmtTime(since, false) +
          ', so this period\'s figures start there.');
      }
    }
    const text = parts.join(' ');
    n.textContent = text;
    n.hidden = !text;
  }

  function renderChrome(): void {
    const list = el('clientsList'), detail = el('clientsDetail'), sw = el('clientsView');
    if (list) list.hidden = !!client;
    if (detail) detail.hidden = !client;
    if (sw) sw.hidden = !client;
    sw?.querySelectorAll('[data-clientsview]').forEach((b) => {
      const on = (b as HTMLElement).dataset.clientsview === view;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const s = el<HTMLInputElement>('clientsSearch');
    if (s) {
      const ph = client ? (view === 'categories' ? 'Search categories' : 'Search apps') : 'Search clients';
      s.placeholder = ph;
      s.setAttribute('aria-label', ph);
    }
  }

  const tilesWrap = el('clientsTiles');
  if (tilesWrap) watchTiles(tilesWrap, () => render());

  function render(): void {
    if (!isVisible('clients')) return;
    if (routerId && clientsFor !== routerId + '|' + tab) loadClients();
    renderChrome();
    renderBadge();
    renderNote();
    if (!client) { renderList(); return; }
    const v = current();
    renderBar(v);
    renderCards(v);
    renderBreakdown(v);
  }

  // ── reads ────────────────────────────────────────────────────────────────

  /** The period's clients. One request at a time. */
  function loadClients(): void {
    if (!routerId || listing) return;
    const rid = routerId, want = tab;
    listing = true;
    clientsFor = rid + '|' + want;
    call<ClientsAnswer>('/api/apps/clients?routerId=' + encodeURIComponent(rid) + '&period=' + encodeURIComponent(want))
      .then((d) => { if (rid === routerId && want === tab) { clients = d; listError = ''; render(); } })
      .catch((e: Error) => { if (rid === routerId && want === tab) { listError = e.message; render(); } })
      .finally(() => { listing = false; });
  }

  /** The open client's period: its last hour, or a stored tab's history. */
  function loadClient(): void {
    if (!client || !routerId) return;
    if (tab === 'hour') { refreshHour(); return; }
    stored = null;
    const rid = routerId, want = tab, who = client;
    call<AppHistory>('/api/apps/history?routerId=' + encodeURIComponent(rid) + '&period=' + encodeURIComponent(want) +
      '&client=' + encodeURIComponent(who))
      .then((h) => { if (rid === routerId && want === tab && who === client) { stored = h; render(); } })
      .catch((e: Error) => {
        if (rid !== routerId || want !== tab || who !== client) return;
        stored = EMPTY_HISTORY;
        render();
        const n = el('clientsNote');
        if (n) { n.textContent = 'This client\'s usage could not be read: ' + e.message; n.hidden = false; }
      });
  }

  /** The open client's last hour, read again at every reading; one request
   *  at a time, and a reading during one asks for another after it. */
  function refreshHour(): void {
    if (!client || !routerId) return;
    if (fetching) { again = true; return; }
    fetching = true;
    const rid = routerId, who = client;
    call<{ payload: AppUsagePayload | null }>('/api/apps/live?routerId=' + encodeURIComponent(rid) + '&client=' + encodeURIComponent(who))
      .then((d) => { if (rid === routerId && who === client && tab === 'hour') { hourP = d.payload; render(); } })
      .catch(() => undefined)
      .finally(() => {
        fetching = false;
        if (again) { again = false; refreshHour(); }
      });
  }

  function open(key: string): void {
    client = key;
    hourP = null;
    stored = null;
    openCats.clear();
    query = '';
    const s = el<HTMLInputElement>('clientsSearch');
    if (s) s.value = '';
    render();
    loadClient();
  }

  function back(): void {
    client = '';
    hourP = null;
    stored = null;
    query = '';
    const s = el<HTMLInputElement>('clientsSearch');
    if (s) s.value = '';
    render();
  }

  // ── events ───────────────────────────────────────────────────────────────

  // The Unnamed detail of the open client, without the app editor: naming
  // traffic is Apps Usage's.
  const unnamedDlg = initAppsUnnamed({ prefix: 'clientsUnnamed', routerId: () => routerId, canEdit: () => false });

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('#clientsBody [data-clientsback]')) { back(); return; }
    // The open client's Unnamed row or group: its detail for this period (#176).
    const un = target?.closest?.('#clientsAppsTable [data-app], #clientsAppsTable [data-cat]') as HTMLElement | null;
    if (un && client && (un.dataset.app === UNNAMED_ID || un.dataset.cat === UNNAMED_ID)) {
      const c = clients?.clients.find((x) => x.key === client);
      unnamedDlg.open(tab as UnnamedPeriod, { key: client, label: (c && (c.name || c.host || c.ip)) || client });
      return;
    }
    const cat = target?.closest?.('#clientsBody [data-cat]') as HTMLElement | null;
    if (cat && cat.dataset.cat !== undefined) {
      const id = cat.dataset.cat;
      if (openCats.has(id)) openCats.delete(id); else openCats.add(id);
      render();
      return;
    }
    const c = target?.closest?.('#clientsBody [data-client]') as HTMLElement | null;
    if (c && c.dataset.client) open(c.dataset.client);
  });
  el<HTMLInputElement>('clientsSearch')?.addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value;
    render();
  });
  el('clientsView')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest?.('[data-clientsview]') as HTMLElement | null;
    if (!b) return;
    view = b.dataset.clientsview === 'categories' ? 'categories' : 'apps';
    render();
  });
  const tabs = el('clientsTabs');
  tabs?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest?.('[data-clientstab]') as HTMLElement | null;
    if (!b || !b.dataset.clientstab) return;
    tab = b.dataset.clientstab;
    tabs.querySelectorAll('[data-clientstab]').forEach((x) => {
      const on = (x as HTMLElement).dataset.clientstab === tab;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    clients = null;
    hourP = null;
    stored = null;
    render();
    loadClient();
  });

  // Each reading of the apps collector: the last hour moved.
  socket.on('apps:update', () => {
    if (tab !== 'hour' || !isVisible('clients')) return;
    clientsFor = '';
    if (client) refreshHour();
    render();
  });
  socket.on('router:active', (d) => {
    const was = routerId;
    routerId = (d && d.activeId) || routerId;
    if (routerId !== was) { clients = null; clientsFor = ''; client = ''; }
    render();
  });
  socket.on('router:switched', (d) => {
    routerId = (d && d.activeId) || '';
    clients = null;
    clientsFor = '';
    listError = '';
    client = '';
    hourP = null;
    stored = null;
    render();
  });
  document.addEventListener('mikrodash:pagechange', (e) => {
    if ((e as CustomEvent).detail !== 'clients') return;
    clientsFor = '';
    render();
    loadClient();
  });
}
