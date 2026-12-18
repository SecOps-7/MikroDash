// The Config Management page's markup, as pure functions: data in, HTML out.
// config-management.ts owns the wiring; everything here is testable without a
// socket, a fetch or a page.

import { esc } from '../dom';
import { t, tGo } from '../i18n';
import type { PillTone } from '../palette';
import { tokenizeRouterOS } from '../markdown';

/** One template as the Library shows it: canned or stored, one shape. */
export interface LibTemplate {
  id: string;
  name: string;
  description: string;
  /** home, office, security, monitoring, network, or custom. */
  category: string;
  kind: 'fragment' | 'full-export' | 'full-binary';
  canned: boolean;
  version: number;
  lockClass: boolean;
  scope: string[];
  variables: number;
  tags: string[];
  baseline: string | null;
  updatedAt: number;
}

/** A shipped template's words in the language in force: `tpl.<canned id>.name|description`
 *  in the Go catalog. A template an operator wrote is theirs and is shown as typed. */
function tplWords(tpl: LibTemplate, part: 'name' | 'description'): string {
  const english = tpl[part];
  return tpl.canned && english ? tGo('tpl.' + tpl.id.slice('canned:'.length) + '.' + part, english) : english;
}
/** The settings MikroDash fills in itself, which no template declares: their
 *  labels are one set (`tpl.server.var.<name>`), whatever the template. */
const SERVER_VARS: ReadonlySet<string> = new Set(['mgmt_src', 'api_service', 'api_user']);

/** A setting's label in the language in force. A canned template's labels are
 *  `tpl.<id>.var.<name>`; one an operator wrote is theirs and is shown as typed.
 *  `tplId` is the library id (`canned:<id>`), or '' when the template is unknown. */
export function varLabel(tplId: string, d: { name: string; label?: string }): string {
  const english = d.label ?? '';
  if (!english) return '';
  if (SERVER_VARS.has(d.name)) return tGo('tpl.server.var.' + d.name, english);
  return tplId.startsWith('canned:') ? tGo('tpl.' + tplId.slice('canned:'.length) + '.var.' + d.name, english) : english;
}

export const tplName = (tpl: LibTemplate): string => tplWords(tpl, 'name');
export const tplDescription = (tpl: LibTemplate): string => tplWords(tpl, 'description');

// The key is the machine value a template's category carries; the label is its display name.
export const CATEGORIES: { key: string; label: () => string }[] = [
  { key: 'all', label: () => t('common.all') },
  { key: 'home', label: () => t('pages.config.catHome') },
  { key: 'office', label: () => t('pages.config.catOffice') },
  { key: 'security', label: () => t('pages.config.catSecurity') },
  { key: 'monitoring', label: () => t('pages.config.catMonitoring') },
  { key: 'network', label: () => t('pages.config.catNetwork') },
  { key: 'custom', label: () => t('pages.config.catCustom') },
];

/** The external generator. A plain link that never carries data. */
export const GENERATOR_URL = 'https://extremehosting.nl/configurator/en/mikrotik';

/** Each category's glyph: a 24px stroke icon. */
const GLYPHS: Record<string, string> = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/>',
  office: '<rect x="4" y="3.5" width="16" height="17" rx="1.5"/><path d="M8 8h2M14 8h2M8 12h2M14 12h2M10.5 20.5v-3.5h3v3.5"/>',
  security: '<path d="M12 21.5s7.5-3.6 7.5-9.5V5.5L12 2.8 4.5 5.5V12c0 5.9 7.5 9.5 7.5 9.5z"/><path d="M8.8 12.2l2.2 2.2 4.3-4.6"/>',
  monitoring: '<path d="M3 12h3.5l2.5-6 4 12 2.5-6H21"/>',
  network: '<circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="18.5" r="2.2"/><circle cx="19" cy="18.5" r="2.2"/><path d="M12 7.2v4.3M12 11.5 6.4 16.7M12 11.5l5.6 5.2"/>',
  custom: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14.5 7.5l3 3"/>',
};

export function glyph(category: string): string {
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (GLYPHS[category] ?? GLYPHS.custom) + '</svg>';
}

/** Highlighted template text: RouterOS's colours, placeholders in their own. */
export function highlight(src: string): string {
  const out: string[] = [];
  const re = /\{\{[a-z][a-z0-9_]*\}\}/g;
  let last = 0;
  const plain = (s: string): void => {
    for (const tk of tokenizeRouterOS(s)) {
      out.push(tk.cls ? '<span class="' + tk.cls + '">' + esc(tk.text) + '</span>' : esc(tk.text));
    }
  };
  for (let m = re.exec(src); m; m = re.exec(src)) {
    plain(src.slice(last, m.index));
    out.push('<span class="cfg-var">' + esc(m[0]) + '</span>');
    last = m.index + m[0].length;
  }
  plain(src.slice(last));
  return out.join('');
}

