// The Dashboard's Clients Usage card (dc-card-clients): the Clients page's
// last hour, small, drawn like the Apps Usage card beside it.
//
// The data is GET /api/apps/clients?period=hour, the list the page's Last
// hour tab reads, gated on the Clients page. Its cue is `apps:update`: each
// reading of the apps collector moved the hour, and reaches this socket
// through the card's room (`dash-card-clients`) while the card is on the
// Dashboard, gated on the Clients page too. One read at a time; a reading
// that arrives during one is caught up when it ends.
//
// It draws the page's ring (apps.ts's ringSlices and paintRing) in the page's
// client tones, with the hour's total in its centre (its span the reading's,
// as the Apps Usage card's), and beside it the
// busiest clients, each with its initials, a bar of its share in its tone,
// and its bytes. As many clients as the card's height holds; a narrow card
// drops the ring (app.css). Never on a shared link (internal/sharelink).

import { el, esc, fmtBytes } from '../dom';
import type { Socket } from '../socket';
import { badge, call, paintRing, ringSlices, toneColour } from './apps';
import { cardSpan } from './dashboard-card-apps';
import { onLangChange, t } from '../i18n';
import type { AppUsagePayload } from '../gen/payloads';
import { CLIENT_TONES, clientLabel, type ClientsAnswer, type ClientView } from './clients';

/** One list row's height in pixels, as app.css sets it (the Apps card's). */
const ROW_PX = 34;

/** The busiest clients first, each with its tone's colour: the order and the
 *  colours the ring and the list share. Pure. */
export function clientsByUse(list: ClientView[]): Array<ClientView & { color: string }> {
  return [...list].sort((a, b) => b.totalBytes - a.totalBytes)
    .map((c, i) => ({ ...c, color: toneColour(CLIENT_TONES[i % CLIENT_TONES.length]!) }));
}

/** What a client's badge spells: its name's initials, as an app's, but for
 *  a device known only by its address the address's last octet, and by its
 *  MAC the MAC's last byte (an IPv6 address: its last two digits). "10" or
 *  "19" would name every device alike. Pure. */
export function badgeText(label: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(label)) return label.slice(label.lastIndexOf('.') + 1);
  if (/^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(label)) return label.slice(-2).toUpperCase();
  if (label.includes(':') && /^[0-9a-f:]+$/i.test(label)) return label.slice(label.lastIndexOf(':') + 1).slice(-2).toUpperCase() || label;
  return label;
}

/** The list's rows, at most `rows` of them. Pure. */
export function clientsCardRows(list: Array<ClientView & { color: string }>, rows: number): string {
  const shown = list.slice(0, Math.max(1, rows));
  if (!shown.length) return '<li class="au-card-empty">' + esc(t('pages.dashboard.clients.none')) + '</li>';
  return shown.map((c) => {
    const name = clientLabel(c);
    const share = Math.max(0, Math.min(100, c.share));
    return '<li class="au-card-row" title="' + esc(name + (c.ip ? ' (' + c.ip + ')' : '') + ': ' + fmtBytes(c.totalBytes) +
        ', ' + share.toFixed(0) + '%') + '">' +
      badge({ id: c.key, name: badgeText(name), logo: '', dark: false, color: c.color }, 'sm') +
      '<span class="au-card-name">' + esc(name) + '</span>' +
      '<span class="au-card-bytes">' + esc(fmtBytes(c.totalBytes)) + '</span>' +
      '<span class="au-card-bar" style="--app:' + esc(c.color) + '"><span style="width:' + share.toFixed(1) + '%"></span></span>' +
      '</li>';
  }).join('');
}

export function initClientsCard(socket: Socket): void {
  let routerId = '';
  let last: ClientsAnswer | null = null;
  /** The reading's span ("last hour", or the minutes measured so far): the
   *  clients come from the same window. */
  let spanOf: AppUsagePayload | null = null;
  let reading = false, again = false;
  const arcs = new Map<string, SVGCircleElement>();
  const set = (id: string, v: string): void => { const n = el(id); if (n) n.textContent = v; };
  // What the list says while there are no rows, kept as a function so a language change can say it again.
  let emptyText: () => string = () => t('pages.dashboard.usage.waiting');
  const empty = (text: () => string): void => {
    emptyText = text;
    const list = el('dcClientsList');
    if (list) list.innerHTML = '<li class="au-card-empty">' + esc(text()) + '</li>';
  };

  function render(): void {
    if (!last) return;
    const list = clientsByUse(last.clients);
    let rx = 0, tx = 0;
    for (const c of list) { rx += c.rxBytes; tx += c.txBytes; }
    const svg = el('dcClientsRing') as unknown as SVGSVGElement | null;
    if (svg) paintRing(svg, arcs, ringSlices(list.map((c) => ({ id: c.key, color: c.color, total: c.totalBytes })), 0), rx + tx);
    set('dcClientsTotal', list.length ? fmtBytes(rx + tx) : '-');
    set('dcClientsSpan', spanOf ? cardSpan(spanOf) : t('pages.dashboard.apps.spanHour'));
    const totals = el('dcClientsTotals');
    if (totals) {
      totals.innerHTML = list.length
        ? '<span class="au-rx">&darr; ' + esc(fmtBytes(rx)) + '</span>' +
          '<span class="au-tx">&uarr; ' + esc(fmtBytes(tx)) + '</span>' +
          '<span class="au-card-unnamed">' + esc(t('pages.dashboard.clients.count', { count: list.length })) + '</span>'
        : '';
    }
    const ol = el('dcClientsList');
    if (ol) {
      const h = ol.clientHeight;
      ol.innerHTML = clientsCardRows(list, h > 0 ? Math.floor(h / ROW_PX) : 6);
    }
  }

  function read(): void {
    if (!routerId) return;
    if (reading) { again = true; return; }
    reading = true;
    const rid = routerId;
    call<ClientsAnswer>('/api/apps/clients?routerId=' + encodeURIComponent(rid) + '&period=hour')
      .then((d) => { if (rid === routerId) { last = d; render(); } })
      .catch((e: Error) => { if (rid === routerId && !last) empty(() => t('pages.dashboard.clients.readFailed', { error: e.message })); })
      .finally(() => {
        reading = false;
        if (again) { again = false; read(); }
      });
  }

  function clear(): void {
    last = null;
    const svg = el('dcClientsRing');
    if (svg) svg.innerHTML = '';
    arcs.clear();
    set('dcClientsTotal', '-');
    set('dcClientsSpan', '');
    const totals = el('dcClientsTotals');
    if (totals) totals.innerHTML = '';
    empty(() => t('pages.dashboard.usage.waiting'));
  }

  onLangChange(() => { if (last) render(); else empty(emptyText); });

  // Every reading is a cue: it arrives only while the card is on a Dashboard
  // (its room), so there is nothing read for a card nobody shows.
  socket.on('apps:update', (d) => { if (d) spanOf = d; read(); });
  socket.on('router:active', (d) => { if (d && d.activeId && d.activeId !== routerId) { routerId = d.activeId; clear(); } });
  socket.on('router:switched', (d) => { routerId = (d && d.activeId) || ''; clear(); });
  // A resize, the Dashboard opening and a card added from the Add panel all
  // change the box, and redraw with as many rows as now fit.
  const card = el('dc-card-clients');
  if (card && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => render()).observe(card);
}
