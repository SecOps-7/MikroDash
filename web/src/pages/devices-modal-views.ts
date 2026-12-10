// The device modal's markup: pure, rows in and strings out, so every section can
// be asserted without a DOM. `devices-modal.ts` owns the lifecycle and the
// socket; this owns what is drawn.

import { esc, fmtMbps, pill } from '../dom';
import { alertName } from '../alert-names';
import { fmtTs } from '../timefmt';
import type { RouterStatsRow, Live, LiveClient, TrafficPoint } from '../gen/payloads';
import { cardState, stateText } from './devices-card';
import { fmtDuration, outages, stripHtml, uptimeLabel, windowName, type DeviceOverview } from './devices-strip';
import { t } from '../i18n';
import { gauge } from './dashboard-gauge';
import { portsHtml } from './dashboard-card-physports';
import type { AlertRow } from './reports-alerts';

export type Range = '24h' | '7d' | '30d';

export const RANGE_MS: Record<Range, number> = {
  '24h': 24 * 3600_000, '7d': 7 * 24 * 3600_000, '30d': 30 * 24 * 3600_000,
};

/** The header: state, name, where it is, and the two ways out. */
export function headerHtml(r: RouterStatsRow, canEdit: boolean): string {
  const st = cardState(r);
  const sites = (r.siteNames || []).filter(Boolean);
  return '<div class="dvm-title dv-' + st + '">'
    + '<span class="dv-dot" aria-hidden="true"></span>'
    + '<div class="dvm-id"><div class="dvm-name"><h2 id="dvmName">' + esc(r.label) + '</h2>'
    + '<span class="dv-status">' + esc(stateText(st)) + '</span>'
    + (r.isActive ? '<span class="dv-active">' + esc(t('pages.devices.active')) + '</span>' : '') + '</div>'
    + '<div class="dvm-sub"><span class="dvm-mono">' + esc(r.host) + '</span>'
    + sites.map((s) => pill(s, 'muted')).join('') + '</div></div></div>'
    + '<div class="dvm-actions">'
    // A SwOS switch has no dashboard to open (#142).
    + (r.isActive || r.kind === 'swos' ? '' : '<button type="button" class="sbtn sbtn-primary" data-dvm="dashboard">' + esc(t('pages.devices.modal.openDashboard')) + '</button>')
    + (canEdit ? '<button type="button" class="sbtn sbtn-ghost" data-dvm="edit">' + esc(t('pages.devices.modal.edit')) + '</button>' : '')
    + '<button type="button" class="rtr-modal-close" data-modal-close="deviceModal" aria-label="' + esc(t('common.close')) + '">&#10005;</button>'
    + '</div>';
}

