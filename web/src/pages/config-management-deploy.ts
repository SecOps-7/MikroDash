// The Deploy tab's markup, as pure functions: the router picker, the settings
// grid, each router's preview, and the rollout's tiles.

import { esc, marks } from '../dom';
import { t } from '../i18n';
import type { CfgDeployPayload, CfgDeployTarget } from '../gen/payloads';
import { findingRow, highlight, varLabel } from './config-management-cards';
import type { VarDef } from './config-management-editor';

export interface RouterOpt { id: string; label: string; host?: string; model?: string; siteIds?: string[] }

export interface Finding { level: string; code: string; line?: number; message: string }

/** What one router's preview answered (POST …/preview). */
export interface RouterPreview {
  routerId: string;
  error?: string;
  fields?: Record<string, string>;
  hash?: string;
  rendered?: string;
  findings?: Finding[];
  lockClass?: boolean;
  target?: { board: string; serial: string; osVersion: string };
}

/** A finding's key, as the server's cfgdeploy.FindingKey writes it. */
export const findingKey = (f: Finding): string => f.code + '@' + (f.line ?? 0);

/** A fresh password for a secret setting: 20 letters and digits from the
 *  browser's CSPRNG. A secret has no default on purpose (one would be the
 *  same on every install), so the Deploy tab fills it with one of these. */
export function newSecret(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const out: string[] = [];
  // Rejection sampling: only bytes below the largest multiple of the alphabet
  // are used, so no letter is likelier than another.
  const limit = 256 - (256 % abc.length);
  while (out.length < 20) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < limit && out.length < 20) out.push(abc[b % abc.length] as string);
    }
  }
  return out.join('');
}

/** The template's settings with these values as their defaults: what "Save
 *  these settings as the template's defaults" stores. A secret keeps no
 *  default, since it would be stored with the template. */
export function defaultsFromValues(defs: VarDef[], values: Record<string, string>): VarDef[] {
  return defs.map((d) => {
    if (d.type === 'secret') return { ...d, default: undefined };
    const v = (values[d.name] ?? '').trim();
    return { ...d, default: v || undefined };
  });
}

/** The settings grid: a row per router, a column per setting, and a first row
 *  that fills them all. Passwords are hidden unless `reveal`. */
export function valuesGrid(defs: VarDef[], routers: RouterOpt[], values: Record<string, Record<string, string>>,
  reveal = false, tplId = ''): string {
  if (!defs.length) return '<div class="cfg-meta">' + esc(t('pages.config.thisTemplateAsksFor')) + '</div>';
  if (!routers.length) return '<div class="cfg-meta">' + esc(t('pages.config.pickRoutersFirst')) + '</div>';
  const kind = (d: VarDef): string => (d.type === 'secret' && !reveal ? 'password' : 'text');
  const secrets = defs.some((d) => d.type === 'secret');
  const cell = (rid: string, d: VarDef): string => {
    const v = values[rid]?.[d.name] ?? (d.type === 'secret' ? '' : d.default ?? '');
    return '<td><input class="sform-input" data-dep-val="' + esc(rid) + '" data-dep-var="' +
      esc(d.name) + '" type="' + kind(d) + '" value="' + esc(v) + '" placeholder="' + esc(d.type) + '" autocomplete="off"></td>';
  };
  return (secrets ? '<label class="cfg-reveal"><input type="checkbox" data-dep-reveal' + (reveal ? ' checked' : '') +
    '> ' + esc(t('pages.config.showPasswords')) + ' <span class="cfg-meta">(' + esc(t('pages.config.showPwNote')) + ')</span></label>' : '') +
    '<div class="cfg-scroll"><table class="table cfg-grid-vals"><thead><tr><th>' + esc(t('pages.config.router')) + '</th>' +
    defs.map((d) => '<th><span class="cfg-var">{{' + esc(d.name) + '}}</span>' +
      (d.label ? '<div class="cfg-meta">' + esc(varLabel(tplId, d)) + '</div>' : '') + '</th>').join('') +
    '</tr></thead><tbody><tr class="cfg-grid-all"><td>' + esc(t('pages.config.allRouters')) + '</td>' +
    defs.map((d) => '<td><input class="sform-input" data-dep-all-var="' + esc(d.name) + '" type="' +
      kind(d) + '" placeholder="' + esc(t('pages.config.fillEveryRow')) + '" autocomplete="off"></td>').join('') +
    '</tr>' + routers.map((r) => '<tr><td>' + esc(r.label) + '</td>' + defs.map((d) => cell(r.id, d)).join('') + '</tr>').join('') +
    '</tbody></table></div>';
}

