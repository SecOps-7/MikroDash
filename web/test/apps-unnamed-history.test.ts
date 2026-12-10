/**
 * UNNAMED TRAFFIC FOR EVERY PERIOD (#176).
 *
 * - apps.ts: the table's Unnamed row (tableApps, unnamedApp) sits among the
 *   apps by its bytes and under its own "unnamed" group, never
 *   "uncategorized", which is an app given no category.
 * - apps-unnamed.ts: the columns per grouping, the interval and coverage
 *   wording, and the dialog driven through its real module: it asks for the
 *   tab's period and the grouping, keeps the rest row last, and shows the
 *   "now matches" hint.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.apps-unnamed-history-entry.ts');
fs.writeFileSync(ENTRY, "export { tableApps, unnamedApp, categoryRows, catLabel, UNNAMED_ID, unrecorded, historyBars } from '../web/src/pages/apps.js';\n" +
  "export { initAppsUnnamed, intervalLabel, coverageNotes, unnamedColumns } from '../web/src/pages/apps-unnamed.js';\n");
const OUT = path.join(ROOT, 'testdata', '.apps-unnamed-history.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require(OUT);
fs.rmSync(OUT, { force: true });

const HOUR = 3600000;
const DAY = 24 * HOUR;

// ── 1. the Unnamed row and group ────────────────────────────────────────────
{
  const app = (id, category, total) => ({ id, name: id, category, color: '#123456', logo: '', dark: false,
    rx: total, tx: 0, total, share: 0, devices: 1, top: '', spark: [], active: 0 });
  const v = { hour: false, rx: 900, tx: 100, unnamed: 300, unnamedRx: 250, unnamedTx: 50, unnamedActive: 7, span: '', active: 0,
    apps: [app('netflix', 'streaming', 500), app('u_homework', '', 200)] };
  const rows = m.tableApps(v);
  const u = rows.find((a) => a.id === m.UNNAMED_ID);
  assert.ok(u, 'the table has no Unnamed row');
  assert.strictEqual(u.total, 300);
  assert.strictEqual(u.share, 30, 'its share is not of all traffic');
  assert.strictEqual(u.active, 7, 'one client\'s unnamed active time is lost');
  assert.strictEqual(m.tableApps({ ...v, unnamedRx: 0, unnamedTx: 0 }).length, 2, 'an Unnamed row with nothing in it');
  assert.strictEqual(v.apps.length, 2, 'tableApps changed the view the cards and ring draw');
  const cats = m.categoryRows({ ...v, apps: rows });
  const labels = cats.map((c) => c.label);
  assert.ok(labels.includes('unnamed') && labels.includes('uncategorized'), 'unnamed and uncategorized are not two groups: ' + labels);
  assert.strictEqual(cats.find((c) => c.id === m.UNNAMED_ID).total, 300);
  assert.strictEqual(cats.find((c) => c.label === 'uncategorized').total, 200, 'an app with no category was counted as unnamed');
  assert.strictEqual(m.catLabel(''), 'uncategorized');
  console.log('ok  the Unnamed row and group, apart from uncategorized');
}

// ── 2. columns, intervals and coverage ──────────────────────────────────────
{
  const keys = (g, stored, pick) => m.unnamedColumns(g, stored, pick).map((c) => c.key || 'pick').join(',');
  assert.strictEqual(keys('', true, true), 'pick,clientLabel,dst,portNum,ownerLabel,reason,from,rxBytes,txBytes,total');
  assert.strictEqual(keys('', false, false), 'clientLabel,dst,portNum,ownerLabel,reason,rxBytes,txBytes,total', 'the last hour has an interval column');
  assert.strictEqual(keys('dest', true, false), 'dst,portNum,ownerLabel,reason,clients,from,rxBytes,txBytes,total', 'summed over devices names a client');
  assert.strictEqual(keys('owner', true, false), 'ownerLabel,dests,clients,from,rxBytes,txBytes,total');
  assert.strictEqual(keys('port', true, false), 'portNum,dests,clients,from,rxBytes,txBytes,total');

  const t0 = Date.UTC(2026, 11, 3, 14);
  assert.strictEqual(m.intervalLabel({ from: 0, to: 0, span: 0 }), '', 'the last hour has an interval');
  assert.ok(/^\d\d-\d\d \d\d:\d\d-\d\d:\d\d$/.test(m.intervalLabel({ from: t0, to: t0 + HOUR, span: HOUR })), 'one hour: ' + m.intervalLabel({ from: t0, to: t0 + HOUR, span: HOUR }));
  assert.ok(/^\d\d-\d\d$/.test(m.intervalLabel({ from: t0, to: t0 + DAY, span: DAY })), 'one day');
  assert.ok(/^\d\d-\d\d \d\d:\d\d - \d\d-\d\d \d\d:\d\d$/.test(m.intervalLabel({ from: t0, to: t0 + 30 * HOUR, span: HOUR })), 'a range of hours');
  assert.ok(/^\d\d-\d\d - \d\d-\d\d$/.test(m.intervalLabel({ from: t0, to: t0 + 3 * DAY, span: DAY })), 'a range of days');

  const now = t0 + 7 * DAY;
  assert.deepStrictEqual(m.coverageNotes({ period: 'hour', from: 0, detailSince: 0, dailyBefore: 0 }), []);
  assert.ok(/No detail is stored/.test(m.coverageNotes({ period: 'week', from: t0, detailSince: 0, dailyBefore: 0 })[0]));
  const notes = m.coverageNotes({ period: 'month', from: now - 30 * DAY, detailSince: now - 10 * DAY, dailyBefore: now - 7 * DAY });
  assert.strictEqual(notes.length, 2, 'started partway and summarised: ' + notes);
  assert.ok(/^Detail from .*totals only\.$/.test(notes[0]) && /one row per destination per day/.test(notes[1]), notes.join(' | '));
  assert.deepStrictEqual(m.coverageNotes({ period: 'day', from: now - DAY, detailSince: now - 20 * DAY, dailyBefore: now - 7 * DAY }), [],
    'a period wholly covered by hourly detail has notices');
  console.log('ok  columns per grouping, intervals, coverage notices');
}

// ── 2b. hours nothing was recorded in (the operator's decision 8) ──────────
{
  const b = (ts, recorded) => ({ ts, apps: {}, unnamed: 0, recorded });
  const h = { apps: [], unnamedRxBytes: 0, unnamedTxBytes: 0, from: 0, to: 5 * HOUR, recording: true, ledgerSince: 2 * HOUR,
    buckets: [b(0, 0), b(HOUR, 0), b(2 * HOUR, 0), b(3 * HOUR, 60), b(4 * HOUR, 0)] };
  const gaps = h.buckets.map((_, i) => m.unrecorded(h, i));
  // Before the ledger: unknown, not a gap. The current bucket: still filling.
  assert.deepStrictEqual(gaps, [false, false, true, false, false], 'gaps: ' + gaps);
  assert.ok(!m.unrecorded({ ...h, ledgerSince: 0 }, 2), 'a history with no ledger has gaps');
  const svg = m.historyBars(h, 'day');
  assert.strictEqual((svg.match(/class="au-hist-gap"/g) || []).length, 1, 'one gap band:\n' + svg);
  assert.ok(svg.includes('not recorded'), 'the gap is not explained:\n' + svg);
  assert.ok(!m.historyBars({ ...h, ledgerSince: 0 }, 'day').includes('not recorded'), 'a key for gaps that are not drawn');
  console.log('ok  hours nothing was recorded in are greyed, from the ledger on');
}

// ── 3. the dialog, through its real module ──────────────────────────────────
(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const ids = ['Modal', 'Title', 'Note', 'Thead', 'Table', 'Search', 'Group', 'Assign', 'Target', 'TargetField'].map((s) => 'appsUnnamed' + s);
  const doc = makeDoc(ids, { allowUnknown: [] });
  const prev = { d: global.document, f: global.fetch };
  global.document = doc;
  const calls = [];
  const row = (over) => Object.assign({ dst: '203.0.113.5', proto: 'udp', port: '9000', asn: 64500, owner: 'Example Net', reason: 'no-name',
    client: 'mac:02:00:00:00:00:0a', clientName: 'Lounge TV', clientMac: '02:00:00:00:00:0A', rxBytes: 100, txBytes: 10,
    from: Date.UTC(2026, 11, 3, 14), to: Date.UTC(2026, 11, 3, 15), span: HOUR, clients: 0, dests: 0, matches: '' }, over);
  global.fetch = (url) => {
    calls.push(String(url));
    const rows = [row({ reason: 'rest', dst: '', port: '', proto: '', asn: 0, owner: '', rxBytes: 5000, txBytes: 0 }),
      row({ dst: '203.0.113.6', port: '3074', rxBytes: 900, matches: 'Xbox' }), row({}),
      row({ dst: '203.0.113.7', proto: 'icmp', port: '', client: 'ip:192.168.88.40', clientName: '192.168.88.40', clientMac: '', rxBytes: 50 })];
    return Promise.resolve({ ok: true, statusText: 'OK', json: () => Promise.resolve({ period: 'week', group: '', from: 0, to: 1,
      rows, total: 2, rxBytes: 6000, txBytes: 20, partial: true, detailSince: 1, dailyBefore: 0 }) });
  };
  try {
    const d = m.initAppsUnnamed({ prefix: 'appsUnnamed', routerId: () => 'r1', canEdit: () => false });
    d.open('week');
    await tick(); await tick(); await tick();
    assert.deepStrictEqual(calls, ['/api/apps/unnamed?routerId=r1&period=week'], 'the week was not asked for: ' + calls);
    assert.ok(/last 7 days/.test(doc.nodes['appsUnnamedTitle'].textContent), 'title: ' + doc.nodes['appsUnnamedTitle'].textContent);
    const html = String(doc.nodes['appsUnnamedTable'].innerHTML);
    const order = [...html.matchAll(/<tr[^>]*>/g)].length;
    assert.strictEqual(order, 4, 'four rows: ' + html);
    // A device named only by its address: the key under it would repeat it.
    assert.ok(!html.includes('>ip:192.168.88.40<'), 'the key repeats the address:\n' + html);
    assert.ok(html.includes('>mac:02:00:00:00:00:0a<'), 'a named device lost its key line:\n' + html);
    assert.ok(html.indexOf('203.0.113.6') < html.indexOf('203.0.113.5') && html.indexOf('203.0.113.5') < html.indexOf('Other destinations (not kept)'),
      'not busiest first with the rest row last, though the rest row is the biggest:\n' + html);
    assert.ok(html.includes('now matches Xbox'), 'the hint is missing:\n' + html);
    assert.ok(/class="mono">\d\d-\d\d \d\d:\d\d-\d\d:\d\d</.test(html), 'no interval column on a stored period:\n' + html);
    assert.ok(!html.includes('data-pick'), 'rows can be picked without the editor');

    doc.nodes['appsUnnamedGroup'].value = 'owner';
    doc.nodes['appsUnnamedGroup'].fire('change');
    await tick(); await tick(); await tick();
    assert.strictEqual(calls[1], '/api/apps/unnamed?routerId=r1&period=week&group=owner', 'the grouping was not asked for: ' + calls);

    d.open('hour', { key: 'ip:192.168.88.12', label: 'laptop' });
    await tick(); await tick(); await tick();
    assert.strictEqual(calls[2], '/api/apps/unnamed?routerId=r1&period=hour&client=ip%3A192.168.88.12&group=owner', 'one client: ' + calls[2]);
    assert.ok(/of laptop, last hour/.test(doc.nodes['appsUnnamedTitle'].textContent), doc.nodes['appsUnnamedTitle'].textContent);
  } finally {
    global.document = prev.d;
    global.fetch = prev.f;
  }
  console.log('ok  the dialog asks for its period, grouping and client, keeps the rest last, shows the hint');
  console.log('apps-unnamed-history: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