/** The range tabs, the big strip with its axis, and the outages in range. */
export function connectivityHtml(o: DeviceOverview | undefined, range: Range): string {
  const tabs = (['24h', '7d', '30d'] as Range[]).map((k) =>
    '<button type="button" class="dvm-range' + (k === range ? ' active' : '') + '" data-range="' + k
    + '" aria-pressed="' + (k === range) + '">' + k + '</button>').join('');
  let body: string;
  if (!o) {
    body = '<div class="dv-strip dv-strip-loading dvm-strip" aria-hidden="true"></div>';
  } else {
    const from = o.spans[0]?.from ?? 0;
    const to = o.spans[o.spans.length - 1]?.to ?? 0;
    const mid = from + (to - from) / 2;
    const longW = range !== '24h';
    const at = (t: number): string => esc(longW ? fmtTs(t, false).slice(5, 10) : fmtTs(t, false).slice(11));
    const downs = outages(o.spans).slice().reverse();
    const monitored = o.monitoredMs > 0
      ? t('pages.devices.modal.watched', { duration: fmtDuration(o.monitoredMs), window: windowName(range) })
      : t('pages.devices.modal.notWatched', { window: windowName(range) });
    body = '<div class="dvm-strip">' + stripHtml(o.spans, from, to,
      { uptimePct: o.uptimePct, windowWord: windowName(range) }) + '</div>'
      + (to > from ? '<div class="dv-axis"><span>' + at(from) + '</span><span>' + at(mid) + '</span><span>' + esc(t('pages.devices.now')) + '</span></div>' : '')
      + '<div class="dvm-legend"><span><i class="dv-up"></i>' + esc(t('common.up')) + '</span><span><i class="dv-down"></i>' + esc(t('common.down')) + '</span>'
      + '<span><i class="dv-unmonitored"></i>' + esc(t('pages.devices.strip.notMonitored')) + '</span><span class="dvm-legend-note">'
      + esc(t('pages.devices.modal.legendNote', { monitored })) + '</span></div>'
      + (downs.length
        ? '<ol class="dvm-outages">' + downs.slice(0, 8).map((s) =>
          '<li><span class="dv-backup-bad">' + esc(t('common.down')) + '</span><span>' + esc(fmtTs(s.from, false)) + '</span>'
          + '<span class="dvm-mono">' + fmtDuration(s.to - s.from) + '</span></li>').join('')
          + (downs.length > 8 ? '<li class="text-muted">' + esc(t('pages.devices.modal.andMore', { n: downs.length - 8 })) + '</li>' : '') + '</ol>'
        : (o.uptimePct != null ? '<div class="dvm-none">' + esc(t('pages.devices.modal.noOutages', { window: windowName(range) })) + '</div>' : ''));
  }
  const pct = o ? o.uptimePct : null;
  return '<div class="dvm-sec-head"><h3>' + esc(t('pages.devices.col.connectivity')) + '</h3>'
    + (o ? '<span class="dv-pct ' + (pct == null ? 'dv-pct-none' : pct >= 99.9 ? 'dv-pct-good' : pct >= 99 ? 'dv-pct-warn' : 'dv-pct-bad')
      + '">' + uptimeLabel(pct) + '</span>' : '')
    + '<div class="dvm-ranges" role="group" aria-label="' + esc(t('pages.devices.modal.range')) + '">' + tabs + '</div></div>' + body;
}

/**
 * Live usage's header: the interface, and the current Rx/Tx large. The chart
 * under it is a canvas the modal keeps for as long as it is open
 * (`devices-modal-chart.ts`), so it is not part of this markup - repainting it
 * every second is exactly the ticking the chart's frame loop exists to avoid.
 */
export function usageHeadHtml(live: Live | null, last: TrafficPoint | undefined): string {
  const head = '<div class="dvm-sec-head"><h3>' + esc(t('pages.devices.modal.liveUsage')) + '</h3>'
    + (live && live.wanIf ? pill(live.wanIf, 'muted') : '') + '</div>';
  if (!live) return head + '<div class="dvm-skel" style="height:56px"></div>';
  if (!last) {
    return head + '<div class="dvm-none">' + (live.connected
      ? esc(t('pages.devices.modal.waitingSample')) : esc(t('pages.devices.modal.offlineThroughput'))) + '</div>';
  }
  return head + '<div class="dvm-rates">'
    + '<div><span class="dvm-rate-lbl">Rx</span><span class="dvm-rate" style="color:var(--accent-rx)">'
    + esc(fmtMbps(last.rx_mbps)) + '</span></div>'
    + '<div><span class="dvm-rate-lbl">Tx</span><span class="dvm-rate" style="color:var(--accent-tx)">'
    + esc(fmtMbps(last.tx_mbps)) + '</span></div></div>';
}

/** CPU, RAM and disk as the dashboard's gauges, plus temperature. */
export function resourcesHtml(live: Live | null): string {
  const head = '<div class="dvm-sec-head"><h3>' + esc(t('pages.devices.modal.resources')) + '</h3>'
    + (live && live.tempC != null ? pill(live.tempC.toFixed(0) + ' °C', 'muted') : '')
    + '</div>';
  if (!live) return head + '<div class="dvm-skel" style="height:96px"></div>';
  if (live.cpu == null) {
    return head + '<div class="dvm-none">' + esc(live.connected ? t('pages.devices.modal.waitingReading') : t('pages.devices.modal.offlineReading')) + '</div>';
  }
  return head + '<div class="dvm-gauges">' + gauge('CPU', live.cpu, 'cpu')
    + gauge('RAM', live.memPct ?? 0, 'mem') + gauge(t('pages.devices.modal.disk'), live.hddPct ?? 0, 'hdd') + '</div>';
}

