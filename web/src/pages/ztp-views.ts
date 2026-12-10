// Zero-touch provisioning's markup, as pure functions: the Devices page's
// Provisioning section and its cards, the wizards' steps, the script panel
// and Settings → Provisioning's status. `ztp.ts` wires them.

import { esc, marks, pill } from '../dom';
import type { PillTone } from '../palette';
import { fieldHtml } from '../form';
import type { ZTPBatchView, ZTPDeviceView, ZTPPayload, ZTPStatus } from '../gen/payloads';
import { valuesGrid, type RouterOpt } from './config-management-deploy';
import type { VarDef } from './config-management-editor';
import { t } from '../i18n';

/** Each state as a person reads it, and its pill. */
// An example serial number, not words: it reads the same in every language.
const SERIAL_EXAMPLE = 'HF1234567AB';

export const STATE: Record<string, { word: () => string; tone: PillTone; hint: () => string }> = {
  awaiting: { word: () => t('pages.ztp.stateAwaiting'), tone: 'rx',
    hint: () => t('pages.ztp.hintAwaiting') },
  pending: { word: () => t('pages.ztp.statePending'), tone: 'warn',
    hint: () => t('pages.ztp.hintPending') },
  enrolled: { word: () => t('pages.ztp.stateEnrolled'), tone: 'alt', hint: () => t('pages.ztp.hintEnrolled') },
  provisioning: { word: () => t('pages.ztp.stateProvisioning'), tone: 'alt', hint: () => t('pages.ztp.hintProvisioning') },
  provisioned: { word: () => t('pages.ztp.stateProvisioned'), tone: 'tx', hint: () => '' },
  failed: { word: () => t('pages.ztp.stateFailed'), tone: 'err', hint: () => '' },
  rejected: { word: () => t('pages.ztp.stateRejected'), tone: 'muted', hint: () => t('pages.ztp.hintRejected') },
};

/** The devices the section shows: every one not yet a working router. A
 *  provisioned device is on the Devices grid like any other router. */
export function sectionDevices(p: ZTPPayload): ZTPDeviceView[] {
  const order = ['pending', 'failed', 'enrolled', 'provisioning', 'awaiting', 'rejected'];
  return p.devices.filter((d) => d.state !== 'provisioned')
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || b.createdAt - a.createdAt);
}

/** "in 6 days", "3 minutes ago": near times in words, from `now`. */
export function relTime(ms: number, now: number): string {
  if (!ms) return '';
  const d = ms - now, a = Math.abs(d);
  const [n, unit] = a < 90e3 ? [0, ''] : a < 90 * 60e3 ? [Math.round(a / 60e3), 'minute']
    : a < 36 * 3600e3 ? [Math.round(a / 3600e3), 'hour'] : [Math.round(a / 86400e3), 'day'];
  if (!unit) return d > 0 ? t('pages.ztp.inMoment') : t('pages.ztp.justNow');
  // Spelled out per unit and direction: a key is a literal, and each language has its own order of words.
  if (unit === 'minute') return d > 0 ? t('pages.ztp.inMinutes', { count: n }) : t('pages.ztp.minutesAgo', { count: n });
  if (unit === 'hour') return d > 0 ? t('pages.ztp.inHours', { count: n }) : t('pages.ztp.hoursAgo', { count: n });
  return d > 0 ? t('pages.ztp.inDays', { count: n }) : t('pages.ztp.daysAgo', { count: n });
}

const btn = (act: string, id: string, label: string, cls = 'sbtn-ghost'): string =>
  '<button class="sbtn ' + cls + ' ztp-btn" type="button" data-ztp-act="' + act + '" data-ztp-id="' + esc(id) + '">' +
  esc(label) + '</button>';

