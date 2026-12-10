// The History and Drift tabs' markup, as pure functions: rows in, HTML out.

import { esc, type SortCol } from '../dom';
import { t } from '../i18n';
import type { PillTone } from '../palette';
import { hunksHTML } from '../diffview';
import type { Hunk } from '../gen/payloads';
import { fmtTs } from '../timefmt';
import { highlight } from './config-management-cards';

/** One run as GET /api/config/runs lists it. */
export interface RunRow {
  id: string;
  templateId: string | null;
  templateName: string;
  revision: number;
  method: string;
  state: string;
  startedBy: string;
  createdAt: number;
  finishedAt: number | null;
  error: string | null;
  /** Routers by how each ended: state → count. */
  routers: Record<string, number>;
}

/** One router of a run, as GET /api/config/runs/{id} gives it. */
export interface RunTarget {
  routerId: string;
  label: string;
  state: string;
  step: string | null;
  backupId: number | null;
  dryRunOutput: string | null;
  importOutput: string | null;
  failedLine: number | null;
  reconnectMs: number | null;
  warning: string | null;
  error: string | null;
}

export interface RunDetail {
  run: { bodyMasked: string };
  startedBy: string;
  targets: RunTarget[];
}

/** One baseline as GET /api/config/drift lists it. */
export interface DriftRow {
  templateId: string;
  templateName: string;
  routerId: string;
  routerLabel: string;
  takenAt: number;
}

/** What a check of one baseline found, or is doing. */
export type DriftCheck =
  | { state: 'checking' }
  /** `accept` when it was the accept that failed, not the check. */
  | { state: 'error'; message: string; accept?: boolean }
  | { state: 'done'; drifted: boolean; fingerprint: string; checkedAt: number; hunks: Hunk[]; truncated: boolean };

/** The key a baseline is held under: a template on a router. */
export const driftKey = (r: { templateId: string; routerId: string }): string => r.templateId + '|' + r.routerId;

const RUN_STATE: Record<string, { word: () => string; tone: PillTone }> = {
  done: { word: () => t('pages.config.runDeployed'), tone: 'ok' },
  halted: { word: () => t('pages.config.runStopped'), tone: 'err' },
  cancelled: { word: () => t('pages.config.runCancelled'), tone: 'muted' },
  interrupted: { word: () => t('pages.config.rsInterrupted'), tone: 'warn' },
  expired: { word: () => t('pages.config.rsExpired'), tone: 'muted' },
  canary: { word: () => t('pages.config.rsOn the canary'), tone: 'rx' },
  'awaiting-canary': { word: () => t('pages.config.rsAwaiting your OK'), tone: 'rx' },
  rolling: { word: () => t('pages.config.runRolling out'), tone: 'rx' },
};

const TARGET_STATE: Record<string, { word: () => string; tone: PillTone }> = {
  applied: { word: () => t('pages.config.tileApplied'), tone: 'ok' },
  failed: { word: () => t('pages.config.tileFailed'), tone: 'err' },
  'failed-partial': { word: () => t('pages.config.tilePartly applied'), tone: 'warn' },
  unknown: { word: () => t('pages.config.tileUnknown'), tone: 'warn' },
  'preflight-failed': { word: () => t('pages.config.tileNot started'), tone: 'err' },
  'not-attempted': { word: () => t('pages.config.tileSkipped'), tone: 'muted' },
  pending: { word: () => t('pages.config.tileWaiting'), tone: 'muted' },
  applying: { word: () => t('pages.config.tileWorking'), tone: 'rx' },
};

function pill(map: Record<string, { word: () => string; tone: PillTone }>, state: string): string {
  const k = map[state] ?? { word: () => state, tone: 'muted' as PillTone };
  return '<span class="pill pill-' + k.tone + '">' + esc(k.word()) + '</span>';
}

const METHOD: Record<string, () => string> = {
  additions: () => t('pages.config.addition'), 'full-export': () => t('pages.config.fullReplacement'), 'full-binary': () => t('pages.config.binaryClone'),
};

export const HISTORY_COLS: SortCol[] = [
  { key: 'createdAt', label: () => t('pages.config.started') },
  { key: 'templateName', label: () => t('pages.config.template') },
  { key: 'method', label: () => t('pages.config.method') },
  { key: 'state', label: () => t('pages.config.outcome') },
  { key: 'total', label: () => t('pages.config.routers') },
  { key: 'startedBy', label: () => t('pages.config.by') },
];

