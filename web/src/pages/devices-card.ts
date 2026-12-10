// One Devices-page card: an OVERVIEW of a device, not a live readout.
//
// ── WHAT A CARD ANSWERS ─────────────────────────────────────────────────────
//
// "Is it up, has it been up, is it current, is it backed up, is anything wrong."
// Every one of those changes on the scale of minutes or days, so nothing here
// needs a stream: the status and uptime ride the 2s `routers:stats` the page
// already receives (one `system` read per router), and the strip and backup come
// from `GET /api/devices/overview` once a minute. The live readings (CPU, RAM,
// WAN rates, ports) belong to the device modal, which streams only while open.
//
// ── THREE STATES, AS EVERYWHERE ON THIS PAGE ───────────────────────────────
//
// `!known` is "nothing has looked at this router yet" and is drawn grey and
// "Checking…", never red: see `RouterStatsRow.known` in routers.ts.
//
// Pure: rows in, markup out. `routers.ts` places it and wires the click.
//
// The device modal's "Details" rail is here too (`detailsHtml`): what a device
// IS rather than what it is doing, all of it on the stats row or the overview,
// so the rail renders before the modal's live stream says anything.

import { esc, pill } from '../dom';
import { fmtTs } from '../timefmt';
import type { RouterStatsRow } from '../gen/payloads';
import { stripHtml, uptimeLabel, windowName, type DeviceOverview } from './devices-strip';
import { t } from '../i18n';

export type CardState = 'unknown' | 'online' | 'offline';

/** The account MikroDash creates on a linked device: a name on the router, not a word. */
const LOGIN_ACCOUNT = 'mikrodash';

export function cardState(r: RouterStatsRow): CardState {
  if (!r.known) return 'unknown';
  return r.online ? 'online' : 'offline';
}

/** The word for a card's state, in the language in force. */
export function stateText(st: CardState): string {
  return st === 'unknown' ? t('common.checking') : st === 'online' ? t('common.online') : t('common.offline');
}

/**
 * A RouterOS uptime ("1w2d3h4m5s") as its leading components, seconds dropped:
 * "1w 2d 3h 4m". Seconds tick every refresh and add nothing at a glance.
 */
export function uptimeText(raw: string | null): string {
  if (!raw) return '';
  const parts = raw.match(/\d+[wdhm]/g);
  return parts && parts.length ? parts.slice(0, 3).join(' ') : raw;
}

/** How long ago, in one unit: "just now", "5m ago", "3h ago", "2d ago". */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return t('pages.devices.ago.now');
  const m = Math.floor(s / 60);
  if (m < 60) return t('pages.devices.ago.minutes', { n: m });
  const h = Math.floor(m / 60);
  if (h < 48) return t('pages.devices.ago.hours', { n: h });
  return t('pages.devices.ago.days', { n: Math.floor(h / 24) });
}

/**
 * The backup line, or '' when there is nothing to say.
 *
 * NULL IS SILENCE, NOT "No backup". The server sends null both when a router has
 * never been backed up and when this viewer may not read its backups, and a
 * card claiming "No backup" to someone who simply cannot see them would be a
 * statement the server never made.
 */
export function backupHtml(o: DeviceOverview | undefined, now: number): string {
  const b = o && o.backup;
  if (!b) return '';
  const ok = b.lastOutcome === 'changed' || b.lastOutcome === 'unchanged';
  if (ok) {
    return '<span class="dv-backup dv-backup-ok" title="'
      + esc(t('pages.devices.backup.last', { at: fmtTs(b.lastAt, false) })) + '">'
      + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
      + esc(t('pages.devices.backup.ok', { ago: ago(b.lastAt, now) })) + '</span>';
  }
  const good = b.lastSuccessAt != null
    ? t('pages.devices.backup.lastGood', { at: fmtTs(b.lastSuccessAt, false) })
    : t('pages.devices.backup.none');
  return '<span class="dv-backup dv-backup-bad" title="' + esc(good) + '">'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>'
    + esc(t('pages.devices.backup.failed', { ago: ago(b.lastAt, now) })) + '</span>';
}