function kindPill(tpl: LibTemplate): string {
  if (tpl.canned) return '<span class="pill pill-rx">' + esc(t('pages.config.canned')) + '</span>';
  if (tpl.kind === 'full-export') return '<span class="pill pill-alt">' + esc(t('pages.config.fullExport')) + '</span>';
  if (tpl.kind === 'full-binary') return '<span class="pill pill-alt">' + esc(t('pages.config.binaryClone')) + '</span>';
  return '<span class="pill pill-pink">' + esc(t('pages.config.catCustom')) + '</span>';
}

/** One Library card. */
export function templateCard(tpl: LibTemplate): string {
  const scope = tpl.scope.slice(0, 3).map((m) => '<span class="pill pill-muted">' + esc(m) + '</span>').join('') +
    (tpl.scope.length > 3 ? '<span class="pill pill-muted">+' + (tpl.scope.length - 3) + '</span>' : '');
  const lock = tpl.lockClass
    ? '<span class="pill pill-warn" title="' + esc(t('pages.config.lockTitle')) + '">' + esc(t('pages.config.lockPill')) + '</span>'
    : '';
  const vars = tpl.variables
    ? '<span class="cfg-meta">' + esc(t('pages.config.nSettings', { count: tpl.variables })) + '</span>'
    : '<span class="cfg-meta">' + esc(t('pages.config.noSettings')) + '</span>';
  return '<article class="cfg-tpl cfg-cat-' + esc(tpl.category) + '" data-cfg-id="' + esc(tpl.id) + '">' +
    '<div class="cfg-tpl-rail"></div>' +
    '<header class="cfg-tpl-head"><span class="cfg-glyph">' + glyph(tpl.category) + '</span>' +
    '<div class="cfg-tpl-titles"><h4 class="cfg-tpl-name">' + esc(tplName(tpl)) + '</h4>' +
    '<div class="cfg-tpl-pills">' + kindPill(tpl) + (tpl.canned ? '<span class="cfg-meta">v' + tpl.version + '</span>' : '') +
    '</div></div></header>' +
    '<p class="cfg-tpl-desc">' + esc(tplDescription(tpl) || t('pages.config.noDescription')) + '</p>' +
    (lock ? '<div class="cfg-tpl-lock">' + lock + '</div>' : '') +
    '<div class="cfg-tpl-scope">' + scope + '</div>' +
    '<footer class="cfg-tpl-foot">' + vars +
    '<span class="cfg-tpl-actions">' +
    (tpl.canned ? '<button class="sbtn sbtn-outline is-sm" type="button" data-cfg-act="preview">' + esc(t('common.preview')) + '</button>' +
      '<button class="sbtn sbtn-outline is-sm" type="button" data-cfg-act="clone">' + esc(t('pages.config.customise')) + '</button>'
      : '<button class="sbtn sbtn-outline is-sm" type="button" data-cfg-act="edit">' + esc(t('common.edit')) + '</button>' +
      '<button class="sbtn sbtn-outline is-sm" type="button" data-cfg-act="clone">' + esc(t('pages.config.duplicate')) + '</button>') +
    '<button class="sbtn sbtn-primary is-sm" type="button" data-cfg-act="deploy">' + esc(t('pages.config.deploy')) + '</button>' +
    '</span></footer></article>';
}

/** The external generator: always last, always marked as leaving MikroDash. */
export function generatorCard(): string {
  return '<article class="cfg-tpl cfg-external">' +
    '<header class="cfg-tpl-head"><span class="cfg-glyph">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/>' +
    '<path d="M18 14v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V7.5A1.5 1.5 0 0 1 5.5 6H10"/></svg></span>' +
    '<div class="cfg-tpl-titles"><h4 class="cfg-tpl-name">' + esc(t('pages.config.mikrotikConfigGenerator')) + '</h4>' +
    '<div class="cfg-tpl-pills"><span class="pill pill-pink">' + esc(t('pages.config.externalSite')) + '</span></div></div></header>' +
    '<p class="cfg-tpl-desc">' + esc(t('pages.config.generatorText')) + '</p>' +
    '<footer class="cfg-tpl-foot"><span class="cfg-meta">' + esc(t('pages.config.nothingIsSentTo')) + '</span>' +
    '<span class="cfg-tpl-actions"><a class="sbtn sbtn-primary is-sm" href="' + GENERATOR_URL + '" target="_blank" ' +
    'rel="noopener noreferrer">' + esc(t('pages.config.openGenerator')) + '</a></span></footer></article>';
}