/** One router's preview: its identity, the checks (an OK box for each that
 *  needs one), and the text it would receive. */
export function previewCard(label: string, p: RouterPreview, acked: Set<string>): string {
  if (p.error) {
    const fields = p.fields ? Object.entries(p.fields).map(([k, v]) => '<li><span class="cfg-var">{{' + esc(k) + '}}</span> ' +
      esc(v) + '</li>').join('') : '';
    return '<div class="cfg-prev is-bad"><div class="cfg-prev-head"><strong>' + esc(label) + '</strong>' +
      '<span class="pill pill-err">' + esc(t('pages.config.cannotDeploy')) + '</span></div><div class="cfg-prev-msg">' + esc(p.error) +
      '</div>' + (fields ? '<ul class="cfg-prev-fields">' + fields + '</ul>' : '') + '</div>';
  }
  const findings = p.findings ?? [];
  const refused = findings.some((f) => f.level === 'refuse');
  // One OK per key: an acknowledgement is of a code on a line, so two findings
  // sharing both (source= and policy= on one script line) are one tick. Two
  // boxes on one key fought: unticking either cleared the other's.
  const msgs = new Map<string, string[]>();
  for (const f of findings) {
    if (f.level !== 'ack') continue;
    const k = findingKey(f);
    if (msgs.has(k)) msgs.get(k)!.push(f.message);
    else msgs.set(k, [f.message]);
  }
  const checks = findings.map((f) => {
    if (f.level !== 'ack') return findingRow(f);
    const k = findingKey(f);
    const all = msgs.get(k);
    if (!all) return '';
    msgs.delete(k);
    const key = p.routerId + '|' + k;
    return '<li class="cfg-finding cfg-lvl-ack"><label class="cfg-ack"><input type="checkbox" data-dep-ack="' +
      esc(p.routerId) + '" data-key="' + esc(k) + '"' + (acked.has(key) ? ' checked' : '') + '> ' + esc(t('common.ok')) + '</label>' +
      '<span class="cfg-meta">' + esc(t('pages.config.line', { n: f.line ?? 0 })) + '</span><span class="cfg-finding-msg">' +
      all.map(esc).join('<br>') + '</span></li>';
  }).join('');
  const tg = p.target;
  return '<div class="cfg-prev' + (refused ? ' is-bad' : '') + '"><div class="cfg-prev-head"><strong>' + esc(label) + '</strong>' +
    (tg ? '<span class="cfg-meta">' + esc(tg.board) + ' · RouterOS ' + esc(tg.osVersion) + '</span>' : '') +
    (p.lockClass ? '<span class="pill pill-warn">' + esc(t('pages.config.autoRevertArmed')) + '</span>' : '') +
    (refused ? '<span class="pill pill-err">' + esc(t('pages.config.refused')) + '</span>' : '') + '</div>' +
    (findings.length ? '<ul class="cfg-findings">' + checks + '</ul>' : '<div class="cfg-meta">' + esc(t('pages.config.nothingToFlag')) + '</div>') +
    '<details class="cfg-prev-text"><summary>' + esc(t('pages.config.whatThisRouterWill')) + '</summary><pre class="cfg-code md-ros">' +
    highlight(p.rendered ?? '') + '</pre></details></div>';
}

/** Why the deploy may not start yet, or '' when it may: every router previewed,
 *  nothing refused, every acknowledgement ticked. */
export function readyToStart(ids: string[], previews: Record<string, RouterPreview>, acked: Set<string>): string {
  if (!ids.length) return t('pages.config.pickAtLeastOne');
  for (const id of ids) {
    const p = previews[id];
    if (!p || !p.hash) return p?.error ? t('pages.config.aRouterCannotTake') : t('pages.config.previewEveryRouterFirst');
    for (const f of p.findings ?? []) {
      if (f.level === 'refuse') return t('pages.config.aCheckRefusesThis');
      if (f.level === 'ack' && !acked.has(id + '|' + findingKey(f))) return t('pages.ztp.tickOk');
    }
  }
  return '';
}

const TILE: Record<string, { cls: string; word: () => string }> = {
  pending: { cls: 'is-queued', word: () => t('pages.config.tileWaiting') },
  applying: { cls: 'is-active', word: () => t('pages.config.tileWorking') },
  applied: { cls: 'is-ok', word: () => t('pages.config.tileApplied') },
  failed: { cls: 'is-bad', word: () => t('pages.config.tileFailed') },
  'failed-partial': { cls: 'is-part', word: () => t('pages.config.tilePartly applied') },
  unknown: { cls: 'is-part', word: () => t('pages.config.tileUnknown') },
  'preflight-failed': { cls: 'is-bad', word: () => t('pages.config.tileNot started') },
  'not-attempted': { cls: 'is-skip', word: () => t('pages.config.tileSkipped') },
};