/** "Update" beside the version, only when the check said so. Null is "not checked". */
export function updatePill(r: RouterStatsRow): string {
  if (r.updateAvailable !== true) return '';
  const tip = r.latestVersion ? t('pages.devices.update.availableTo', { version: r.latestVersion }) : t('pages.devices.update.available');
  return '<span class="dv-update pill pill-alt" title="' + esc(tip) + '">'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>' + esc(t('pages.devices.update.pill')) + '</span>';
}

/** The strip block: label and percentage, the bar, and its time axis. */
export function connBlock(o: DeviceOverview | undefined, withAxis: boolean): string {
  if (!o) {
    // Not fetched yet: a shimmer the size of the real thing, so the card does
    // not jump when the overview lands.
    return '<div class="dv-conn"><div class="dv-conn-head"><span class="dv-label">' + esc(t('pages.devices.conn.title')) + '</span></div>'
      + '<div class="dv-strip dv-strip-loading" aria-hidden="true"></div>'
      + (withAxis ? '<div class="dv-axis"><span>' + esc(t('pages.devices.conn.axisStart')) + '</span><span>' + esc(t('pages.devices.now')) + '</span></div>' : '') + '</div>';
  }
  const from = o.spans.length ? o.spans[0]!.from : 0;
  const to = o.spans.length ? o.spans[o.spans.length - 1]!.to : 0;
  const pct = o.uptimePct;
  const pctCls = pct == null ? 'dv-pct-none' : pct >= 99.9 ? 'dv-pct-good' : pct >= 99 ? 'dv-pct-warn' : 'dv-pct-bad';
  return '<div class="dv-conn"><div class="dv-conn-head"><span class="dv-label">' + esc(t('pages.devices.conn.title')) + '</span>'
    + '<span class="dv-pct ' + pctCls + '">' + uptimeLabel(pct) + '</span></div>'
    + stripHtml(o.spans, from, to, { uptimePct: pct, windowWord: windowName('24h') })
    + (withAxis ? '<div class="dv-axis"><span>' + esc(t('pages.devices.conn.axisStart')) + '</span><span>' + esc(t('pages.devices.now')) + '</span></div>' : '') + '</div>';
}

/** The whole card, column wrapper included. */
export function deviceCardHtml(
  r: RouterStatsRow, o: DeviceOverview | undefined, compact: boolean, now: number,
): string {
  const st = cardState(r);
  // Blank names are deleted sites the server padded for (see routers.ts).
  const sites = (r.siteNames || []).filter(Boolean);
  const sub = [r.host && r.host !== r.label ? r.host : '', sites.join(', ')].filter(Boolean);
  const alerts = r.openAlerts > 0
    ? '<span class="dv-alerts" title="' + esc(t('pages.devices.alertsTitle', { count: r.openAlerts })) + '">'
      + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>'
      + r.openAlerts + '</span>'
    : '';
  // The server sends this already sanitized; esc() it like any other value.
  // A device on a login profile says so when it is down: "invalid user name or
  // password" then points at the profile, not at the device.
  const why = st === 'offline' && r.lastError
    ? '<div class="dv-why">' + esc(r.lastError)
      + (r.loginProfile ? ' <span class="dv-why-via">' + esc(t('pages.devices.loginProfile', { name: r.loginProfile })) + '</span>' : '')
      + '</div>' : '';
  const up = uptimeText(r.uptime);
  // A SwOS switch (#142): its firmware is SwOS, it has ports and a MAC table
  // where a router has updates and backups, and it is a preview.
  const isSwitch = r.kind === 'swos';
  const kindPill = isSwitch
    ? '<span class="pill pill-alt" title="' + esc(t('pages.devices.swosTip')) + '">SwOS</span>' : '';
  const switchFacts = isSwitch
    ? (r.portsTotal != null ? '<span class="dv-ports">' + esc(t('pages.devices.portsUp', { up: r.portsUp ?? 0, total: r.portsTotal })) + '</span>' : '')
      + (r.hosts != null ? ' <span class="dv-ports text-muted">' + esc(t('pages.devices.macs', { n: r.hosts })) + '</span>' : '')
    : '';

  let foot = '';
  if (compact) {
    foot = up ? '<div class="dv-foot"><div class="dv-foot-row"><span class="dv-up">' + esc(t('pages.devices.upFor', { value: up })) + '</span></div></div>' : '';
  } else {
    const model = [r.boardName || '', r.version ? (isSwitch ? 'SwOS ' : 'RouterOS ') + r.version : ''].filter(Boolean).join(' · ');
    foot = '<div class="dv-foot">'
      + '<div class="dv-foot-row"><span class="dv-model">' + (model ? esc(model) : '&nbsp;') + '</span>'
      + (isSwitch ? switchFacts : updatePill(r)) + '</div>'
      + '<div class="dv-foot-row"><span class="dv-up">' + (up ? esc(t('pages.devices.upFor', { value: up })) : '&nbsp;') + '</span>'
      + (isSwitch ? '' : backupHtml(o, now)) + '</div>'
      + '</div>';
  }

  return (compact
    ? '<div class="col-sm-6 col-lg-4 col-xl-3 col-xxl-2">'
    : '<div class="col-md-6 col-xl-4 col-xxl-3">')
    + '<div class="card h-100 dv-card dv-' + st + (compact ? ' dv-compact' : '')
    + '" role="button" tabindex="0" data-device="' + esc(r.id) + '" aria-label="'
    + esc(t('pages.devices.openOverviewState', { name: r.label, state: stateText(st) })) + '">'
    + '<div class="dv-head">'
    + '<span class="dv-dot" aria-hidden="true"></span>'
    + '<div class="dv-id"><div class="dv-name"><strong>' + esc(r.label) + '</strong>'
    + (r.isActive ? '<span class="dv-active">' + esc(t('pages.devices.active')) + '</span>' : '') + kindPill + '</div>'
    + (sub.length && !compact ? '<div class="dv-sub">' + esc(sub.join(' · ')) + '</div>' : '')
    + '</div>'
    + '<div class="dv-badges">' + alerts + '<span class="dv-status">' + esc(stateText(st)) + '</span></div>'
    + '</div>'
    + why
    + connBlock(o, !compact)
    + foot
    + '</div></div>';
}