/** The Library grid for one category and search. */
export function libraryGrid(all: LibTemplate[], category: string, query: string): string {
  const q = query.trim().toLowerCase();
  const shown = all.filter((tpl) => (category === 'all' || tpl.category === category) &&
    (!q || (tplName(tpl) + ' ' + tplDescription(tpl) + ' ' + tpl.tags.join(' ') + ' ' + tpl.scope.join(' ')).toLowerCase().includes(q)));
  const cards = shown.map(templateCard).join('');
  const empty = shown.length ? '' : '<div class="cfg-empty">' +
    esc(category === 'custom' && !q ? t('pages.config.noCustom') : t('pages.config.nothingMatches')) + '</div>';
  return '<div class="cfg-grid">' + cards + generatorCard() + '</div>' + empty;
}

/** The segmented control, the active one marked. */
export function categoryBar(active: string, counts: Record<string, number>): string {
  return CATEGORIES.map((c) => '<button type="button" class="cfg-seg' + (c.key === active ? ' active' : '') +
    '" data-cfg-cat="' + c.key + '" aria-pressed="' + (c.key === active) + '">' + esc(c.label()) +
    '<span class="cfg-seg-n">' + (counts[c.key] ?? 0) + '</span></button>').join('');
}

/** The stat strip's tiles. */
export function statStrip(all: LibTemplate[]): string {
  const canned = all.filter((tpl) => tpl.canned).length;
  const tile = (n: number | string, label: string, cls = ''): string =>
    '<div class="cfg-stat ' + cls + '"><div class="cfg-stat-n">' + n + '</div><div class="cfg-stat-l">' +
    esc(label) + '</div></div>';
  return tile(canned, t('pages.config.canned'), 'cfg-stat-canned') + tile(all.length - canned, t('pages.config.catCustom'), 'cfg-stat-custom') +
    tile(all.filter((tpl) => tpl.lockClass).length, t('pages.config.withAutoRevert'), 'cfg-stat-lock') +
    tile(new Set(all.map((tpl) => tpl.category)).size, t('pages.config.categories'));
}

/** A template read in full, as the preview drawer shows it. */
export interface TemplateDetail {
  description: string;
  body: string;
  variables: { name: string; type: string; label?: string; default?: string; required?: boolean }[];
  findings: { level: string; code: string; line?: number; message: string }[];
}

const LEVEL_LABEL: Record<string, () => string> = {
  refuse: () => t('pages.config.refused'), ack: () => t('pages.config.needsYourOk'), warn: () => t('pages.config.note'),
};
const LEVEL_TONE: Record<string, PillTone> = { refuse: 'err', ack: 'warn', warn: 'rx' };

/** One finding: its level as a pill, its line, and what it means. */
export function findingRow(f: TemplateDetail['findings'][number]): string {
  return '<li class="cfg-finding cfg-lvl-' + esc(f.level) + '"><span class="pill pill-' + (LEVEL_TONE[f.level] ?? 'muted') + '">' +
    esc(LEVEL_LABEL[f.level]?.() ?? f.level) + '</span>' + (f.line ? '<span class="cfg-meta">' + esc(t('pages.config.line', { n: f.line })) + '</span>' : '') +
    '<span class="cfg-finding-msg">' + esc(f.message) + '</span></li>';
}

export function drawerBody(d: TemplateDetail, tplId = ''): string {
  const vars = d.variables.length
    ? '<table class="table cfg-vars"><thead><tr><th>' + esc(t('pages.config.setting')) + '</th><th>' + esc(t('pages.config.type')) + '</th><th>' + esc(t('pages.config.default')) + '</th></tr></thead><tbody>' +
      d.variables.map((v) => '<tr><td><span class="cfg-var">{{' + esc(v.name) + '}}</span>' +
        (v.label ? '<div class="cfg-meta">' + esc(varLabel(tplId, v)) + '</div>' : '') + '</td><td>' + esc(v.type) +
        (v.required ? ' <span class="cfg-meta">' + esc(t('pages.config.required')) + '</span>' : '') + '</td><td>' +
        (v.default ? '<code>' + esc(v.default) + '</code>' : '<span class="cfg-meta">-</span>') + '</td></tr>').join('') +
      '</tbody></table>'
    : '<div class="cfg-meta">' + esc(t('pages.config.thisTemplateHasNo')) + '</div>';
  const findings = d.findings.length
    ? '<ul class="cfg-findings">' + d.findings.map(findingRow).join('') + '</ul>'
    : '<div class="cfg-meta">' + esc(t('pages.config.nothingToFlag')) + '</div>';
  return '<p class="cfg-drawer-desc">' + esc(d.description) + '</p>' +
    '<h5 class="cfg-drawer-h">' + esc(t('pages.config.settings')) + '</h5>' + vars +
    '<h5 class="cfg-drawer-h">' + esc(t('pages.config.checks')) + '</h5>' + findings +
    '<h5 class="cfg-drawer-h">' + esc(t('pages.config.template')) + '</h5><pre class="cfg-code md-ros">' + highlight(d.body) + '</pre>';
}
