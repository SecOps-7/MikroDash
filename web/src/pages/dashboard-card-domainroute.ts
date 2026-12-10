// The Dashboard's Domain Routing card (dc-card-domainroute, Settings ->
// Features): the address list the static DNS entries feed, how many addresses
// are on it, the mangle rules that mark routing for it and whether the tables
// they mark for have an active route. Fed by `dnsrouting:state`, which the
// server's feature loop sends once a minute, cut to what this viewer may read
// (internal/server/dnsrouting_api.go).

import type { Socket } from '../socket';
import type { DomainRoutingStatus } from '../gen/payloads';
import type { PillTone } from '../palette';
import { el, esc, pill } from '../dom';
import { onLangChange, t } from '../i18n';

let routerId = '';
const latest: Record<string, DomainRoutingStatus> = {};
// What the card shows now, so a language change can draw it again.
let shown: DomainRoutingStatus | null = null;

/** The card's headline: a pill and a line. */
export function domainRouteVerdict(d: DomainRoutingStatus): { word: string; tone: PillTone; text: string } {
  // d.error and d.why are the server's own sentences and stay as sent.
  if (d.error) return { word: t('pages.dashboard.domainRoute.off'), tone: 'muted', text: d.error };
  if (!d.feeding) return { word: t('pages.dashboard.domainRoute.notUsed'), tone: 'muted', text: t('pages.dashboard.domainRoute.noFeed', { list: d.list }) };
  if (d.ok) return { word: t('pages.dashboard.domainRoute.routed'), tone: 'ok', text: t('pages.dashboard.domainRoute.hasRoute', { list: d.list }) };
  return { word: t('pages.dashboard.domainRoute.down'), tone: 'err', text: d.why || t('pages.dashboard.domainRoute.noWayOut', { list: d.list }) };
}

function draw(d: DomainRoutingStatus): void {
  shown = d;
  const v = domainRouteVerdict(d);
  const head = el('dc-drVerdict');
  if (head) head.innerHTML = pill(v.word, v.tone) + ' ' + esc(v.text);
  const facts = el('dc-drFacts');
  if (facts) {
    facts.innerHTML = d.feeding
      ? '<span class="mono">' + esc(d.list) + '</span> · ' + esc(t('pages.dashboard.domainRoute.fedBy', { n: d.feeding })) +
        (d.withheld.includes('Address Lists') ? '' : ' · ' + esc(t('pages.dashboard.domainRoute.addresses', { n: d.entries })))
      : '';
  }
  const rows = el('dc-drRules');
  if (rows) {
    rows.innerHTML = d.rules.map((r) =>
      '<div class="dc-dr-row"><span>' + esc(r.chain) + ' &rarr; ' + esc(r.mark || t('pages.dashboard.domainRoute.noMark')) +
      (r.disabled ? ' ' + pill('disabled', 'muted') : '') + '</span><span class="mono">' +
      esc(t('pages.dashboard.domainRoute.packets', { n: r.packets || '0' })) + '</span></div>').join('') +
      d.routes.map((r) =>
        '<div class="dc-dr-row"><span>' + esc(t('pages.dashboard.domainRoute.via', { table: r.table, dst: r.dst, gateway: r.gateway || '?' })) +
        '</span>' + pill(r.active ? 'active' : 'inactive', r.active ? 'ok' : 'err') + '</div>').join('') +
      (d.feeding && d.withheld.length
        ? '<div class="muted-note">' + esc(t('pages.dashboard.domainRoute.notShown', { what: d.withheld.join(', ') })) + '</div>' : '');
  }
}

function reset(): void {
  shown = null;
  const head = el('dc-drVerdict');
  if (head) head.textContent = t('pages.dashboard.waitingRouter');
  for (const id of ['dc-drFacts', 'dc-drRules']) {
    const e = el(id);
    if (e) e.innerHTML = '';
  }
}

export function initDomainRouteCard(socket: Socket): void {
  onLangChange(() => { if (shown) draw(shown); else reset(); });
  socket.on('dnsrouting:state', (d) => {
    if (d.routerId) latest[d.routerId] = d;
    if (routerId && d.routerId && d.routerId !== routerId) return;
    draw(d);
  });
  socket.on('router:switched', (d) => {
    routerId = d.activeId;
    const known = latest[routerId];
    if (known) draw(known);
    else reset();
  });
}
