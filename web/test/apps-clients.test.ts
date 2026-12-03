/**
 * APPS USAGE (#173): THE CLIENTS VIEW, A CLIENT'S BREAKDOWN, ESTIMATED ACTIVE TIME.
 *
 * Boots web/src/pages/apps.ts against the DOM shim, answers its requests by
 * URL, and drives the Clients view: its table (sorted, with the estimated
 * active time and its tooltip), a click that picks a client and turns the view
 * into its breakdown by application, the client surviving a change of tab,
 * and a shared page losing the view. Fails on the code before #173, which had
 * no Clients view, no active time and no stored per-client read.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.apps-clients-entry.ts');
fs.writeFileSync(ENTRY, "export { initAppsPage, fmtActive, clientLabel, ACTIVE_TIP } from '../web/src/pages/apps.js';\n");
const OUT = path.join(ROOT, 'testdata', '.apps-clients.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require(OUT);

const IDS = ['appsBadge', 'appsTabs', 'appsSearch', 'appsTotal', 'appsTotalRx', 'appsTotalTx', 'appsCount',
  'appsCountFoot', 'appsTop', 'appsTopFoot', 'appsUnnamed', 'appsUnnamedFoot', 'appsRingWrap', 'appsRing',
  'appsRingValue', 'appsRingLabel', 'appsOrbit', 'appsTiles', 'appsNote', 'appsThead', 'appsTable',
  'appsModal', 'appsModalTitle', 'appsModalBody', 'appsHistChart', 'appsClientBar',
  'appsView', 'appsClient', 'appsUsageBody', 'appsUnnamedCard', 'appsManage', 'appsManageBtn', 'appsManageSearch',
  'appsRuleFields', 'appsRuleSave', 'appsCategorySave', 'appsUnnamedTable', 'appsUnnamedSearch', 'appsUnnamedAssign',
  'appsManageThead', 'appsManageTable', 'appsCategoryTable'];

const MB = 1048576;
const TV = 'mac:02:00:00:00:00:0a';
const app = (over) => Object.assign({ id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask',
  dark: false, rxBytes: 40 * MB, txBytes: 2 * MB, totalBytes: 42 * MB, share: 84, devices: 1, via: 'name',
  spark: [], top: '', activeMin: 0 }, over);
const hour = (over) => Object.assign({ ts: 1, from: 0, to: 3600000, rxBytes: 46 * MB, txBytes: 4 * MB, unnamedBytes: 4 * MB,
  apps: [app({})], devices: {}, dnsNames: 1, dnsAt: 1, activeMin: 0, unnamedActiveMin: 0 }, over);
const CLIENTS = { recording: true, since: 0, clients: [
  { key: 'ip:192.168.88.12', name: '', host: 'laptop', ip: '192.168.88.12', mac: '', rxBytes: MB, txBytes: 0,
    totalBytes: MB, share: 10, activeMin: 5, lastSeen: 0 },
  { key: TV, name: 'Lounge TV', host: 'tv', ip: '192.168.88.10', mac: '02:00:00:00:00:0A', rxBytes: 9 * MB, txBytes: 0,
    totalBytes: 9 * MB, share: 90, activeMin: 85, lastSeen: 0 },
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
  assert.ok(/8 KiB/.test(m.ACTIVE_TIP) && /not screen time/.test(m.ACTIVE_TIP), 'the tooltip does not state the rule and its limit');

  const calls = [];
  let shared = false;
  global.fetch = (url) => {
    const u = String(url);
    calls.push(u);
    const ok = (d) => Promise.resolve({ ok: true, statusText: 'OK', json: () => Promise.resolve(d) });
    const no = () => Promise.resolve({ ok: false, statusText: 'Forbidden', json: () => Promise.resolve({ error: 'no' }) });
    if (u.startsWith('/api/apps/catalogue')) return shared ? no() : ok({ apps: [], categories: [], canEdit: false });
    if (u.startsWith('/api/apps/categories')) return ok({ categories: [] });
    if (u.startsWith('/api/apps/clients')) return shared ? no() : ok(CLIENTS);
    if (u.startsWith('/api/apps/live')) return ok({ payload: hour({ rxBytes: 9 * MB, txBytes: 0, unnamedBytes: 0, activeMin: 85,
      apps: [app({ rxBytes: 9 * MB, txBytes: 0, totalBytes: 9 * MB, share: 100, activeMin: 85 })] }) });
    if (u.startsWith('/api/apps/history')) {
      return ok({ from: 0, to: 2, recording: true, clientsRecording: true, clientsSince: 0, unnamedRxBytes: 0, unnamedTxBytes: 0,
        activeMin: 600, unnamedActiveMin: 0, buckets: [],
        apps: [{ id: 'netflix', name: 'Netflix', category: 'streaming', color: '#E50914', logo: 'mask', dark: false,
          rxBytes: 5 * MB, txBytes: 0, activeMin: 600 }] });
    }
    return no();
  };
  const boot = () => {
    const doc = makeDoc(IDS, { allowUnknown: [] });
    const handlers = {};
    global.document = doc;
    global.window = { addEventListener: () => {}, setTimeout, clearTimeout };
    m.initAppsPage({ on: (ev, fn) => { handlers[ev] = fn; }, emit: () => {} }, () => true);
    return { doc, on: (ev, d) => handlers[ev](d) };
  };
  const { doc, on } = boot();
  const pickView = (v) => doc.nodes['appsView'].fire('click', { target: { closest: () => ({ dataset: { appsview: v } }) } });
  const clickTab = (t) => doc.nodes['appsTabs'].fire('click', { target: { closest: () => ({ dataset: { appstab: t } }) } });
  const clickClient = (key) => doc.dispatch('click', { closest: (sel) => (sel.includes('[data-client]') ? { dataset: { client: key } } : null) });

  on('router:active', { activeId: 'r1' });
  on('apps:update', hour({}));
  await tick();

  // ── the Clients view: its own read, its table, its count, active time ────
  pickView('clients');
  await tick();
  assert.ok(calls.includes('/api/apps/clients?routerId=r1&period=hour'), 'the Clients view did not read the hour\'s clients: ' + calls);
  const table = String(doc.nodes['appsTable'].innerHTML);
  assert.ok(table.indexOf('Lounge TV') < table.indexOf('laptop'), 'the clients are not busiest first:\n' + table);
  assert.ok(table.includes('1 h 25 min') && table.includes('5 min'), 'the estimated active time is not in the table:\n' + table);
  assert.ok(table.includes('title="Estimated active time: the minutes'), 'the active time has no explanation:\n' + table);
  assert.ok(table.includes('data-client="' + TV + '"'), 'a client row cannot be picked');
  assert.strictEqual(doc.nodes['appsBadge'].textContent, '2', 'the count pill does not count clients');
  assert.ok(String(doc.nodes['appsThead'].innerHTML).includes('Est. active'), 'no active time column');
  say('ok  the Clients view lists devices, busiest first, with their estimated active time');

  // ── a click: the client is picked and the view becomes its breakdown ─────
  clickClient(TV);
  await tick();
  assert.ok(calls.some((c) => c === '/api/apps/live?routerId=r1&client=' + encodeURIComponent(TV)), 'the client\'s hour was not read: ' + calls);
  const apps = String(doc.nodes['appsTable'].innerHTML);
  assert.ok(apps.includes('data-app="netflix"') && apps.includes('1 h 25 min'), 'the breakdown has no per-app active time:\n' + apps);
  const bar = String(doc.nodes['appsClientBar'].innerHTML);
  assert.strictEqual(doc.nodes['appsClientBar'].hidden, false, 'the picked client is not shown');
  assert.ok(bar.includes('Lounge TV') && bar.includes('1 h 25 min'), 'the client bar lacks the name or its active time:\n' + bar);
  say('ok  clicking a client shows its breakdown by application, with active time per app');

  // ── the period changes and the client stays ──────────────────────────────
  clickTab('week');
  await tick();
  assert.ok(calls.includes('/api/apps/history?routerId=r1&period=week&client=' + encodeURIComponent(TV)),
    'the week was not read for the client: ' + calls);
  assert.ok(String(doc.nodes['appsClientBar'].innerHTML).includes('10 h'), 'the week\'s active time is not shown');
  assert.ok(String(doc.nodes['appsTable'].innerHTML).includes('10 h'), 'the week\'s per-app active time is not shown');
  pickView('clients');
  await tick();
  assert.ok(calls.includes('/api/apps/clients?routerId=r1&period=week'), 'the Clients view did not read the week: ' + calls);
  assert.ok(String(doc.nodes['appsTable'].innerHTML).includes('is-picked'), 'the picked client is not marked in the list');
  say('ok  the client and the view survive a change of period');

  // ── every client: no active time anywhere ────────────────────────────────
  pickView('apps');
  // The chip on the client bar clears the client.
  doc.dispatch('click', { closest: (sel) => (sel.includes('[data-clientclear]') ? {} : null) });
  await tick();
  assert.strictEqual(doc.nodes['appsClientBar'].hidden, true, 'the client bar stayed up for every client');
  assert.ok(!String(doc.nodes['appsThead'].innerHTML).includes('Est. active'), 'every client\'s view shows an active time column');
  say('ok  active time only in the Clients view and for a picked client');

  // ── a shared page: no Clients view, no picker ────────────────────────────
  shared = true;
  const s = boot();
  s.on('router:active', { activeId: 'r2' });
  await tick();
  assert.strictEqual(s.doc.nodes['appsClient'].hidden, true, 'a shared page shows the client picker');
  const before = calls.length;
  s.doc.nodes['appsView'].fire('click', { target: { closest: () => ({ dataset: { appsview: 'clients' } }) } });
  await tick();
  assert.ok(!calls.slice(before).some((c) => c.startsWith('/api/apps/clients')), 'a shared page asked for the clients');
  say('ok  a shared page has no Clients view');

  fs.rmSync(OUT, { force: true });
  say('apps-clients: all checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