/** One device's card. */
export function deviceCard(d: ZTPDeviceView, now: number): string {
  const s = STATE[d.state] ?? { word: () => d.state, tone: 'muted' as PillTone, hint: () => '' };
  const mode = d.mode === 'local' ? t('pages.ztp.local') : d.mode === 'remote' ? t('pages.ztp.remote') : t('pages.ztp.calledHome');
  const facts: [string, string][] = [];
  if (d.serial) facts.push([t('pages.ztp.serial'), d.serial]);
  if (d.model) facts.push([t('common.model'), d.model]);
  if (d.version) facts.push(['RouterOS', d.version]);
  if (d.identity && d.identity !== d.label) facts.push([t('pages.ztp.identity'), d.identity]);
  if (d.tunnelIp) facts.push([t('pages.ztp.tunnel'), d.tunnelIp]);
  else if (d.source) facts.push([t('pages.ztp.from'), d.source]);
  if (d.batchName) facts.push([t('pages.ztp.script'), d.batchName]);
  if (d.state === 'awaiting' && d.expiresAt) {
    facts.push([d.expiresAt < now ? t('pages.ztp.expired') : t('pages.ztp.expires'), relTime(d.expiresAt, now)]);
  }
  if (d.firstSeen) facts.push([t('pages.ztp.firstSeen'), relTime(d.firstSeen, now)]);

  let actions = '';
  switch (d.state) {
    case 'pending':
      actions = btn('onboard', d.id, t('pages.ztp.onboard'), 'sbtn-primary') + btn('reject', d.id, t('pages.ztp.reject'), 'sbtn-danger');
      break;
    case 'awaiting':
      actions = btn('regenerate', d.id, t('pages.ztp.newScript')) + btn('delete', d.id, t('pages.ztp.remove'));
      break;
    case 'failed':
      actions = btn('retry', d.id, t('pages.ztp.tryAgain'), 'sbtn-primary') + btn('delete', d.id, t('pages.ztp.remove'));
      break;
    case 'rejected':
      actions = btn('delete', d.id, t('pages.ztp.forget'));
      break;
  }
  const busy = d.state === 'enrolled' || d.state === 'provisioning';
  const title = d.label || d.identity || d.serial || t('pages.ztp.unnamedDevice');
  return '<div class="ztp-card state-' + esc(d.state) + '">' +
    '<div class="ztp-card-head"><div class="ztp-card-name">' + esc(title) + '</div>' +
    '<span class="pill pill-' + s.tone + '">' + (busy ? '<span class="ztp-spin" aria-hidden="true"></span>' : '') +
    esc(s.word()) + '</span></div>' +
    '<div class="ztp-card-mode">' + pill(mode, 'muted') + '</div>' +
    (d.error ? '<div class="ztp-card-err">' + esc(d.error) + '</div>' : s.hint() ? '<div class="ztp-card-hint">' + esc(s.hint()) + '</div>' : '') +
    (facts.length ? '<dl class="ztp-facts">' + facts.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>' : '') +
    (d.runId ? '<div class="ztp-card-hint">' + esc(t('pages.ztp.deployIn')) + '</div>' : '') +
    (actions ? '<div class="ztp-card-actions">' + actions + '</div>' : '') + '</div>';
}

/** The Devices page's Provisioning section: its count and its cards, or '' when
 *  no device is on its way in. An empty section used to explain itself while
 *  provisioning was on; it was a permanent paragraph above the fleet, and the
 *  Add device button beside the search says the same thing. */
export function sectionHtml(p: ZTPPayload, now: number): string {
  const list = sectionDevices(p);
  const pending = list.filter((d) => d.state === 'pending').length;
  if (!list.length) return '';
  return '<div class="ztp-sec-head"><span class="ztp-sec-title">' + esc(t('pages.ztp.provisioning')) + '</span>' +
    '<span class="card-badge active-blue">' + list.length + '</span>' +
    (pending ? '<span class="ztp-sec-note">' + esc(t('pages.ztp.waitingOnboard', { count: pending })) + '</span>' : '') + '</div>' +
    '<div class="ztp-grid">' + list.map((d) => deviceCard(d, now)).join('') + '</div>';
}

/** The LAN address to suggest for a local device: the browser's own origin,
 *  unless that is this machine's loopback, which a router can never reach.
 *  Found in the live test, where a browser on the MikroDash host was offered
 *  http://localhost:3081. */
export function lanSuggestion(origin: string, hostname: string): string {
  return /^(localhost|127\.|\[?::1\]?$)/.test(hostname) ? '' : origin;
}

/** Why a remote device cannot be added yet, or ''. */
export function remoteBlocked(s: ZTPStatus): string {
  if (!s.enabled) return t('pages.ztp.switchOn');
  if (!s.up) return s.error ? t('pages.ztp.notRunningError', { error: s.error }) : t('pages.ztp.notRunning');
  if (!s.endpoint) return t('pages.ztp.setEndpoint');
  return '';
}

/** Step 1 of Add device: two choices. */
export function whereStep(mode: string, s: ZTPStatus): string {
  const blocked = remoteBlocked(s);
  const card = (m: string, title: string, lines: string, off = ''): string =>
    '<label class="ztp-choice' + (mode === m ? ' is-on' : '') + (off ? ' is-off' : '') + '">' +
    '<input type="radio" name="ztpMode" value="' + m + '"' + (mode === m ? ' checked' : '') + (off ? ' disabled' : '') + '>' +
    '<span class="ztp-choice-title">' + esc(title) + '</span><span class="ztp-choice-text">' + esc(lines) + '</span>' +
    (off ? '<span class="ztp-choice-off">' + esc(off) + '</span>' : '') + '</label>';
  return '<p class="ztp-lead">' + esc(t('pages.ztp.whereQ')) + '</p><div class="ztp-choices">' +
    card('remote', t('pages.ztp.remote'), t('pages.ztp.remoteText'), blocked) +
    card('local', t('pages.ztp.local'), t('pages.ztp.localText')) + '</div>';
}

export interface DeviceForm { label: string; serial: string; siteIds: string[]; days: number; lanUrl: string }
export interface SiteOpt { id: string; name: string }

export const SERIAL_RE = /^[A-Za-z0-9+/=._-]{0,64}$/;

/** Why the device step is incomplete, or ''. */
export function deviceProblem(f: DeviceForm, mode: string): string {
  if (!f.label.trim()) return t('pages.ztp.giveItAName');
  if (f.label.trim().length > 64) return t('pages.ztp.theNameIsLonger');
  if (!SERIAL_RE.test(f.serial.trim())) return t('pages.ztp.serialRule');
  if (mode === 'local' && !/^https?:\/\/[^\s/?#]+\/?$/.test(f.lanUrl.trim())) {
    return t('pages.ztp.lanUrlRule');
  }
  return '';
}

/** Step 2: what the device is called, and where it belongs. */
export function deviceStep(f: DeviceForm, mode: string, sites: SiteOpt[], facts?: ZTPDeviceView): string {
  const known = facts ? '<dl class="ztp-facts ztp-facts-wide">' + ([
    [t('pages.ztp.serial'), facts.serial], [t('common.model'), facts.model], ['RouterOS', facts.version], [t('pages.ztp.identity'), facts.identity],
    [t('pages.ztp.calledFrom'), facts.source], [t('pages.ztp.script'), facts.batchName],
  ] as [string, string][]).filter(([, v]) => v).map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') +
    '</dl>' : '';
  // The serial's help carries <code>, so its help line is written here rather
  // than through fieldHtml, which escapes help as text. Same three children.
  const sm = marks({ cmd: '<code>/system routerboard print</code>' });
  const serial = '<div class="ff"><label class="sform-label" for="ztpSerial">' + esc(t('pages.ztp.serialNumber')) + '</label>' +
    '<input id="ztpSerial" class="sform-input" maxlength="64" autocomplete="off" value="' + esc(f.serial) +
    '" placeholder="' + SERIAL_EXAMPLE + '"><div class="ff-help">' + sm.html(t('pages.ztp.serialHelp', sm.vars)) + '</div></div>';
  return known + '<div class="ff-grid">' +
    fieldHtml({ id: 'ztpLabel', label: t('common.name'), required: true },
      '<input id="ztpLabel" class="sform-input" maxlength="64" autocomplete="off" value="' + esc(f.label) +
      '" placeholder="' + esc(t('pages.ztp.branchPlaceholder')) + '">') +
    (facts ? '' : serial) +
    (mode === 'local' ? fieldHtml({ id: 'ztpLanUrl', label: t('pages.ztp.lanUrlLabel'), required: true,
      help: t('pages.ztp.lanUrlHelp') },
      '<input id="ztpLanUrl" class="sform-input" autocomplete="off" value="' + esc(f.lanUrl) +
      '" placeholder="http://192.168.88.10:3081">') : '') +
    (facts ? '' : fieldHtml({ id: 'ztpDays', label: t('pages.ztp.daysLabel') },
      '<select id="ztpDays" class="sform-input">' + [1, 7, 30, 90].map((n) => '<option value="' + n + '"' +
        (f.days === n ? ' selected' : '') + '>' + esc(t('pages.ztp.nDays', { count: n })) + '</option>').join('') +
      '</select>')) +
    (sites.length ? fieldHtml({ label: t('pages.ztp.sites'), full: true },
      '<div class="ff-multi">' +
      sites.map((s) => '<label><input type="checkbox" data-ztp-site="' + esc(s.id) + '"' +
        (f.siteIds.includes(s.id) ? ' checked' : '') + '>' + esc(s.name) + '</label>').join('') + '</div>') : '') +
    '</div>';
}

export interface TemplateOpt { id: string; name: string; description: string; canned: boolean }
export interface Finding { level: string; code: string; line?: number; message: string }
/** A template, opened for the wizard. */
export interface OpenTemplate { id: string; defs: VarDef[]; findings: Finding[] }

/** The checks that need an OK, one per code: the server accepts by code, since
 *  line numbers are not known until the device's own preview. */
export function ackCodes(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => f.level === 'ack' && !seen.has(f.code) && seen.add(f.code));
}

/** Why the configuration step is incomplete, or ''. */
export function configProblem(tpl: OpenTemplate | null, chosen: string, values: Record<string, string>,
  acked: Set<string>): string {
  if (!chosen) return '';
  if (!tpl || tpl.id !== chosen) return t('pages.ztp.openingTheTemplate');
  if (tpl.findings.some((f) => f.level === 'refuse')) return t('pages.ztp.cannotApply');
  for (const d of tpl.defs) {
    if (d.required && !(values[d.name] ?? d.default ?? '').trim()) return t('pages.ztp.fillIn', { name: d.label || d.name });
  }
  if (ackCodes(tpl.findings).some((f) => !acked.has(f.code))) return t('pages.ztp.tickOk');
  return '';
}

/** A credential profile the wizard can offer. */
export interface CredOpt { id: string; name: string; username: string; isDefault: boolean }

/**
 * The credential picker.
 *
 * ── THE DEFAULT IS PRE-SELECTED, NOT PRE-APPLIED ───────────────────────────
 *
 * `chosen` arrives already set to the default profile, so the common case is
 * one the operator does not have to think about - but it is a SELECT, visible
 * and changeable, rather than something applied silently. An account appearing
 * on a device because a box the operator never saw was ticked is the thing to
 * avoid.
 *
 * None is always offered and is what shows when no default is set.
 */
export function credPick(creds: CredOpt[], chosen: string): string {
  if (!creds.length) return '';
  return fieldHtml({ id: 'ztpCred', label: t('pages.ztp.credential'),
    help: t('pages.ztp.credHelp') },
  '<select id="ztpCred" class="sform-input"><option value="">' + esc(t('pages.ztp.noneCred')) + '</option>' +
    creds.map((c) => '<option value="' + esc(c.id) + '"' + (c.id === chosen ? ' selected' : '') + '>' +
      esc(c.name) + ' (' + esc(c.username) + ')' + (c.isDefault ? ' - ' + esc(t('pages.ztp.default')) : '') +
      '</option>').join('') + '</select>');
}

/** Step 3: a template to apply on arrival, its settings and its checks. */
export function configStep(templates: TemplateOpt[], chosen: string, tpl: OpenTemplate | null, label: string,
  values: Record<string, string>, acked: Set<string>, reveal: boolean,
  creds: CredOpt[] = [], cred = ''): string {
  const pick = fieldHtml({ id: 'ztpTpl', label: t('pages.ztp.applyOnArrival'),
    help: t('pages.ztp.applyHelp') },
  '<select id="ztpTpl" class="sform-input"><option value="">' + esc(t('pages.ztp.nothingOption')) + '</option>' +
    templates.map((tp) => '<option value="' + esc(tp.id) + '"' + (tp.id === chosen ? ' selected' : '') + '>' +
      esc(tp.name) + (tp.canned ? ' (' + esc(t('pages.ztp.builtIn')) + ')' : '') + '</option>').join('') + '</select>');
  // APPENDED TO `pick` ITSELF rather than to each return below: this function
  // has three exits and a credential that appeared on only one of them would be
  // a setting that vanishes when a template is chosen.
  const head = '<div class="ff-grid">' + pick + credPick(creds, cred) + '</div>';
  if (!chosen) return head;
  if (!tpl || tpl.id !== chosen) return head + '<div class="ztp-help">' + esc(t('pages.ztp.openingTheTemplate')) + '</div>';
  const one: RouterOpt[] = [{ id: 'device', label: label || t('pages.ztp.thisDevice') }];
  const grid = valuesGrid(tpl.defs, one, { device: values }, reveal);
  const refused = tpl.findings.filter((f) => f.level === 'refuse');
  const acks = ackCodes(tpl.findings);
  const notes = tpl.findings.filter((f) => f.level !== 'ack' && f.level !== 'refuse');
  return head + '<div class="ztp-sub">' + esc(t('pages.ztp.settings')) + '</div>' + grid +
    (refused.length ? '<div class="cfg-banner is-bad">' + refused.map((f) => esc(f.message)).join('<br>') + '</div>' : '') +
    (acks.length ? '<div class="ztp-sub">' + esc(t('pages.ztp.checksThatNeedYour')) + '</div><ul class="cfg-findings">' + acks.map((f) =>
      '<li class="cfg-finding cfg-lvl-ack"><label class="cfg-ack"><input type="checkbox" data-ztp-ack="' + esc(f.code) +
      '"' + (acked.has(f.code) ? ' checked' : '') + '> ' + esc(t('common.ok')) + '</label><span class="cfg-finding-msg">' + esc(f.message) +
      '</span></li>').join('') + '</ul>' : '') +
    (notes.length ? '<details class="ztp-notes"><summary>' + esc(t('pages.ztp.moreNotes', { count: notes.length })) + '</summary><ul class="cfg-findings">' + notes.map((f) =>
      '<li class="cfg-finding cfg-lvl-' + esc(f.level) + '"><span class="cfg-finding-msg">' + esc(f.message) +
      '</span></li>').join('') + '</ul></details>' : '');
}

/** What the server answers when it makes a script. */
export interface ScriptResult { script: string; filename: string; expiresAt: number }

/** The command that runs a script once the file is on the router. */
export const importCommand = (filename: string): string => '/import file-name=' + filename;

/** The script, how to run it, and when it stops working. */
export function scriptPanel(r: ScriptResult, now: number, what: string): string {
  const m = marks({ file: '<strong>' + esc(r.filename) + '</strong>', cmd: '<code>' + esc(importCommand(r.filename)) + '</code>' });
  return '<div class="ztp-script-head"><div><strong>' + esc(r.filename) + '</strong><div class="ztp-help">' + esc(what) +
    ' ' + esc(t('pages.ztp.stopsWorking', { when: relTime(r.expiresAt, now) })) + '</div></div><div class="ztp-script-btns">' +
    '<button class="sbtn sbtn-ghost" type="button" data-ztp-copy>' + esc(t('common.copy')) + '</button>' +
    '<button class="sbtn sbtn-primary" type="button" data-ztp-download>' + esc(t('pages.ztp.download')) + '</button></div></div>' +
    '<pre class="ztp-script" tabindex="0">' + esc(r.script) + '</pre>' +
    '<ol class="ztp-steps"><li>' + m.html(t('pages.ztp.stepUpload', m.vars)) + '</li><li>' + m.html(t('pages.ztp.stepRun', m.vars)) + '</li><li>' + esc(t('pages.ztp.stepPaste')) + '</li></ol>' +
    '<div class="cfg-banner is-warn">' + esc(t('pages.ztp.shownOnce')) + '</div>';
}

/** Settings → Provisioning's status line. */
export function statusLine(s: ZTPStatus): string {
  if (!s.enabled) return pill(t('pages.ztp.off'), 'muted') + ' ' + esc(t('pages.ztp.cannotCallHome'));
  if (!s.up) return pill(t('pages.ztp.notRunning2'), 'err') + ' ' + esc(s.error || t('pages.ztp.saveToStart'));
  return pill(t('pages.ztp.running'), 'tx') + ' ' + esc(t('pages.ztp.listening', { port: s.port, count: s.peers, seen: s.handshakes }));
}

/** Settings → Provisioning's generic scripts. */
export function batchRows(batches: ZTPBatchView[], now: number): string {
  if (!batches.length) return '<tr><td colspan="4" class="ztp-help">' + esc(t('pages.ztp.noScripts')) + '</td></tr>';
  return batches.map((b) => '<tr><td>' + esc(b.name) + '</td><td>' +
    (b.revokedAt ? pill(t('pages.ztp.revoked'), 'muted')
      : b.live ? pill(t('pages.ztp.live'), 'tx') + ' <span class="ztp-help">' +
        esc(t('pages.ztp.expiresWhen', { when: relTime(b.expiresAt, now) })) + '</span>'
        : pill(t('pages.ztp.expired'), 'muted')) + '</td><td>' + b.devices + '</td><td>' +
    (b.live ? '<button class="sbtn sbtn-danger ztp-btn" type="button" data-ztp-revoke="' + esc(b.id) + '">' + esc(t('pages.ztp.revoke')) + '</button>' : '') +
    '</td></tr>').join('');
}