const STEP: Record<string, () => string> = {
  sweep: () => t('pages.config.stepTidying old files'), backup: () => t('pages.config.stepTaking a restore point'), upload: () => t('pages.config.stepUploading'), 'dry-run': () => t('pages.config.stepChecking syntax on the router'),
  recheck: () => t('pages.config.stepChecking nothing moved'), arm: () => t('pages.config.stepArming the auto-revert'), import: () => t('pages.config.stepApplying'), reconnect: () => t('pages.config.stepLogging in afresh'),
  disarm: () => t('pages.config.stepDisarming the auto-revert'), baseline: () => t('pages.config.stepRecording the baseline'), reverting: () => t('pages.config.stepWaiting for the revert'),
  reset: () => t('pages.config.stepResetting'), reboot: () => t('pages.config.stepWaiting for the reboot'),
};

export function deployTile(tg: CfgDeployTarget): string {
  const k = TILE[tg.state] ?? { cls: 'is-queued', word: () => tg.state };
  const detail = tg.state === 'applying' ? STEP[tg.step]?.() ?? tg.step
    : tg.message || (tg.state === 'applied' && tg.reconnectMs ? t('pages.config.backIn', { s: (tg.reconnectMs / 1000).toFixed(1) }) : '');
  return '<div class="cfg-tile ' + k.cls + '"><div class="cfg-tile-ring"></div><div class="cfg-tile-body">' +
    '<div class="cfg-tile-name">' + esc(tg.label) + (tg.canary ? '<span class="pill pill-alt">' + esc(t('pages.config.canary')) + '</span>' : '') +
    '</div><div class="cfg-tile-state">' + esc(k.word()) + (tg.reverted ? ' · ' + esc(t('pages.config.reverted')) : '') + '</div>' +
    (detail ? '<div class="cfg-tile-detail">' + esc(detail) + '</div>' : '') +
    (tg.backupId ? '<div class="cfg-meta">' + esc(t('pages.config.restorePoint', { id: tg.backupId })) + '</div>' : '') + '</div></div>';
}

const RUN_WORD: Record<string, () => string> = {
  canary: () => t('pages.config.runDeploying to the canary'), 'awaiting-canary': () => t('pages.config.runThe canary is done: your call'), rolling: () => t('pages.config.runRolling out'),
  done: () => t('pages.config.runDeployed'), halted: () => t('pages.config.runStopped'), cancelled: () => t('pages.config.runCancelled'), interrupted: () => t('pages.config.runInterrupted by a restart'),
};

export function rolloutView(p: CfgDeployPayload): string {
  if (!p.runId) return '';
  const live = p.state === 'canary' || p.state === 'rolling' || p.state === 'awaiting-canary';
  const ask = p.state === 'awaiting-canary'
    ? '<div class="cfg-decide"><span>' + marks({ n: '<strong>' + p.targets.length + '</strong>' }).html(t('pages.config.canaryAsk', marks({ n: '<strong>' + p.targets.length + '</strong>' }).vars)) + '</span><input class="sform-input sform-sm" id="cfgDepCount" ' +
      'autocomplete="off" placeholder="' + p.targets.length + '"><button class="sbtn sbtn-primary is-sm" type="button" ' +
      'id="cfgDepContinue">' + esc(t('pages.config.continue')) + '</button></div>'
    : '';
  const reset = p.kind === 'full-export'
    ? '<div class="cfg-banner is-warn">' + esc(t('pages.config.fullReset')) + '</div>'
    : '';
  return '<div class="cfg-roll-head state-' + esc(p.state) + '"><div><div class="cfg-roll-title">' +
    esc(RUN_WORD[p.state]?.() ?? p.state) + '</div><div class="cfg-meta">' + esc(p.templateName) + ' · ' +
    esc(t('pages.config.startedBy', { who: p.startedBy })) + '</div></div>' + (live ? '<button class="sbtn sbtn-outline is-sm" type="button" id="cfgDepCancel">' + esc(t('common.cancel')) + '</button>' : '') +
    '</div>' + (p.error ? '<div class="cfg-banner is-bad">' + esc(p.error) + '</div>' : '') + reset + ask +
    '<div class="cfg-tiles">' + p.targets.map(deployTile).join('') + '</div>';
}
