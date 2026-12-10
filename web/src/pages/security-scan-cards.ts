// The Security Scan page's cards, as pure functions of a report: markup out,
// nothing read from the page. security-scan.ts puts them in place and animates
// them; web/test/security-scan.test.ts checks them from a report.
//
// ── EVERY VALUE IS ESCAPED ──────────────────────────────────────────────────
//
// A finding's detail names router objects (a user, a service, an SSID, a
// certificate), which are the router's text, so every one goes through esc().
// The catalogue's own words (title, why, fix) are ours, and escaped anyway.

import { esc, pill } from '../dom';
import { keySlug, t, tGo } from '../i18n';
import { scoreGrade } from './tools-ping-cards';
import type { Finding, Report, CategoryScore } from '../gen/payloads';

/** A catalogue check's own words in the language in force. They are constants
 *  in Go and reach the browser beside the check's id, which is the catalog key
 *  (`scan.<id>.title|why|fix`); the English sent is shown when a language has
 *  none. A finding's detail is the router's text and is never passed through. */
export function words(f: Finding, part: 'title' | 'why' | 'fix'): string {
  const english = f[part];
  return english ? tGo('scan.' + f.id + '.' + part, english) : english;
}

/** A category's name in the language in force. The raw name stays the identity
 *  (grouping, the report's per-category scores); only the words shown change. */
export function categoryName(name: string): string {
  return name ? tGo('scan.category.' + keySlug(name), name) : name;
}

/** A grade's word: the ping Score's three thresholds, as the page and the
 *  Dashboard's Security Score card say them. */
export function gradeWord(grade: 'good' | 'fair' | 'poor'): string {
  return grade === 'good' ? t('pages.securityScan.gradeGood') : grade === 'fair' ? t('pages.securityScan.gradeFair') : t('pages.securityScan.gradeAtRisk');
}

/** A severity's word as a pill shows it, lower case; an unknown one stays as sent. */
export function sevWord(sev: string): string {
  switch (sev) {
    case 'critical': return t('pages.securityScan.sevCritical');
    case 'high': return t('pages.securityScan.sevHigh');
    case 'medium': return t('pages.securityScan.sevMedium');
    case 'low': return t('pages.securityScan.sevLow');
    case 'info': return t('pages.securityScan.sevInfo');
    default: return sev;
  }
}

/** The score ring's circumference (r=52 in a 120 box): the page's ring and the
 *  Dashboard's Security Score card share it. */
export const RING_C = 2 * Math.PI * 52;

/** A report's age, as the page and the Dashboard card say it. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return t('pages.securityScan.scannedJustNow');
  if (s < 3600) return t('pages.securityScan.scannedMinAgo', { n: Math.round(s / 60) });
  return t('pages.securityScan.scannedHoursAgo', { n: Math.round(s / 3600) });
}

/** The label under the score: its grade (the ping Score's thresholds) and how
 *  many issues. */
export function scoreLabel(r: Report): string {
  const issues = r.findings.filter((f) => f.status === 'fail' && f.severity !== 'info').length;
  return gradeWord(scoreGrade(r.score)) + ' · ' + t('pages.dashboard.secscore.issues', { count: issues });
}

/** A severity as a pill, by tone: critical red, high and medium amber (high a
 *  step heavier, `.pill.sec-sev-high` in app.css), low blue, anything else muted. */
export function sevPill(sev: string): string {
  const tone = sev === 'critical' ? 'err' : sev === 'high' || sev === 'medium' ? 'warn'
    : sev === 'low' ? 'rx' : 'muted';
  return sev === 'high' ? '<span class="pill pill-warn sec-sev-high">' + esc(sevWord(sev)) + '</span>' : pill(sevWord(sev), tone);
}

/** The page a finding is fixed on, as an Open link; nothing when it has none. */
export function openLink(f: Finding): string {
  return f.link ? '<a href="#" class="sec-open" data-goto="' + esc(f.link) + '">' + esc(t('pages.securityScan.openLink')) + '</a>' : '';
}

/** One category's bar: its score, pass/fail counts, and a grade colour. */
export function categoryRow(c: CategoryScore): string {
  const g = scoreGrade(c.score);
  return '<div class="sec-cat">' +
    '<div class="sec-cat-head"><span class="sec-cat-name">' + esc(categoryName(c.name)) + '</span>' +
    '<span class="sec-cat-score grade-' + g + '">' + c.score + '</span></div>' +
    '<div class="sec-bar"><div class="sec-bar-fill grade-' + g + '" style="width:' + c.score + '%"></div></div>' +
    '<div class="sec-cat-counts">' + esc(t('pages.dashboard.secscore.issues', { count: c.fail })) + ' · ' + esc(t('pages.securityScan.okCount', { count: c.pass })) +
    (c.unknown ? ' · ' + esc(t('pages.securityScan.unknownCount', { count: c.unknown })) : '') + '</div></div>';
}

