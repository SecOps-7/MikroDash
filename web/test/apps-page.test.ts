/**
 * THE APPS USAGE PAGE, DRIVEN THROUGH ITS REAL MODULE.
 *
 * Boots web/src/pages/apps.ts against the DOM shim and feeds it `apps:update`
 * payloads shaped like internal/collect/apps.go's, so the field names, the
 * renderers and the logo rules are exercised together.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');

const ENTRY = path.join(ROOT, 'testdata', '.apps-entry.ts');
fs.writeFileSync(ENTRY, "export { initAppsPage, APP_CAT_TONE, monogram, historyView, historyBars, hourSpan, tilesThatFit } from '../web/src/pages/apps.js';\n" +
  "export { applyPageVisibility } from '../web/src/caps.js';\n");
const OUT = path.join(ROOT, 'testdata', '.apps.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

const IDS = ['appsBadge', 'appsTabs', 'appsSearch', 'appsTotal', 'appsTotalRx', 'appsTotalTx', 'appsCount',
  'appsCountFoot', 'appsTop', 'appsTopFoot', 'appsUnnamed', 'appsUnnamedFoot', 'appsRingWrap', 'appsRing',
  'appsRingValue', 'appsRingLabel', 'appsOrbit', 'appsTiles', 'appsNote', 'appsThead', 'appsTable',
  'appsModal', 'appsModalTitle', 'appsModalBody', 'appsHistChart',
  // #167: the view switch, the Unnamed card and dialog, Manage apps.
  'appsView', 'appsUsageBody', 'appsUnnamedCard', 'appsManage', 'appsManageBtn', 'appsManageSearch',
  'appsRuleFields', 'appsRuleSave', 'appsCategorySave', 'appsUnnamedTable', 'appsUnnamedSearch', 'appsUnnamedAssign',
  // #176: the dialog's grouping, its title, note and header, and the dialog.
  'appsUnnamedGroup', 'appsUnnamedTitle', 'appsUnnamedNote', 'appsUnnamedThead', 'appsUnnamedModal', 'appsUnnamedTarget', 'appsUnnamedTargetField',
  'appsManageThead', 'appsManageTable', 'appsCategoryTable'];

const MB = 1048576;
const HOUR = 3600000;
function app(over) {
  return Object.assign({ id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask',
    dark: false, rxBytes: 40 * MB, txBytes: 2 * MB, totalBytes: 42 * MB, share: 84, devices: 2, via: 'name',
    spark: Array.from({ length: 60 }, (_, i) => i * MB / 10), top: 'living-room-tv' }, over);
}
/** The last hour, as internal/collect/apps.go sends it: bytes, a whole hour covered. */
function payload(over) {
  return Object.assign({ ts: 1, from: 10 * HOUR, to: 11 * HOUR, rxBytes: 46 * MB, txBytes: 4 * MB, unnamedBytes: 4 * MB,
    apps: [app({}),
      app({ id: 'teams', name: 'Microsoft Teams', category: 'conferencing', color: '#6264A7', logo: 'image',
        rxBytes: 2 * MB, txBytes: 2 * MB, totalBytes: 4 * MB, share: 8, devices: 1, top: '' }),
      app({ id: 'facetime', name: 'FaceTime', category: 'conferencing', color: '#00C853', logo: '',
        rxBytes: 512, txBytes: 0, totalBytes: 512, share: 0, devices: 1, top: '' }),
      app({ id: 'steam', name: 'Steam', category: 'gaming', color: '#000000', logo: 'mask', dark: true,
        rxBytes: MB, txBytes: 0, totalBytes: MB, share: 2, devices: 1, top: '' })],
    devices: { netflix: [{ ip: '192.168.88.10', name: '<img src=x onerror=alert(1)>', mac: '02:00:00:00:00:10', rxBytes: 30 * MB, txBytes: MB }] },
    dnsNames: 120, dnsAt: 5 }, over);
}

function boot() {
  const doc = makeDoc(IDS, { allowUnknown: [] });
  const handlers = {};
  const socket = { on: (ev, fn) => { handlers[ev] = fn; }, emit: () => {} };
  const prev = { d: global.document, w: global.window };
  global.document = doc;
  global.window = { addEventListener: () => {}, setTimeout, clearTimeout };
  const mod = require(OUT);
  mod.initAppsPage(socket, () => true);
  return { doc, mod, send: (p) => handlers['apps:update'](p), on: (ev, d) => handlers[ev](d),
    restore: () => { global.document = prev.d; global.window = prev.w; } };
}