/**
 * How a licence level is written.
 *
 * `4` becomes `L4`, MikroTik's own notation for a RouterBOARD licence. `free`,
 * `p1`, `p10` and `p-unlimited` are CHR licence levels and are already words, so
 * they are left exactly as the router said them: `Lfree` is not a thing.
 */
export function licenseLabel(level: string): string {
  return /^\d+$/.test(level) ? 'L' + level : level;
}

/** A RouterOS uptime ("1w2d3h4m5s") in milliseconds, or null when unreadable. */
export function uptimeMs(raw: string | null): number | null {
  if (!raw) return null;
  const unit: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  const parts = raw.match(/\d+[wdhms]/g);
  if (!parts) return null;
  return parts.reduce((t, p) => t + parseInt(p, 10) * (unit[p.slice(-1)] || 0), 0) * 1000;
}

function row(k: string, v: string): string {
  return '<div class="dvm-kv"><dt>' + esc(k) + '</dt><dd>' + v + '</dd></div>';
}

export function detailsHtml(r: RouterStatsRow, o: DeviceOverview | undefined, now: number): string {
  const dash = '<span class="text-muted">-</span>';
  if (r.kind === 'swos') return switchDetailsHtml(r, now);
  const ros = r.version
    ? esc(r.version) + (r.updateAvailable === true
      ? ' <span class="dv-update pill pill-alt">' + esc(r.latestVersion ? t('pages.devices.update.pillTo', { version: r.latestVersion }) : t('pages.devices.update.pill')) + '</span>'
      : r.updateAvailable === false ? ' <span class="dvm-current">' + esc(t('pages.devices.update.current')) + '</span>' : '')
    : dash;
  const up = uptimeMs(r.uptime);
  const sites = (r.siteNames || []).filter(Boolean);
  let backup = dash;
  if (o && o.backup) {
    const b = o.backup;
    const ok = b.lastOutcome === 'changed' || b.lastOutcome === 'unchanged';
    backup = ok
      ? esc(fmtTs(b.lastAt, false)) + ' <span class="text-muted">(' + ago(b.lastAt, now) + ')</span>'
      : '<span class="dv-backup-bad">' + esc(t('pages.devices.failedAgo', { ago: ago(b.lastAt, now) })) + '</span>'
        + (b.lastSuccessAt != null
          ? '<div class="text-muted">' + esc(t('pages.devices.lastGood', { at: fmtTs(b.lastSuccessAt, false) })) + '</div>'
          : '<div class="text-muted">' + esc(t('pages.devices.noneSucceeded')) + '</div>');
  }
  return '<dl class="dvm-details">'
    + row(t('common.model'), r.boardName ? esc(r.boardName) : dash)
    + row(t('pages.devices.serial'), r.serial ? '<span class="dvm-mono">' + esc(r.serial) + '</span>' : dash)
    + row(t('pages.devices.architecture'), r.arch ? esc(r.arch) : dash)
    + row('RouterOS', ros)
    + row(t('pages.devices.licence'), r.licenseLevel ? pill(licenseLabel(r.licenseLevel), 'muted') : dash)
    + row(t('common.uptime'), r.uptime ? esc(uptimeText(r.uptime)) : dash)
    // Derived, so it moves by a second or two between refreshes; minutes hide it.
    + row(t('pages.devices.lastBoot'), up != null ? esc(fmtTs(now - up, false)) : dash)
    + row(t('common.host'), '<span class="dvm-mono">' + esc(r.host) + '</span>')
    // From the router's IP Cloud when it has one (right behind NAT), otherwise
    // only a public interface address: a private WAN is never shown as one.
    + row(t('pages.devices.publicIp'), r.publicIp
      ? '<span class="dvm-mono">' + esc(r.publicIp) + '</span>'
      // RouterOS learns it from the cloud time update, which does not run while
      // the NTP client is on (measured on the hAP AC2), or from DDNS.
      : '<span class="text-muted" title="' + esc(t('pages.devices.publicIpTip')) + '">-</span>')
    + (r.loginProfile ? row(t('pages.devices.login'), '<span class="dvm-mono">' + esc(LOGIN_ACCOUNT) + '</span> <span class="pill pill-muted">'
      + esc(r.loginProfile) + '</span>') : '')
    + row(t('pages.devices.sites'), sites.length ? sites.map((s) => pill(s, 'muted')).join(' ') : dash)
    + row(t('pages.devices.col.backup'), backup)
    + row(t('pages.devices.openAlerts'), r.openAlerts > 0
      ? '<span class="dv-alerts">' + r.openAlerts + '</span>' : '<span class="text-muted">' + esc(t('pages.devices.none')) + '</span>')
    + '</dl>';
}