/** The most urgent failed findings, most severe first (the report's order). */
export function topFindings(r: Report, n = 5): string {
  const fails = r.findings.filter((f) => f.status === 'fail' && f.severity !== 'info').slice(0, n);
  if (!fails.length) return '<div class="sec-empty">' + esc(t('pages.securityScan.nothingUrgent')) + '</div>';
  return fails.map((f) => '<div class="sec-top-row sev-' + esc(f.severity) + '">' +
    '<span class="sec-top-dot"></span><div class="sec-top-text"><div class="sec-top-title">' + esc(words(f, 'title')) + '</div>' +
    '<div class="sec-top-detail">' + esc(f.detail.slice(0, 3).join(', ')) + (f.detail.length > 3 ? ' …' : '') + '</div></div>' +
    sevPill(f.severity) + openLink(f) + '</div>').join('');
}

/** The checklist's short labels; a check with none shows its catalogue title. */
const SHORT: Record<string, () => string> = {
  'mgmt.mac-telnet': () => t('pages.securityScan.shortMgmtMacTelnet'),
  'mgmt.mac-winbox': () => t('pages.securityScan.shortMgmtMacWinbox'),
  'mgmt.discovery': () => t('pages.securityScan.shortMgmtDiscovery'),
  'mgmt.romon': () => t('pages.securityScan.shortMgmtRomon'),
  'fw.input-default-drop': () => t('pages.securityScan.shortFwInputDefaultDrop'),
  'fw.input-established': () => t('pages.securityScan.shortFwInputEstablished'),
  'fw.input-invalid': () => t('pages.securityScan.shortFwInputInvalid'),
  'fw.forward-wan': () => t('pages.securityScan.shortFwForwardWan'),
  'fw.forward-invalid': () => t('pages.securityScan.shortFwForwardInvalid'),
  'fw.dns-open-resolver': () => t('pages.securityScan.shortFwDnsOpenResolver'),
  'fw.wan-in-lan': () => t('pages.securityScan.shortFwWanInLan'),
  'fw.ipv6-input': () => t('pages.securityScan.shortFwIpv6Input'),
  'fw.ipv6-input-established': () => t('pages.securityScan.shortFwIpv6InputEstablished'),
  'fw.ipv6-input-invalid': () => t('pages.securityScan.shortFwIpv6InputInvalid'),
  'fw.ipv6-forward': () => t('pages.securityScan.shortFwIpv6Forward'),
  'fw.ipv6-forward-invalid': () => t('pages.securityScan.shortFwIpv6ForwardInvalid'),
};

/** A check as a ticked, crossed or unknown line. */
export function checkLine(f: Finding, label: string): string {
  const mark = f.status === 'pass' ? '✓' : f.status === 'fail' ? '✕' : '?';
  return '<div class="sec-check st-' + esc(f.status) + '" title="' + esc(words(f, 'title')) + '"><span class="sec-check-mark">' +
    mark + '</span>' + esc(label) + '</div>';
}

function checks(r: Report, ids: string[]): string {
  return ids.map((id) => r.findings.find((f) => f.id === id)).filter((f): f is Finding => !!f)
    .map((f) => checkLine(f, SHORT[f.id]?.() || words(f, 'title'))).join('');
}

/** The management services, green when restricted to addresses, red when
 *  plaintext, amber when open to any address, muted when disabled; then the
 *  layer-2 ways in. */
export function surfaceCard(r: Report): string {
  const svc = r.facts.services;
  const pills = svc.length ? svc.map((s) => {
    const tone = !s.enabled ? 'muted' : s.plaintext ? 'err' : s.restricted ? 'ok' : 'warn';
    const tip = !s.enabled ? t('pages.securityScan.svcDisabled') : s.plaintext ? t('pages.securityScan.svcPlaintext') : s.restricted ? t('pages.securityScan.svcRestricted') : t('pages.securityScan.svcOpen');
    return '<span class="pill pill-' + tone + ' sec-svc" title="' + esc(t('pages.securityScan.svcTip', { name: s.name, tip })) + '">' + esc(s.name) +
      (s.port ? ' <small>' + esc(s.port) + '</small>' : '') + '</span>';
  }).join('') : '<div class="sec-empty">' + esc(t('pages.securityScan.serviceListUnreadable')) + '</div>';
  return '<div class="sec-svc-row">' + pills + '</div>' +
    '<div class="sec-mini-list">' + checks(r, ['mgmt.mac-telnet', 'mgmt.mac-winbox', 'mgmt.discovery', 'mgmt.romon']) + '</div>';
}

