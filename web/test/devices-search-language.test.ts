/**
 * THE DEVICES SEARCH UNDERSTANDS THE STATE WORDS THE PAGE SHOWS.
 *
 * `online`, `offline` and `alerting` filter on state. The page shows those
 * states in the viewer's language now, so a German viewer typing the word on the
 * Offline tile found nothing. The real routers.ts is driven with the real German
 * and Russian catalogs: the translated word filters, the English keyword still
 * does, and a translated phrase is taken whole (Russian offline, "не в сети",
 * contains online, "в сети").
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.devices-search-language-entry.ts');
fs.writeFileSync(ENTRY,
  "export { rtrMatches } from '../web/src/pages/routers.js';\n" +
  "export { setLanguage, t } from '../web/src/i18n.js';\n");
const OUT = path.join(ROOT, 'testdata', '.devices-search-language.cjs');

const g = globalThis as Record<string, unknown>;
const store: Record<string, string> = {};
g.localStorage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => { store[k] = String(v); },
};
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en'] }, configurable: true });
const catalog = (lang: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'locales', lang + '.json'), 'utf8'));
const served: Record<string, unknown> = { '/locales/de.json': catalog('de'), '/locales/ru.json': catalog('ru') };
g.fetch = async (url: string) => {
  const body = served[url];
  return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
};

execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'),
    '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
const win = new EventTarget() as EventTarget & Record<string, unknown>;
g.window = win;
g.document = { documentElement: { lang: '' }, querySelectorAll: () => [], getElementById: () => null };
const mod = require(OUT);

function row(over: Record<string, unknown>): Record<string, unknown> {
  return Object.assign({ id: 'r', label: 'R', host: '198.51.100.1', boardName: 'hAP', version: '7.24',
    online: false, known: true, openAlerts: 0 }, over);
}
const UP = row({ id: 'u', label: 'Up', online: true });
const DOWN = row({ id: 'd', label: 'Down' });
const ALERTING = row({ id: 'a', label: 'Loud', online: true, openAlerts: 2 });
const ALL = [UP, DOWN, ALERTING];
const ids = (q: string): string => ALL.filter((r) => mod.rtrMatches(r, q)).map((r) => r.id).join(',');

(async () => {
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ids('offline'), 'd', 'English offline in English');

  await mod.setLanguage('de');
  const off = String(mod.t('common.offline')).toLowerCase();
  const alarm = String(mod.t('pages.devices.summary.alerting')).toLowerCase();
  assert.equal(alarm, 'alarmiert', 'the German catalog did not load: ' + alarm);
  assert.equal(ids(off), 'd', 'German "' + off + '" did not filter to the offline router');
  assert.equal(ids('offline'), 'd', 'English offline stopped working in German');
  assert.equal(ids(alarm), 'a', 'German "' + alarm + '" did not filter to the alerting router');
  assert.equal(ids('alerting'), 'a', 'English alerting stopped working in German');
  assert.equal(ids(alarm + ' loud'), 'a', 'a state word and a text term must both match');
  assert.equal(ids(alarm + ' down'), '', 'a state word and a text term must both match');

  await mod.setLanguage('ru');
  const ruOff = String(mod.t('common.offline')).toLowerCase();
  const ruOn = String(mod.t('common.online')).toLowerCase();
  assert.equal(ruOff, 'не в сети', 'the Russian catalog did not load: ' + ruOff);
  assert.equal(ids(ruOff), 'd', 'the Russian phrase for offline was not taken whole');
  assert.equal(ids(ruOn), 'u,a', 'the Russian phrase for online did not filter');
  assert.equal(ids('online'), 'u,a', 'English online stopped working in Russian');

  console.log('devices-search-language: the state keywords work in English and in the page\'s language, phrases whole');
  fs.rmSync(OUT, { force: true });
})().catch((e) => { console.error(e); process.exit(1); });
