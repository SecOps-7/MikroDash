/**
 * THE DASHBOARD'S LAYOUT IS PER DEVICE (#181).
 *
 * The server resolves what a device shows a person; the browser keeps a cache
 * per device, saves to the device on screen, moves the collector rooms by
 * difference when the device changes, and never files a slow answer for one
 * device under another. Driven through the real store module with fetch,
 * localStorage and document stubbed, because each of those is a wire the page
 * depends on.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');

const ENTRY = path.join(ROOT, 'testdata', '.dash-per-device-entry.ts');
fs.writeFileSync(ENTRY,
  "export * from '../web/src/pages/dashboard-grid-store.js';\n" +
  "export { originText } from '../web/src/pages/dashboard-layout-menu.js';\n" +
  "export { DEFAULT_LAYOUT, LS_KEY } from '../web/src/gen/grid-tables.js';\n");
const OUT = path.join(ROOT, 'testdata', '.dash-per-device.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

let checks = 0;
function ok(cond: unknown, msg: string) { assert.ok(cond, msg); checks++; }

// ── stubs ──────────────────────────────────────────────────────────────────
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
};
const roomEvents: string[] = [];
(globalThis as any).CustomEvent = class { type: string; detail: unknown; constructor(t: string, i: any) { this.type = t; this.detail = i?.detail; } };
(globalThis as any).document = {
  dispatchEvent: (e: any) => { roomEvents.push(e.type.replace('dashcard:room:', '') + ':' + e.detail); return true; },
  getElementById: () => null,
};
type Call = { url: string; method: string; body: any };
const calls: Call[] = [];
let answer: () => Promise<any> = async () => ({ ok: true, json: async () => ({}) });
(globalThis as any).fetch = (url: string, init?: any) => {
  calls.push({ url, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
  return answer();
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require(OUT);
fs.rmSync(OUT, { force: true });

const ids: string[] = m.DEFAULT_LAYOUT.map((c: any) => c.id);
const card = (id: string, visible = true) => ({ ...m.DEFAULT_LAYOUT.find((c: any) => c.id === id), visible });

async function main() {
  // 1. One cache per device; none for no device, which is the old key.
  ok(m.layoutKey('') === m.LS_KEY, 'no device is the old single key');
  ok(m.layoutKey('r1') === m.LS_KEY + ':r1', 'a device has its own key');
  say('ok  the cache key is per device');

  // 2. A device opened for the first time paints the old single cache, then
  // its own once it has one.
  const legacy = [card(ids[0], false)];
  store.set(m.LS_KEY, JSON.stringify({ cards: legacy }));
  m.setLayoutRouter('r1');
  ok(m.loadLayout().find((c: any) => c.id === ids[0]).visible === false, 'r1 with no cache reads the old key');
  store.set(m.LS_KEY + ':r1', JSON.stringify({ cards: [card(ids[0], true)] }));
  ok(m.loadLayout().find((c: any) => c.id === ids[0]).visible === true, 'r1 reads its own cache once it has one');
  say('ok  a device reads its own cache, falling back to the old one');

  // 3. A save is this person's arrangement for the device on screen.
  calls.length = 0;
  m.saveLayout([card(ids[1], false)]);
  ok(calls[0].url === '/api/dashboard-layout' && calls[0].method === 'POST', 'a save posts the device route');
  ok(calls[0].body.routerId === 'r1' && Array.isArray(calls[0].body.cards), 'the save names the device');
  ok(JSON.parse(store.get(m.LS_KEY + ':r1')!).cards[0].id === ids[1], 'and caches it under the device');
  m.setLayoutRouter('');
  calls.length = 0;
  m.saveLayout([card(ids[1])]);
  ok(calls[0].url === '/api/dashboard-layout/default' && calls[0].method === 'PUT', 'with no device a save is the default');
  say('ok  a save goes to the device on screen, or the default with none');

  // 4. Rooms move by difference: a room both layouts want is never left.
  roomEvents.length = 0;
  const rooms = { a: 'roomA', b: 'roomB', c: 'roomA', d: 'roomD' };
  const L = (...xs: [string, boolean][]) => xs.map(([id, v]) => ({ id, x: 1, y: 1, w: 1, h: 1, visible: v }));
  m.moveDashRooms(L(['a', true], ['b', true], ['d', false]), L(['c', true], ['d', true]), rooms);
  ok(roomEvents.join(',') === 'blur:roomB,focus:roomD', 'only roomB left, only roomD joined: ' + roomEvents.join(','));
  say('ok  a device switch moves rooms by difference');

  // 5. The server's answer: the device's id in the URL, `builtin` is the
  // default cards, and a slow answer for a device already left is dropped.
  m.setLayoutRouter('r2');
  calls.length = 0;
  answer = async () => ({ ok: true, json: async () => ({ cards: null, source: 'builtin', layout: null }) });
  const got = await m.mergeLayoutFromServer();
  ok(calls[0].url === '/api/dashboard-layout?routerId=r2', 'the fetch names the device');
  ok(got && got.origin.source === 'builtin' && got.cards.length === m.DEFAULT_LAYOUT.length, 'builtin is the default cards');

  let release: (v: any) => void = () => {};
  answer = () => new Promise((res) => { release = res; });
  store.delete(m.LS_KEY + ':r2');
  const slow = m.mergeLayoutFromServer();
  m.setLayoutRouter('r3');
  release({ ok: true, json: async () => ({ cards: [card(ids[2])], source: 'own', layout: null }) });
  ok(await slow === null, 'an answer for a device already left is dropped');
  ok(!store.has(m.LS_KEY + ':r2') && !store.has(m.LS_KEY + ':r3'), 'and is cached under no device');
  say('ok  the server answer is per device, and a stale one is dropped');

  // 6. The dialog says what is showing, for every source.
  const texts = ['own', 'assigned', 'default', 'shared', 'builtin']
    .map((s) => m.originText({ source: s, layout: { id: 1, name: 'Switch' } }));
  ok(new Set(texts).size === 5, 'each source reads differently');
  ok(texts[1].includes('Switch'), 'the assigned layout is named');
  say('ok  the Layout dialog names the source');

  // 7. The Layout button is part of the edit: it sits in the edit controls,
  // which are shown only while editing, and nothing shows it on its own.
  const shell = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'shell.html'), 'utf8');
  const strip = shell.slice(shell.indexOf('<div id="dashEditControls">'));
  // The strip's own closing tag: six spaces in, as it is opened.
  const stripEnd = strip.indexOf('\n      </div>');
  ok(strip.indexOf('id="dashLayoutBtn"') > 0 && strip.indexOf('id="dashLayoutBtn"') < stripEnd,
    'the Layout button is inside the edit controls');
  const grid = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'dashboard-grid.ts'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'dashboard-grid-edit.ts'), 'utf8');
  ok(!/layoutBtn\.style\.display/.test(grid), 'no code shows or hides the Layout button by itself');
  say('ok  the Layout button shows only while editing');

  say('dashboard-layout-per-device: all ' + checks + ' checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