/** A run with the fields its sortable columns read. */
export type SortableRun = RunRow & { total: number };

export const sortable = (r: RunRow): SortableRun =>
  ({ ...r, total: Object.values(r.routers).reduce((a, b) => a + b, 0) });

/** The routers cell: how many applied, of how many. */
function routersCell(r: SortableRun): string {
  const ok = r.routers.applied ?? 0;
  const bad = r.total - ok - (r.routers['not-attempted'] ?? 0);
  return '<span class="cfg-hist-n">' + ok + '/' + r.total + '</span>' +
    (bad > 0 ? ' <span class="cfg-meta">' + esc(t('pages.config.notApplied', { n: bad })) + '</span>' : '');
}

/** The History table's body; the open run is followed by its detail row. */
export function historyRows(rows: SortableRun[], open: string, detail: RunDetail | null): string {
  return rows.map((r) => {
    const tr = '<tr class="cfg-hist-row' + (r.id === open ? ' is-open' : '') + '" data-run="' + esc(r.id) + '">' +
      '<td>' + esc(fmtTs(r.createdAt, false)) + '</td>' +
      '<td><strong>' + esc(r.templateName) + '</strong>' +
      (r.revision ? ' <span class="cfg-meta">' + esc(t('pages.config.rev', { n: r.revision })) + '</span>' : '') + '</td>' +
      '<td>' + esc(METHOD[r.method]?.() ?? r.method) + '</td>' +
      '<td>' + pill(RUN_STATE, r.state) + '</td>' +
      '<td>' + routersCell(r) + '</td>' +
      '<td>' + esc(r.startedBy) + '</td></tr>';
    if (r.id !== open) return tr;
    const inner = detail ? runDetail(r, detail) : '<div class="cfg-meta">' + esc(t('pages.config.readingTheRun')) + '</div>';
    return tr + '<tr class="cfg-hist-open"><td colspan="' + HISTORY_COLS.length + '">' + inner + '</td></tr>';
  }).join('');
}

/** A router's report from RouterOS, when it gave one. */
function output(title: string, text: string | null, failedLine: number | null): string {
  if (!text) return '';
  const lines = text.split('\n').map((l, i) => '<span class="cfg-out-line' +
    (failedLine && i + 1 === failedLine ? ' is-bad' : '') + '">' + esc(l) + '</span>').join('\n');
  return '<details class="cfg-prev-text"><summary>' + esc(title) + '</summary><pre class="cfg-code cfg-out">' +
    lines + '</pre></details>';
}

/** One run opened: each router and what it said, then what was sent. */
export function runDetail(r: RunRow, d: RunDetail): string {
  const targets = d.targets.map((tg) => {
    const facts = [
      tg.backupId ? t('pages.config.restoreBackups', { id: tg.backupId }) : '',
      tg.reconnectMs ? t('pages.config.backInLower', { s: (tg.reconnectMs / 1000).toFixed(1) }) : '',
      tg.failedLine ? t('pages.config.stoppedAt', { n: tg.failedLine }) : '',
      tg.state === 'applying' && tg.step ? t('pages.config.stepIs', { step: tg.step }) : '',
    ].filter(Boolean);
    return '<div class="cfg-hist-target"><div class="cfg-prev-head"><strong>' + esc(tg.label) + '</strong>' +
      pill(TARGET_STATE, tg.state) + (facts.length ? '<span class="cfg-meta">' + esc(facts.join(' · ')) + '</span>' : '') +
      '</div>' + (tg.error ? '<div class="cfg-banner is-bad">' + esc(tg.error) + '</div>' : '') +
      (tg.warning ? '<div class="cfg-banner is-warn">' + esc(tg.warning) + '</div>' : '') +
      output(t('pages.config.syntaxOut'), tg.dryRunOutput, null) +
      output(t('pages.config.importOut'), tg.importOutput, tg.failedLine) + '</div>';
  }).join('');
  // The run's error is usually one router's, named ("CHR Test: …"): shown
  // with that router already, it is not said twice.
  const own = !!r.error && !d.targets.some((tg) => tg.error && r.error?.endsWith(tg.error));
  return '<div class="cfg-hist-detail">' +
    (own ? '<div class="cfg-banner is-bad">' + esc(r.error) + '</div>' : '') +
    (targets || '<div class="cfg-meta">' + esc(t('pages.config.noRoutersWereRecorded')) + '</div>') +
    '<details class="cfg-prev-text"><summary>' + esc(t('pages.config.whatSent')) + '</summary>' +
    '<pre class="cfg-code md-ros">' + highlight(d.run.bodyMasked) + '</pre></details></div>';
}

