/**
 * A GENERATED PAGE FOLLOWS A LANGUAGE CHANGE WITHOUT WAITING FOR A PAYLOAD.
 *
 * Its headers, empty text and "Waiting" line are code-built from the last payload,
 * so `relabelAreaNav` (what main.ts runs on LANG_EVENT) must draw the page again.
 * A fetch stub serves a German catalog holding two of the strings; the page is
 * drawn in English, the language is switched, and the header and the empty state
 * read German with no new `area:update`.
 *
 * The nav's tooltips (`titleNav`) are pinned here too: a nav label longer than the
 * 190px rail ends in an ellipsis, so each entry is titled with its label (and the
 * RouterOS menu where the page is one), and the title follows a language change.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc, RES_MODAL_IDS } from './dom-shim.js';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.area-language-entry.ts');
fs.writeFileSync(ENTRY,
  "export { initAreaPages, relabelAreaNav, titleNav } from '../web/src/pages/area.js';\n" +
  "export { AREAS } from '../web/src/gen/areas.js';\n" +
  "export { setLanguage } from '../web/src/i18n.js';\n");
const OUT = path.join(ROOT, 'testdata', '.area-language.cjs');

const g = globalThis as Record<string, unknown>;
const store: Record<string, string> = {};
g.localStorage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => { store[k] = String(v); },
};
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en'] }, configurable: true });
const served: Record<string, unknown> = {
  '/locales/de.json': { pages: { area: { col: { macAddress: 'MAC-Adresse' } } }, common: { waiting: 'Warten' },
    nav: { bridges: 'Brücken', group: { network: 'Netzwerk' } } },
};
g.fetch = async (url: string) => {
  const body = served[url];
  return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
};

execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'),
    '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
const mod = require(OUT);

const ids = mod.AREAS.flatMap((a) => ['areaBody-', 'areaBadge-', 'areaTabs-', 'areaAdd-'].map((p) => p + a.key));
const doc = makeDoc(ids, { allowUnknown: [...RES_MODAL_IDS, '[data-i18n]', '[data-i18n-attr]',
    ...mod.AREAS.flatMap((a) => ['.nav-item[data-page="' + a.key + '"] .nav-label', '[data-area-title="' + a.key + '"]'])], query: { '[data-res-add]': [], '[data-res-rows]': [] } });
(doc as Record<string, unknown>).documentElement = { lang: '' };
const win = new EventTarget() as EventTarget & Record<string, unknown>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
g.document = doc;
g.window = win;
// THE NAV'S TOOLTIPS: a hand-built entry with one RouterOS menu, and a group
// header with none. Their labels are rewritten by applyI18n as in the browser.
function navNode(key: string, text: string, attrs: Record<string, string>) {
  const label = { textContent: text, getAttribute: (k: string) => (k === 'data-i18n' ? key : null) };
  const a = new Map(Object.entries(attrs));
  return { label, querySelector: (s: string) => (s === '.nav-label' ? label : null),
    getAttribute: (k: string) => a.get(k) ?? null, setAttribute: (k: string, v: string) => { a.set(k, v); } };
}
const bridges = navNode('nav.bridges', 'Bridges', { 'data-page': 'bridges', 'data-menu': '/interface/bridge' });
const network = navNode('nav.group.network', 'Network', {});
const queryNodes = (doc as unknown as { queryNodes: Record<string, unknown[]> }).queryNodes;
queryNodes['.nav-item[data-page], .nav-group-hdr'] = [bridges, network];
queryNodes['[data-i18n]'] = [bridges.label, network.label];
queryNodes['[data-i18n-attr]'] = [];
const handlers: Record<string, (d: unknown) => void> = {};
mod.initAreaPages({ on: (ev: string, fn: (d: unknown) => void) => { handlers[ev] = fn; }, emit: () => {} }, () => true);
win.addEventListener('mikrodash:langchange', () => mod.relabelAreaNav());

(async () => {
  // The i18n-english injection starts i18next; let it settle.
  await new Promise((r) => setTimeout(r, 20));
  const area = mod.AREAS.find((a) => a.key === 'arp');
  handlers['area:update']({ ts: 1, pollMs: 60000, area: 'arp', title: area.title, denied: false,
    tables: area.tables.map((t) => ({ resource: t.resource, title: t.title, unsupported: false, singleton: false,
      columns: t.columns, rows: [] })) });
  mod.titleNav();
  assert.strictEqual(bridges.getAttribute('title'), 'Bridges · /interface/bridge', 'a nav entry is not titled with its label and menu');
  assert.strictEqual(network.getAttribute('title'), 'Network', 'a group header is not titled with its label');
  const head = (): string => String(doc.nodes['areaThead-arp']?.innerHTML ?? '');
  assert.ok(head().includes('Mac Address'), 'English header missing before the switch: ' + head());

  await mod.setLanguage('de');
  assert.ok(head().includes('MAC-Adresse'), 'the header did not follow the language without a new payload: ' + head());
  assert.ok(!head().includes('Mac Address'));
  assert.strictEqual(bridges.getAttribute('title'), 'Brücken · /interface/bridge', 'the nav tooltip did not follow the language');
  assert.strictEqual(network.getAttribute('title'), 'Netzwerk', 'the group header tooltip did not follow the language');
  console.log('area-language: a generated page redraws its headers on a language change, with no new payload');
  fs.rmSync(OUT, { force: true });
})().catch((e) => { console.error(e); process.exit(1); });