/** The physical ports, drawn exactly as the dashboard card draws them. */
export function portsSectionHtml(live: Live | null): string {
  const up = live ? live.ports.filter((p) => p.running && !p.disabled).length : 0;
  const head = '<div class="dvm-sec-head"><h3>' + esc(t('pages.devices.ports')) + '</h3>'
    + (live && live.portsRead && live.ports.length
      ? pill(t('pages.devices.portsOf', { up, total: live.ports.length }), 'muted') : '')
    + (live && live.leases != null ? pill(t('pages.devices.modal.clientCount', { count: live.leases }), 'muted') : '')
    + '</div>';
  if (!live || !live.portsRead) {
    return head + (live && !live.connected
      ? '<div class="dvm-none">' + esc(t('pages.devices.modal.offlinePorts')) + '</div>'
      : '<div class="dvm-skel" style="height:64px"></div>');
  }
  if (!live.ports.length) return head + '<div class="dvm-none">' + esc(t('common.noEthernetPorts')) + '</div>';
  return head + '<div class="if-ports-scroll dvm-ports">' + portsHtml(live.ports) + '</div>';
}

/** The newest alerts on this router; null is "may not read reports". The tab
 *  above it is the heading. */
export function alertsHtml(rows: AlertRow[] | null | undefined): string {
  if (rows === null) return '';
  if (rows === undefined) return '<div class="dvm-skel" style="height:64px"></div>';
  if (!rows.length) return '<div class="dvm-none">' + esc(t('pages.devices.modal.noAlerts')) + '</div>';
  const newest = rows.slice().sort((a, b) => b.fired_at - a.fired_at).slice(0, 6);
  return '<ul class="dvm-alerts">' + newest.map((r) => {
    const open = !r.resolved_at;
    return '<li>' + (open ? pill(t('pages.devices.modal.open'), 'warn') : pill(t('pages.devices.modal.resolved'), 'muted'))
      + '<span class="dvm-alert-type">' + esc(alertName(r.alert_type, r.alert_label)) + '</span>'
      + '<span class="dvm-alert-sub">' + esc(r.subject || r.detail || '') + '</span>'
      + '<span class="dvm-mono text-muted">' + esc(fmtTs(r.fired_at, false)) + '</span></li>';
  }).join('') + '</ul>';
}

/** One client row, with a numeric address key so 10 sorts after 9. */
export interface ClientRow extends LiveClient { ipSort: number | null }

/** IPv4 as a number for sorting; anything else sorts by its text after them. */
export function ipSortKey(ip: string): number | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  return m ? ((+m[1]! * 256 + +m[2]!) * 256 + +m[3]!) * 256 + +m[4]! : null;
}

export function clientRows(cs: readonly LiveClient[]): ClientRow[] {
  return cs.map((c) => ({ ...c, ipSort: ipSortKey(c.ip) }));
}

/** The client table's body. `rows` is null until the first list arrives. */
export function clientsBodyHtml(rows: readonly ClientRow[] | null, connected: boolean): string {
  if (rows === null) {
    return '<tr><td colspan="4"><div class="dvm-skel" style="height:64px"></div></td></tr>';
  }
  if (!rows.length) {
    return '<tr><td colspan="4" class="dvm-none">' + (connected
      ? esc(t('pages.devices.modal.noLeases')) : esc(t('pages.devices.modal.offlineLeases'))) + '</td></tr>';
  }
  const dash = '<span class="text-muted">-</span>';
  return rows.map((c) => '<tr>'
    + '<td class="dvm-client-host">' + (c.hostName ? esc(c.hostName) : dash) + '</td>'
    + '<td class="dvm-mono">' + esc(c.ip) + '</td>'
    + '<td class="dvm-mono">' + (c.mac ? esc(c.mac) : dash) + '</td>'
    + '<td>' + (c.vlanId ? pill(c.vlanId, 'muted') : dash) + '</td>'
    + '</tr>').join('');
}