export const DRIFT_COLS: SortCol[] = [
  { key: 'templateName', label: () => t('pages.config.template') },
  { key: 'routerLabel', label: () => t('pages.config.router') },
  { key: 'takenAt', label: () => t('pages.config.baseline') },
  { label: () => t('common.status') },
  { label: () => '' },
];

function driftStatus(c: DriftCheck | undefined): string {
  if (!c) return '<span class="pill pill-muted">' + esc(t('pages.config.notChecked')) + '</span>';
  if (c.state === 'checking') return '<span class="pill pill-rx">' + esc(t('pages.config.readingTheRouter')) + '</span>';
  if (c.state === 'error') {
    return '<span class="pill pill-err">' + esc(c.accept ? t('pages.config.notAccepted') : t('pages.config.couldNotCheck')) + '</span>';
  }
  return c.drifted ? '<span class="pill pill-warn">' + esc(t('pages.config.drifted')) + '</span>'
    : '<span class="pill pill-ok">' + esc(t('pages.config.asDeployed')) + '</span>';
}

/** The Drift table's body; a checked baseline that drifted can show its diff. */
export function driftRows(rows: DriftRow[], checks: Record<string, DriftCheck>, open: string): string {
  return rows.map((r) => {
    const key = driftKey(r);
    const c = checks[key];
    const busy = c?.state === 'checking';
    const drifted = c?.state === 'done' && c.drifted;
    const acts = '<button class="sbtn sbtn-outline is-sm" type="button" data-drift-act="check"' + (busy ? ' disabled' : '') + '>' +
      esc(c ? t('pages.config.checkAgain') : t('pages.config.check')) + '</button>' +
      (drifted ? '<button class="sbtn sbtn-outline is-sm" type="button" data-drift-act="diff">' +
        esc(open === key ? t('pages.config.hideChanges') : t('pages.config.showChanges')) + '</button>' : '');
    const tr = '<tr data-drift="' + esc(key) + '"><td><strong>' + esc(r.templateName) + '</strong></td>' +
      '<td>' + esc(r.routerLabel) + '</td><td>' + esc(fmtTs(r.takenAt, false)) + '</td>' +
      '<td>' + driftStatus(c) + (c?.state === 'done' ? ' <span class="cfg-meta">' +
        esc(fmtTs(c.checkedAt, false)) + '</span>' : '') + '</td>' +
      '<td class="cfg-drift-acts">' + acts + '</td></tr>';
    if (c?.state === 'error') {
      return tr + '<tr class="cfg-hist-open"><td colspan="' + DRIFT_COLS.length + '"><div class="cfg-banner is-bad">' +
        esc(c.message) + '</div></td></tr>';
    }
    if (c?.state !== 'done' || !c.drifted || open !== key) return tr;
    return tr + '<tr class="cfg-hist-open" data-drift="' + esc(key) + '"><td colspan="' + DRIFT_COLS.length + '">' +
      driftDiff(c.hunks, c.truncated) + '</td></tr>';
  }).join('');
}

/** A drifted baseline: what changed since the deploy, and the two ways on. */
export function driftDiff(hunks: Hunk[], truncated: boolean): string {
  return '<div class="cfg-hist-detail"><p class="cfg-meta">' + esc(t('pages.config.diffLegend')) + '</p>' +
    (truncated ? '<div class="cfg-banner is-warn">' + esc(t('pages.config.theDifferenceIsToo')) + '</div>' : '') +
    '<div class="bk-diff cfg-drift-diff">' + hunksHTML(hunks) + '</div>' +
    '<div class="cfg-drift-go"><button class="sbtn sbtn-primary is-sm" type="button" data-drift-act="reapply">' + esc(t('pages.config.reApplyTheTemplate')) +
    '</button><button class="sbtn sbtn-outline is-sm" type="button" data-drift-act="accept">' + esc(t('pages.config.acceptAsTheNew')) +
    '</button></div></div>';
}