/** The firewall baseline as a checklist. */
export function firewallCard(r: Report): string {
  return checks(r, ['fw.input-default-drop', 'fw.input-established', 'fw.input-invalid', 'fw.forward-wan',
    'fw.forward-invalid', 'fw.dns-open-resolver', 'fw.wan-in-lan', 'fw.ipv6-input', 'fw.ipv6-input-established',
    'fw.ipv6-input-invalid', 'fw.ipv6-forward', 'fw.ipv6-forward-invalid']);
}

function fact(label: string, value: string, bad = false): string {
  return '<div class="sec-fact"><span>' + esc(label) + '</span><b' + (bad ? ' class="sec-bad"' : '') + '>' +
    esc(value) + '</b></div>';
}

export function accountsCard(r: Report): string {
  const f = r.facts;
  const n = Number(f.minPasswordLen);
  const len = f.minPasswordLen === '' ? t('pages.securityScan.unknown') : n === 0 ? t('pages.securityScan.none') : t('pages.securityScan.characters', { n });
  return fact(t('pages.securityScan.accountsEnabled'), String(f.users)) +
    fact(t('pages.securityScan.withFullRights'), String(f.fullUsers), f.fullUsers > 2) +
    fact(t('pages.securityScan.minimumPasswordLength'), len, f.minPasswordLen !== '' && n < 8) +
    fact(t('pages.securityScan.defaultAdmin'), f.adminEnabled ? t('pages.securityScan.enabledLower') : t('pages.securityScan.svcDisabled'), f.adminEnabled);
}

export function updatesCard(r: Report): string {
  const f = r.facts;
  const behind = r.findings.some((x) => x.id === 'sys.update' && x.status === 'fail');
  const fwBehind = r.findings.some((x) => x.id === 'sys.firmware' && x.status === 'fail');
  return fact(t('pages.securityScan.routerosInstalled'), f.installed || t('pages.securityScan.unknown')) +
    fact(t('pages.securityScan.latest'), f.latest || t('pages.securityScan.notChecked'), behind) +
    fact(t('pages.securityScan.firmware'), f.firmwareCurrent ? f.firmwareCurrent + (fwBehind ? ' → ' + f.firmwareUpgrade : '') : t('pages.securityScan.noRouterboard'), fwBehind);
}

export function coverageCard(r: Report): string {
  const failed = Object.values(r.failed ?? {}).reduce((a, b) => a + b, 0);
  const unknown = r.findings.filter((f) => f.status === 'unknown');
  return fact(t('pages.securityScan.checksRun'), String(r.findings.length)) + fact(t('pages.securityScan.passed'), String(r.passed)) +
    fact(t('pages.securityScan.issues'), String(failed), failed > 0) + fact(t('pages.securityScan.couldNotBeAnswered'), String(unknown.length)) +
    (unknown.length ? '<div class="sec-unknown">' + unknown.map((f) => esc(words(f, 'title'))).join('<br>') + '</div>' : '');
}

/** One findings-table row. */
export function findingRow(f: Finding): string {
  return '<tr class="sec-row">' +
    '<td>' + sevPill(f.severity) + '</td>' +
    '<td><div class="sec-finding-title">' + esc(words(f, 'title')) + '</div>' +
    (f.detail.length ? '<div class="sec-finding-detail">' + esc(f.detail.join(', ')) + '</div>' : '') +
    '<div class="sec-finding-why">' + esc(words(f, 'why')) + '</div></td>' +
    '<td>' + pill(categoryName(f.category), 'rx') + '</td>' +
    '<td class="sec-fix">' + esc(words(f, 'fix')) + '</td>' +
    '<td>' + openLink(f) + '</td></tr>';
}

/** One passed-check row. */
export function passedRow(f: Finding): string {
  return '<tr><td>' + esc(words(f, 'title')) + '</td><td>' + pill(categoryName(f.category), 'rx') +
    '</td><td>' + sevPill(f.severity) + '</td></tr>';
}

const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** A finding's sort value: severity sorts by rank, not alphabetically. */
export function sortValue(f: Finding, col: string): string | number {
  if (col === 'severity') return SEV_RANK[f.severity] ?? 9;
  if (col === 'category') return categoryName(f.category);
  return words(f, 'title');
}
