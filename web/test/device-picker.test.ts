/**
 * THE DEVICE PICKER, which every dialog that chooses devices now uses.
 *
 *   - SEARCH matches the name, address, model, a site's name and the detail,
 *     every term; nothing picked, fixed or covered by a picked site is offered.
 *   - It DRAWS AT MOST 50 results but "Add all" reaches every match, and asks
 *     first ABOVE 10 (the operator's threshold). So does a site shortcut.
 *   - PILLS: sites first, then devices that need attention, then the rest; an
 *     ordered picker keeps pick order and marks the first as the canary. Past
 *     20 pills the rest fold into "+N more".
 *   - A RULE site keeps its devices off the pill list unless one needs
 *     attention, which shows locked.
 *   - Everything drawn is escaped.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { installDialogs } from './dialog-shim';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.dp-entry.ts');
fs.writeFileSync(ENTRY,
  "export * from '../web/src/device-picker.js';\nexport { initI18n } from '../web/src/i18n.js';\n");
const OUT = path.join(ROOT, 'testdata', '.dp.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
const P = require(OUT);
// English, as the app starts it: the words the picker draws come from the catalog.
P.initI18n(JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'locales', 'en.json'), 'utf8')), '/locales/', ['{lng}']);

const fleet = Array.from({ length: 120 }, (_, i) => ({
  id: 'r' + i, label: 'Edge-' + i, host: '198.51.100.' + i, model: i % 2 ? 'hAP ax3' : 'RB5009',
  siteIds: i < 15 ? ['home'] : ['branch'],
}));
const sites = [{ id: 'home', name: 'Home' }, { id: 'branch', name: 'Branch' }];
const cfg = (extra) => Object.assign({ items: () => fleet, sites: () => sites }, extra || {});

// ── search ──────────────────────────────────────────────────────────────────
{
  const names = { home: 'Home', branch: 'Branch' };
  assert.ok(P.matches(fleet[3], 'edge-3 rb5009', names) === false, 'every term must match');
  assert.ok(P.matches(fleet[3], 'edge-3 hap', names));
  assert.ok(P.matches(fleet[3], 'home', names), 'a site name does not match');
  assert.ok(P.matches(fleet[3], '198.51.100.3', names), 'the address does not match');
  const st = P.newState({ items: ['r0'] });
  st.q = 'edge';
  const r = P.results(cfg({ fixed: () => ['r1'] }), st);
  assert.strictEqual(r.total, 118, 'picked or fixed devices were offered');
  assert.strictEqual(r.items.length, P.RESULT_CAP, 'more than the cap was drawn');
  say('ok  search: every term, name/address/model/site; picked and fixed are not offered; capped at 50');
}

// ── rule sites ──────────────────────────────────────────────────────────────
{
  const st = P.newState({ sites: ['home'] });
  const c = cfg({ siteMode: 'rule', info: (id) => (id === 'r4' ? { kind: 'bad', text: 'failed' } : undefined) });
  assert.strictEqual(P.coveredBySites(c, st).size, 15);
  st.q = 'edge';
  assert.strictEqual(P.results(c, st).total, 105, 'a device covered by a picked site was offered');
  const list = P.pills(c, st);
  assert.deepStrictEqual(list.map((p) => p.kind + ':' + p.id), ['site:home', 'item:r4'],
    'a rule site listed its devices, or hid the one that needs attention');
  const html = P.pickedHtml(c, st);
  assert.match(html, />Home<span class="chip-n">15</, 'the site pill does not count its devices');
  assert.ok(!/data-dp-rm="r4"/.test(html), 'a site-covered device can be removed on its own');
  say('ok  rule sites: one pill with a count; only a device needing attention shows, locked');
}

// ── order, collapse, escaping ───────────────────────────────────────────────
{
  const c = cfg({ info: (id) => (id === 'r9' ? { kind: 'warn' } : undefined) });
  const st = P.newState({ items: ['r1', 'r2', 'r9'] });
  assert.deepStrictEqual(P.pills(c, st).map((p) => p.id), ['r9', 'r1', 'r2'], 'a problem device is not first');
  const ord = P.pickedHtml(cfg({ ordered: true }), P.newState({ items: ['r5', 'r1'] }));
  assert.match(ord, /dp-canary">Canary<\/span>Edge-5/, 'the first picked is not the canary');
  const many = P.pickedHtml(cfg(), P.newState({ items: fleet.slice(0, 30).map((d) => d.id) }));
  assert.match(many, /\+10 more/, 'past 20 pills the rest are not folded');
  const evil = '<img src=x>';
  const bad = P.pickerHtml(cfg({ items: () => [{ id: evil, label: evil, host: evil }] }),
    Object.assign(P.newState({ items: [evil] }), { open: true, q: '' }));
  assert.ok(!/<img/.test(bad), 'a device name reached the picker unescaped');
  say('ok  pills: problems first, canary first when ordered, folded past 20, escaped');
}

// ── the controller: Add all asks above 10 ───────────────────────────────────
// ASYNC, because the question is the app's own dialog and its answer arrives
// after the click rather than inside it.
(async () => {
  const handlers = {};
  const host = {
    innerHTML: '',
    addEventListener: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); },
    querySelector: () => null,
    contains: () => false,
  };
  const asked = [];
  let answer = false;
  // Add all asks through the app's own dialog (web/src/confirm.ts), answered
  // here as the stubbed window.confirm used to be. The answer arrives on a
  // microtask, as a click would, so each check below waits for it first.
  global.document = {};
  installDialogs(global.document, (d) => { asked.push(d.text); return answer; });
  const answered = () => new Promise((r) => setImmediate(r));
  const pk = P.mountPicker(host, cfg());
  const click = (data) => (handlers.click || []).forEach((fn) => fn({
    preventDefault() {},
    target: { closest: () => ({ dataset: data }) },
  }));
  const type = (q) => (handlers.input || []).forEach((fn) => fn({ target: { value: q, dataset: { dpQ: '1' } } }));

  type('edge-1');                     // Edge-1, Edge-10..19, Edge-100..119: 31 matches
  click({ dpAll: '1' });
  await answered();
  assert.strictEqual(asked.length, 1, 'adding 31 at once did not ask');
  assert.strictEqual(pk.get().items.length, 0, 'a declined Add all added anyway');
  answer = true;
  click({ dpAll: '1' });
  await answered();
  assert.strictEqual(pk.get().items.length, 31);

  pk.set({ items: [] });
  asked.length = 0;
  type('edge-11');                    // Edge-11 and Edge-110..119: 11 matches
  click({ dpAll: '1' });
  await answered();
  assert.strictEqual(asked.length, 1, '11 matches did not ask (the threshold is "above 10")');
  // THE BOUNDARY: exactly ten is not "above 10".
  const ten = P.mountPicker(Object.assign({}, host, { addEventListener: (ev, fn) => {
    (handlers['ten-' + ev] = handlers['ten-' + ev] || []).push(fn); } }), cfg({ items: () => fleet.slice(0, 10) }));
  asked.length = 0;
  (handlers['ten-click'] || []).forEach((fn) => fn({ preventDefault() {}, target: { closest: () => ({ dataset: { dpAll: '1' } }) } }));
  await answered();
  assert.strictEqual(asked.length, 0, 'adding exactly ten asked');
  assert.strictEqual(ten.get().items.length, 10);
  say('ok  Add all asks above 10, honours a no, and does not ask for 10 or fewer');
  // A placeholder given as a function follows a language switch: the input's own attribute is rewritten.
  {
    let word = 'Search';
    const attrs = {};
    const w = new EventTarget();
    try {
      globalThis.window = w;
      const lhost = { innerHTML: '', addEventListener() {}, querySelector: (sel) => (sel === '[data-dp-q]'
        ? { setAttribute: (k, v) => { attrs[k] = v; } } : null) };
      P.mountPicker(lhost, cfg({ placeholder: () => word }));
      assert.match(lhost.innerHTML, /placeholder="Search"/, 'the function was not read at the first draw');
      word = 'Suchen';
      w.dispatchEvent(new Event('mikrodash:langchange'));
      assert.strictEqual(attrs.placeholder, 'Suchen', 'the placeholder did not follow the language switch');
    } finally {
      delete globalThis.window;
    }
    say('ok  a placeholder function follows a language switch');
  }
  fs.rmSync(OUT, { force: true });
  say('device-picker: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