/**
 * The rail for a SwOS switch (#142): what a switch can say about itself. No
 * architecture, licence, public IP, login profile or backup: a switch has
 * none of them, and a dash in each would read as "not known yet".
 */
export function switchDetailsHtml(r: RouterStatsRow, now: number): string {
  const dash = '<span class="text-muted">-</span>';
  const up = uptimeMs(r.uptime);
  const sites = (r.siteNames || []).filter(Boolean);
  return '<dl class="dvm-details">'
    + row(t('pages.devices.type'), '<span class="pill pill-alt">' + esc(t('pages.devices.swosSwitch')) + '</span> <span class="text-muted">' + esc(t('pages.devices.monitoringOnly')) + '</span>')
    + row(t('common.model'), r.boardName ? esc(r.boardName) : dash)
    + row(t('pages.devices.firmware'), r.version ? esc('SwOS ' + r.version) : dash)
    + row(t('common.uptime'), r.uptime ? esc(uptimeText(r.uptime)) : dash)
    + row(t('pages.devices.lastBoot'), up != null ? esc(fmtTs(now - up, false)) : dash)
    + row(t('common.host'), '<span class="dvm-mono">' + esc(r.host) + '</span>')
    + row(t('pages.devices.ports'), r.portsTotal != null ? esc(t('pages.devices.portsOf', { up: r.portsUp ?? 0, total: r.portsTotal })) : dash)
    + row(t('pages.devices.macTable'), r.hosts != null ? esc(String(r.hosts)) : dash)
    + row(t('pages.devices.sites'), sites.length ? sites.map((s) => pill(s, 'muted')).join(' ') : dash)
    + row(t('pages.devices.openAlerts'), r.openAlerts > 0
      ? '<span class="dv-alerts">' + r.openAlerts + '</span>' : '<span class="text-muted">' + esc(t('pages.devices.none')) + '</span>')
    + '</dl>';
}
