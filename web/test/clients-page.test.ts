/**
 * THE CLIENTS PAGE (#173): EVERY DEVICE, ONE DEVICE'S BREAKDOWN, ACTIVE TIME.
 *
 * Boots web/src/pages/clients.ts against the DOM shim, answers its requests by
 * URL, and drives it: the list (busiest first, the estimated active time and
 * its tooltip, the address in its own violet class, the count pill counting
 * clients), a click that opens that client's breakdown on this page, the
 * Applications / Categories switch, the client surviving a change of period,
 * the way back to the list, and every per-client read naming the client.
 * Fails on the code before the split, which had no Clients page at all: the
 * view was a mode of Apps Usage.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.clients-page-entry.ts');
fs.writeFileSync(ENTRY, "export { initClientsPage, fmtActive, clientLabel, activeTip } from '../web/src/pages/clients.js';\n");
const OUT = path.join(ROOT, 'testdata', '.clients-page.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require(OUT);

const IDS = ['clientsBadge', 'clientsTabs', 'clientsView', 'clientsSearch', 'clientsBody', 'clientsNote',
  'clientsList', 'clientsThead', 'clientsTable', 'clientsDetail', 'clientsBar', 'clientsTotal', 'clientsTotalRx',
  'clientsTotalTx', 'clientsApps', 'clientsAppsFoot', 'clientsTop', 'clientsTopFoot', 'clientsActive',
  'clientsActiveFoot', 'clientsAppsThead', 'clientsAppsTable',
  // #176: the open client's Unnamed detail.
  'clientsUnnamedTable', 'clientsUnnamedSearch', 'clientsUnnamedGroup', 'clientsUnnamedTitle', 'clientsUnnamedNote',
  'clientsUnnamedThead', 'clientsUnnamedModal', 'clientsListTotal', 'clientsListRx', 'clientsListTx',
  'clientsListCount', 'clientsListCountFoot', 'clientsListTop', 'clientsListTopFoot', 'clientsListActive',
  'clientsListActiveFoot', 'clientsRing', 'clientsRingValue', 'clientsRingLabel', 'clientsTiles'];

const MB = 1048576;
const TV = 'mac:02:00:00:00:00:0a';
const app = (over) => Object.assign({ id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask',
  dark: false, rxBytes: 40 * MB, txBytes: 2 * MB, totalBytes: 42 * MB, share: 84, devices: 1, via: 'name',
  spark: [], top: '', activeMin: 0 }, over);
const hour = (over) => Object.assign({ ts: 1, from: 0, to: 3600000, rxBytes: 46 * MB, txBytes: 4 * MB, unnamedBytes: 4 * MB,
  apps: [app({})], devices: {}, dnsNames: 1, dnsAt: 1, activeMin: 0, unnamedActiveMin: 0 }, over);
const CLIENTS = { recording: true, since: 0, clients: [
  { key: 'ip:198.51.100.12', name: '', host: 'laptop', ip: '198.51.100.12', mac: '', rxBytes: MB, txBytes: 0,
    totalBytes: MB, share: 10, activeMin: 5, lastSeen: 0, spark: [] },
  { key: TV, name: 'Lounge TV', host: 'tv', ip: '198.51.100.10', mac: '02:00:00:00:00:0A', rxBytes: 9 * MB, txBytes: 0,
    totalBytes: 9 * MB, share: 90, activeMin: 85, lastSeen: 0, spark: [MB, 5 * MB, 3 * MB] },
] };

(async () => {
  const tick = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
  // Pure parts first.
  assert.strictEqual(m.fmtActive(0), '0 min');
  assert.strictEqual(m.fmtActive(18), '18 min');
  assert.strictEqual(m.fmtActive(85), '1 h 25 min');
  assert.strictEqual(m.fmtActive(180), '3 h');
  assert.strictEqual(m.clientLabel({ key: 'ip:198.51.100.7', name: '', host: '', ip: '', mac: '' }), '198.51.100.7');
  assert.strictEqual(m.clientLabel(CLIENTS.clients[0]), 'laptop', 'a hostname names a client with no lease name');
  assert.ok(/8 KiB/.test(m.activeTip()) && /not screen time/.test(m.activeTip()), 'the tooltip does not state the rule and its limit');

  const calls = [];
  global.fetch = (url) => {
    const u = String(url);
    calls.push(u);
    const ok = (d) => Promise.resolve({ ok: true, statusText: 'OK', json: () => Promise.resolve(d) });
    if (u.startsWith('/api/apps/clients')) return ok(CLIENTS);
    if (u.startsWith('/api/apps/live')) return ok({ payload: hour({ rxBytes: 9 * MB, txBytes: 0, unnamedBytes: 0, activeMin: 85,
      apps: [app({ rxBytes: 9 * MB, txBytes: 0, totalBytes: 9 * MB, share: 100, activeMin: 85 })] }) });
    if (u.startsWith('/api/apps/history')) {
      return ok({ from: 0, to: 2, recording: true, clientsRecording: true, clientsSince: 0, unnamedRxBytes: 0, unnamedTxBytes: 0,
        activeMin: 600, unnamedActiveMin: 0, buckets: [],
        apps: [{ id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask', dark: false,
          rxBytes: 5 * MB, txBytes: 0, activeMin: 600 }] });
    }
    return Promise.resolve({ ok: false, statusText: 'Not Found', json: () => Promise.resolve({ error: 'no' }) });
  };
  const doc = makeDoc(IDS, { allowUnknown: [] });
  const handlers = {};
  global.document = doc;
  global.window = { addEventListener: () => {}, setTimeout, clearTimeout };
  m.initClientsPage({ on: (ev, fn) => { handlers[ev] = fn; }, emit: () => {} }, () => true);
  const on = (ev, d) => handlers[ev](d);
  const pickView = (v) => doc.nodes['clientsView'].fire('click', { target: { closest: () => ({ dataset: { clientsview: v } }) } });
  const clickTab = (t) => doc.nodes['clientsTabs'].fire('click', { target: { closest: () => ({ dataset: { clientstab: t } }) } });
  const clickClient = (key) => doc.dispatch('click', { closest: (sel) => (sel.includes('[data-client]') ? { dataset: { client: key } } : null) });
  const clickBack = () => doc.dispatch('click', { closest: (sel) => (sel.includes('[data-clientsback]') ? {} : null) });

  on('router:active', { activeId: 'r1' });
  await tick();

  // ── the list: its own read, its table, its count, active time ────────────
  assert.ok(calls.includes('/api/apps/clients?routerId=r1&period=hour'), 'the page did not read the hour\'s clients: ' + calls);
  const table = String(doc.nodes['clientsTable'].innerHTML);
  assert.ok(table.indexOf('Lounge TV') < table.indexOf('laptop'), 'the clients are not busiest first:\n' + table);
  assert.ok(table.includes('1 h 25 min') && table.includes('5 min'), 'the estimated active time is not in the table:\n' + table);
  assert.ok(table.includes('title="Estimated active time: the minutes'), 'the active time has no explanation:\n' + table);
  assert.ok(table.includes('data-client="' + TV + '"'), 'a client row cannot be picked');
  assert.ok(/<td class="mono au-ip">198\.51\.100\.10<\/td>/.test(table), 'the address is not in its violet class:\n' + table);
  assert.ok(/class="[^"]*au-rx[^"]*">9\.0 MB/.test(table), 'Rx is not in its class:\n' + table);
  assert.strictEqual(doc.nodes['clientsBadge'].textContent, '2', 'the count pill does not count clients');
  // The list's cards: the clients summed, the busiest and the most active.
  assert.strictEqual(doc.nodes['clientsListTotal'].textContent, '10.0 MB', 'the Total card is not the clients summed');
  assert.ok(String(doc.nodes['clientsListRx'].innerHTML).includes('10.0 MB'), 'the Total card has no Rx');
  assert.strictEqual(doc.nodes['clientsListCount'].textContent, '2', 'the Clients card does not count clients');
  assert.strictEqual(doc.nodes['clientsListTop'].textContent, 'Lounge TV', 'the Top client card is not the busiest');
  assert.ok(String(doc.nodes['clientsListTopFoot'].textContent).includes('90%'), 'the Top client card has no share');
  assert.strictEqual(doc.nodes['clientsListActive'].textContent, 'Lounge TV', 'the Most active card is not the most active');
  assert.ok(String(doc.nodes['clientsListActiveFoot'].innerHTML).includes('1 h 25 min'), 'the Most active card has no time');
  // The ring: the clients' total in its centre, and the busiest client's row
  // in the ring's first colour, so its share bar matches its arc.
  assert.strictEqual(doc.nodes['clientsRingValue'].textContent, '10.0 MB', 'the ring\'s centre is not the clients\' total');
  assert.strictEqual(doc.nodes['clientsRingLabel'].textContent, '2 clients', 'the ring does not say how many clients');
  assert.ok(new RegExp('data-client="' + TV + '" style="--app:var\\(--accent-rx\\)"').test(table),
    'the busiest client\'s row is not in the ring\'s first colour:\n' + table);
  // Beside the ring, the busiest clients as tiles, busiest first, each opening its client.
  const tiles = String(doc.nodes['clientsTiles'].innerHTML);
  assert.ok(tiles.indexOf('Lounge TV') >= 0 && tiles.indexOf('Lounge TV') < tiles.indexOf('laptop'), 'the tiles are not the clients busiest first:\n' + tiles);
  assert.ok(tiles.includes('class="au-tile" data-client="' + TV + '"'), 'a tile does not open its client:\n' + tiles);
  // A tile draws its client's sparkline, as an app tile does; a client with
  // no steps to draw has none.
  const tvTile = tiles.slice(tiles.indexOf('data-client="' + TV + '"'), tiles.indexOf('laptop'));
  assert.ok(/<svg class="au-tile-spark"[^>]*><polyline points="[^"]+"/.test(tvTile), 'the busiest client\'s tile has no sparkline:\n' + tvTile);
  assert.strictEqual((tiles.match(/au-tile-spark/g) || []).length, 1, 'a client with no steps drew a sparkline:\n' + tiles);
  assert.ok(String(doc.nodes['clientsBadge'].className).includes('active-blue'), 'the count pill is not blue');
  assert.ok(String(doc.nodes['clientsThead'].innerHTML).includes('Est. active'), 'no active time column');
  assert.strictEqual(doc.nodes['clientsDetail'].hidden, true, 'a breakdown shows with no client open');
  assert.strictEqual(doc.nodes['clientsView'].hidden, true, 'the breakdown switch shows on the list');
  say('ok  the list: devices busiest first, address violet, estimated active time, clients counted');

  // ── a click opens the client's breakdown on this page ────────────────────
  clickClient(TV);
  await tick();
  assert.ok(calls.includes('/api/apps/live?routerId=r1&client=' + encodeURIComponent(TV)), 'the client\'s hour was not read: ' + calls);
  assert.strictEqual(doc.nodes['clientsList'].hidden, true, 'the list stayed up under the breakdown');
  assert.strictEqual(doc.nodes['clientsDetail'].hidden, false, 'the breakdown did not open');
  assert.strictEqual(doc.nodes['clientsView'].hidden, false, 'no Applications / Categories switch');
  const apps = String(doc.nodes['clientsAppsTable'].innerHTML);
  assert.ok(apps.includes('data-app="netflix"') && apps.includes('1 h 25 min'), 'the breakdown has no per-app active time:\n' + apps);
  const bar = String(doc.nodes['clientsBar'].innerHTML);
  assert.ok(bar.includes('Lounge TV') && bar.includes('1 h 25 min'), 'the bar lacks the name or its active time:\n' + bar);
  assert.ok(bar.includes('data-clientsback'), 'there is no way back to the list:\n' + bar);
  assert.strictEqual(doc.nodes['clientsTotal'].textContent, '9.0 MB', 'the cards are not the client\'s');
  say('ok  clicking a client opens its breakdown by application, with active time per app');

  // ── by category, same client ─────────────────────────────────────────────
  pickView('categories');
  const cats = String(doc.nodes['clientsAppsTable'].innerHTML);
  assert.ok(cats.includes('data-cat="streaming"') && !cats.includes('data-app="netflix"'), 'Categories does not list categories:\n' + cats);
  say('ok  the breakdown switches to Categories');

  // ── the period changes and the client and the view stay ──────────────────
  clickTab('week');
  await tick();
  assert.ok(calls.includes('/api/apps/history?routerId=r1&period=week&client=' + encodeURIComponent(TV)),
    'the week was not read for the client: ' + calls);
  assert.ok(String(doc.nodes['clientsBar'].innerHTML).includes('10 h'), 'the week\'s active time is not shown');
  assert.ok(String(doc.nodes['clientsAppsTable'].innerHTML).includes('data-cat="streaming"'), 'the Categories view did not survive the period');
  pickView('apps');
  assert.ok(String(doc.nodes['clientsAppsTable'].innerHTML).includes('10 h'), 'the week\'s per-app active time is not shown');
  say('ok  the client and the view survive a change of period');

  // ── back to the list, the period kept ────────────────────────────────────
  clickBack();
  await tick();
  assert.strictEqual(doc.nodes['clientsList'].hidden, false, 'the list did not come back');
  assert.strictEqual(doc.nodes['clientsDetail'].hidden, true, 'the breakdown stayed up');
  assert.ok(calls.includes('/api/apps/clients?routerId=r1&period=week'), 'the list is not the week\'s: ' + calls);
  say('ok  back to every client, on the same period');

  // Every read of one client names it; nothing here reads a client by IP.
  assert.ok(calls.filter((c) => c.includes('client=')).every((c) => c.includes(encodeURIComponent(TV))), 'a read named another client: ' + calls);

  fs.rmSync(OUT, { force: true });
  say('clients-page: all checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