// ── 1. every logo kind renders, in its colour ───────────────────────────────
{
  const { doc, send, restore } = boot();
  send(payload({}));
  const tiles = String(doc.nodes['appsTiles'].innerHTML);
  restore();
  assert.ok(/app-logo app-logo-lg is-mask"[^>]*--app:#E50914;-webkit-mask-image:url\(\/vendor\/app-icons\/netflix\.svg\)/.test(tiles),
    'Netflix did not render as a brand-coloured mask of its logo:\n' + tiles);
  assert.ok(tiles.includes('src="/vendor/app-icons/teams.svg"') && tiles.includes('is-image'),
    'Teams, a full-colour logo, was not rendered as an image:\n' + tiles);
  assert.ok(/is-mono"[^>]*>FA</.test(tiles), 'FaceTime, with no logo, did not get its monogram:\n' + tiles);
  assert.ok(/app-logo app-logo-lg is-dark is-mask/.test(tiles), 'Steam\'s black logo was not marked dark:\n' + tiles);
  assert.ok(tiles.includes('class="au-rx"') && tiles.includes('class="au-tx"'), 'Rx and Tx lost their colours:\n' + tiles);
  say('ok  logos: mask, image, monogram and dark all render');
}

// ── 2. the last hour: bytes on the cards and ring, the tab first, no owner list ─
{
  const { doc, send, restore } = boot();
  send(payload({}));
  assert.strictEqual(doc.nodes['appsTotal'].textContent, '50.0 MB', 'the total is not the hour\'s bytes');
  assert.strictEqual(doc.nodes['appsCount'].textContent, '4');
  assert.strictEqual(doc.nodes['appsCountFoot'].textContent, 'in the last hour');
  assert.strictEqual(doc.nodes['appsUnnamed'].textContent, '8%');
  assert.strictEqual(doc.nodes['appsUnnamedFoot'].textContent, '4.0 MB not named');
  assert.strictEqual(doc.nodes['appsRingValue'].textContent, '50.0 MB');
  assert.strictEqual(doc.nodes['appsNote'].hidden, true, 'a whole hour and a filled DNS cache must not show the note');
  assert.ok(String(doc.nodes['appsOrbit'].innerHTML).includes('data-app="netflix"'), 'the busiest app is not on the ring');
  const tiles = String(doc.nodes['appsTiles'].innerHTML);
  assert.ok(tiles.includes('42.0 MB') && tiles.includes('2 devices, mostly living-room-tv'), 'the Netflix tile is not its hour:\n' + tiles);
  assert.ok(!/Mbps/.test(tiles + doc.nodes['appsTotal'].textContent), 'a rate is still drawn:\n' + tiles);
  send(payload({ dnsNames: 0 }));
  assert.strictEqual(doc.nodes['appsNote'].hidden, false, 'an empty DNS cache must be explained');
  restore();
  const html = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'page-apps.html'), 'utf8');
  const tabs = [...html.matchAll(/data-appstab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(tabs, ['hour', 'day', 'week', 'month'], 'Last hour is not the first tab: ' + tabs);
  // Manage apps (#167) is a header button opening a dialog, hidden until the
  // catalogue says this viewer may edit.
  assert.ok(/class="sbtn[^"]*" id="appsManageBtn" hidden/.test(html), 'Manage apps is not a hidden header button');
  assert.ok(/id="appsManageModal"/.test(html), 'Manage apps has no dialog');
  assert.ok(/class="stab active"[^>]*data-appstab="hour"[^>]*>Last hour</.test(html), 'Last hour is not the default tab');
  assert.ok(!/appsUnnamedWrap|appsUnnamedList|appsRecord/.test(html), 'the owner list or the record button is back in the markup');
  say('ok  the last hour: bytes on the cards, ring and tiles; Last hour first; no owner list');
}

// ── 2b. less than an hour measured: shown as it comes in, labelled ─────────
//
// The page does not wait for a full hour (the operator, 2026-11-12): whatever
// has been measured is drawn, and the labels say how long that is.
{
  const { doc, mod, send, restore } = boot();
  send(payload({ from: 10 * HOUR, to: 10 * HOUR + 12 * 60000 }));
  assert.strictEqual(doc.nodes['appsTotal'].textContent, '50.0 MB', 'a 12-minute window was not drawn');
  assert.strictEqual(doc.nodes['appsCountFoot'].textContent, 'in the last 12 minutes', doc.nodes['appsCountFoot'].textContent);
  assert.ok(!/filling/.test(doc.nodes['appsNote'].textContent), 'the page still says it is waiting: ' + doc.nodes['appsNote'].textContent);
  restore();
  assert.strictEqual(mod.hourSpan(payload({ from: 0, to: 30000 })), 'in the last minute');
  assert.strictEqual(mod.hourSpan(payload({})), 'in the last hour');
  say('ok  less than an hour is drawn, and labelled with the minutes measured');
}

// ── 3. the table sorts ─────────────────────────────────────────────────────
{
  const { doc, send, restore } = boot();
  send(payload({}));
  const names = () => [...String(doc.nodes['appsTable'].innerHTML).matchAll(/<span>([^<]+)<\/span><\/span><\/td>/g)].map((m) => m[1]);
  assert.deepStrictEqual(names(), ['Netflix', 'Microsoft Teams', 'Steam', 'FaceTime'], 'busiest first by default');
  const ths = doc.nodes['appsThead'].querySelectorAll('th');
  ths[0].click();
  assert.deepStrictEqual(names(), ['FaceTime', 'Microsoft Teams', 'Netflix', 'Steam'], 'sorting by name');
  assert.ok(/au-rx">2\.0 MB/.test(String(doc.nodes['appsTable'].innerHTML)), 'the table is not in bytes');
  restore();
  say('ok  the table sorts, in bytes');
}

// ── 4. every catalogue category has a tone ─────────────────────────────────
{
  const { mod, restore } = boot();
  restore();
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', 'apps', 'catalogue.json'), 'utf8'));
  for (const c of cat.categories) assert.ok(mod.APP_CAT_TONE[c], 'category "' + c + '" has no pill tone');
  for (const c of Object.keys(mod.APP_CAT_TONE)) assert.ok(cat.categories.includes(c), 'tone for unknown category "' + c + '"');
  assert.strictEqual(mod.monogram('Microsoft Teams'), 'MT');
  assert.strictEqual(mod.monogram('FaceTime'), 'FA');
  say('ok  categories and tones agree; monograms');
}

// ── 5. the stored tabs: Reporting decides, totals in bytes, unnamed too ────
//
// A stored tab draws the same cards, ring, tiles and table from
// /api/apps/history, with a stacked bar per bucket in the apps' own colours.
// There is no switch on the page or in Settings: the history is fetched for
// whichever router is active, and a router with Reporting off says so.
const HIST = {
  from: 0, to: 2, recording: true, unnamedRxBytes: 1073741824, unnamedTxBytes: 0,
  apps: [
    { id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask', dark: false, rxBytes: 3 * 1073741824, txBytes: 0 },
    { id: 'teams', name: 'Microsoft Teams', category: 'conferencing', color: '#6264A7', logo: 'image', dark: false, rxBytes: 512 * 1048576, txBytes: 512 * 1048576 },
  ],
  buckets: [
    { ts: 1_800_000_000_000, apps: { netflix: 1073741824 }, unnamed: 0 },
    { ts: 1_800_086_400_000, apps: { netflix: 2 * 1073741824, teams: 1073741824 }, unnamed: 1073741824 },
  ],
};
(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const calls = [];
  let answer = HIST;
  const catalogueCalls = [];
  global.fetch = (url, init) => {
    const method = (init && init.method) || 'GET';
    // The catalogue (#167: category names, the Manage apps tab) is read beside
    // the history; it is answered here and kept out of the history's calls.
    if (String(url).startsWith('/api/apps/catalogue')) {
      catalogueCalls.push(url);
      return Promise.resolve({ ok: true, statusText: 'OK', json: () => Promise.resolve({ apps: [], categories: [], canEdit: false }) });
    }
    calls.push(method + ' ' + url);
    return Promise.resolve({ ok: true, statusText: 'OK', json: () => Promise.resolve(answer) });
  };
  const { doc, mod, send, on, restore } = boot();
  const clickTab = (t) => doc.nodes['appsTabs'].fire('click', { target: { closest: () => ({ dataset: { appstab: t } }) } });
  on('router:active', { activeId: 'r1' });
  send(payload({}));

  // The week is fetched for the active router, with no switch first.
  clickTab('week');
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(calls, ['GET /api/apps/history?routerId=r1&period=week'], 'the week was not fetched, or something else was: ' + calls);
  assert.deepStrictEqual(catalogueCalls, ['/api/apps/catalogue?routerId=r1'], 'the catalogue is read once for the router: ' + catalogueCalls);
  assert.strictEqual(doc.nodes['appsNote'].hidden, true, 'a recorded router shows a note: ' + doc.nodes['appsNote'].textContent);
  assert.strictEqual(doc.nodes['appsTotal'].textContent, '5.0 GB', 'the total is not the stored bytes, unnamed included');
  assert.strictEqual(doc.nodes['appsCountFoot'].textContent, 'in the last 7 days');
  assert.strictEqual(doc.nodes['appsUnnamed'].textContent, '20%', 'the stored unnamed traffic is not on its card');
  assert.strictEqual(doc.nodes['appsUnnamedFoot'].textContent, '1.0 GB not named');
  const tiles = String(doc.nodes['appsTiles'].innerHTML);
  assert.ok(tiles.includes('3.0 GB') && tiles.includes('60% of recorded'), 'the Netflix tile is not its stored total:\n' + tiles);
  const table = String(doc.nodes['appsTable'].innerHTML);
  assert.ok(/au-rx">512\.0 MB/.test(table) && /<td class="text-end mono">-<\/td>/.test(table),
    'the table is not in bytes, or claims devices it does not store:\n' + table);
  const chart = String(doc.nodes['appsHistChart'].innerHTML);
  assert.strictEqual(doc.nodes['appsHistChart'].hidden, false, 'the bars are hidden on a stored tab');
  assert.strictEqual((chart.match(/<rect /g) || []).length, 4, 'one segment per app per day with bytes, and the unnamed:\n' + chart);
  assert.ok(/unnamed: 1\.0 GB/.test(chart), 'the unnamed segment is missing:\n' + chart);
  assert.ok(chart.includes('fill:#E50914') && chart.includes('fill:#6264A7'), 'a bar is not in its app\'s colour');
  const hexes = [...new Set(chart.match(/#[0-9A-Fa-f]{3,8}\b/g) || [])];
  assert.deepStrictEqual(hexes.sort(), ['#6264A7', '#E50914'], 'the chart has a colour that is neither an app\'s nor a token: ' + hexes);

  // A router with Reporting off: the tab says why it is empty.
  answer = { ...HIST, apps: [], buckets: [], unnamedRxBytes: 0, recording: false };
  clickTab('month');
  await tick(); await tick(); await tick();
  assert.ok(/Reporting/.test(doc.nodes['appsNote'].textContent) && !doc.nodes['appsNote'].hidden,
    'a router with Reporting off does not say why nothing is stored: ' + doc.nodes['appsNote'].textContent);

  // Back to Last hour: the bars go and the payload is drawn again.
  clickTab('hour');
  await tick();
  assert.strictEqual(doc.nodes['appsHistChart'].hidden, true, 'the bars stayed up on Last hour');
  assert.strictEqual(doc.nodes['appsTotal'].textContent, '50.0 MB', 'Last hour did not go back to the payload');

  // #167, by category: the table's rows are the categories, with their apps'
  // bytes summed.
  const pickView = (v) => doc.nodes['appsView'].fire('click', { target: { closest: () => ({ dataset: { appsview: v } }) } });
  pickView('categories');
  const cats = String(doc.nodes['appsTable'].innerHTML);
  assert.ok(cats.includes('data-cat="streaming"') && cats.includes('data-cat="conferencing"') && !cats.includes('data-app="netflix"'),
    'the Categories view does not list categories:\n' + cats);
  assert.ok(/data-cat="conferencing"[\s\S]*?4\.0 MB/.test(cats), 'a category is not its apps summed:\n' + cats);
  assert.ok(/data-cat="conferencing"[^>]*style="--app:var\(--accent-rx\)"/.test(cats), 'a category row gives its share bar no colour:\n' + cats);
  pickView('apps');
  assert.ok(String(doc.nodes['appsTable'].innerHTML).includes('data-app="netflix"'), 'Applications did not come back');

  // #173: the client picker went to its own page. Apps Usage is every
  // client's: no picker, no Clients view, and no read of one client.
  pickView('clients');
  send(payload({}));
  await tick();
  assert.ok(String(doc.nodes['appsTable'].innerHTML).includes('data-app="netflix"'), 'asking for a Clients view left Applications');
  assert.ok(!calls.some((c) => c.includes('/api/apps/live') || c.includes('/api/apps/clients') || c.includes('client=')),
    'Apps Usage read one client\'s figures: ' + calls);
  say('ok  by category, and no client of its own');
  restore();

  // The view itself: shares are of the recorded bytes, sparklines follow the buckets.
  const v = mod.historyView(HIST, 'week');
  assert.strictEqual(v.apps[0].share, 60);
  assert.deepStrictEqual(v.apps[1].spark, [0, 1073741824]);
  say('ok  the stored tabs: no switch, unnamed stored, Reporting off explained, bars in brand colours');

  fs.rmSync(OUT, { force: true });
  say('apps-page: all checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });

// TWO FULL ROWS OF TILES at any width: the tiles shown are the grid's resolved
// columns times two, so a narrow screen never wraps into a third row and a wide
// one never leaves the second half empty. Without a layout, the old twelve.
// Synchronous, so the stub is gone before the page test above awaits again.
{
  const g = globalThis as { getComputedStyle?: unknown };
  const was = g.getComputedStyle;
  const fit = (cols: string): number => {
    g.getComputedStyle = () => ({ gridTemplateColumns: cols });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(OUT).tilesThatFit({});
  };
  try {
    assert.strictEqual(fit('190px 190px 190px'), 6, 'three columns do not make two rows of three');
    assert.strictEqual(fit('201.5px 201.5px 201.5px 201.5px 201.5px 201.5px 201.5px'), 14, 'seven columns do not make fourteen');
    assert.strictEqual(fit('none'), 12, 'a grid with no layout does not fall back to twelve');
  } finally {
    g.getComputedStyle = was;
  }
}
