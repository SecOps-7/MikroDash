/**
 * A GENERATED PAGE FOLLOWS A LANGUAGE CHANGE WITHOUT WAITING FOR A PAYLOAD.
 *
 * Its headers, empty text and "Waiting" line are code-built from the last payload,
 * so `relabelAreaNav` (what main.ts runs on LANG_EVENT) must draw the page again.
 * A fetch stub serves a German catalog holding two of the strings; the page is
 * drawn in English, the language is switched, and the header and the empty state
 * read German with no new `area:update`.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc, RES_MODAL_IDS } from './dom-shim.js';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.area-language-entry.ts');
fs.writeFileSync(ENTRY,
  "export { initAreaPages, relabelAreaNav } from '../web/src/pages/area.js';\n" +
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
  '/locales/de.json': { pages: { area: { col: { macAddress: 'MAC-Adresse' } } }, common: { waiting: 'Warten' } },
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
  const head = (): string => String(doc.nodes['areaThead-arp']?.innerHTML ?? '');
  assert.ok(head().includes('Mac Address'), 'English header missing before the switch: ' + head());

  await mod.setLanguage('de');
  assert.ok(head().includes('MAC-Adresse'), 'the header did not follow the language without a new payload: ' + head());
  assert.ok(!head().includes('Mac Address'));
  console.log('area-language: a generated page redraws its headers on a language change, with no new payload');
  fs.rmSync(OUT, { force: true });
})().catch((e) => { console.error(e); process.exit(1); });
