/**
 * THE CLIENTS USAGE DASHBOARD CARD.
 *
 * web/src/pages/dashboard-card-clients.ts draws the Clients page's last hour:
 * the page's ring in its client tones and a list of the busiest clients. The
 * pure rows first, then the card through its real module: it reads
 * GET /api/apps/clients?period=hour for the active router at each
 * apps:update, one read at a time, and clears on a router switch.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.clients-card-entry.ts');
fs.writeFileSync(ENTRY, "export { badgeText, clientsByUse, clientsCardRows, initClientsCard } from '../web/src/pages/dashboard-card-clients.js';\n");
const OUT = path.join(ROOT, 'testdata', '.clients-card.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require(OUT);
fs.rmSync(OUT, { force: true });

const client = (key: string, name: string, ip: string, total: number, share: number) => ({
  key, name, host: '', ip, mac: '', rxBytes: total - 100, txBytes: 100, totalBytes: total, share,
  activeMin: 0, lastSeen: 1, spark: [],
});

// ── the rows: busiest first, toned, escaped, as many as fit ─────────────────
{
  const list = m.clientsByUse([client('ip:198.51.100.11', '', '198.51.100.11', 1000, 10),
    client('mac:02:00:00:00:00:0a', 'Lounge TV', '198.51.100.10', 9000, 90), client('ip:198.51.100.12', '<b>x</b>', '', 10, 0.1)]);
  assert.deepStrictEqual(list.map((c) => c.name || c.ip), ['Lounge TV', '198.51.100.11', '<b>x</b>'], 'not busiest first');
  assert.strictEqual(list[0].color, 'var(--accent-rx)', 'the busiest client is not in the ring\'s first tone, as on the Clients page');
  const rows = m.clientsCardRows(list, 2);
  assert.strictEqual((rows.match(/au-card-row/g) || []).length, 2, 'two rows asked, two drawn');
  assert.ok(rows.indexOf('Lounge TV') < rows.indexOf('198.51.100.11'), 'busiest first');
  assert.ok(rows.includes('width:90.0%') && rows.includes('--app:var(--accent-rx)'), 'a row\'s bar is not its share in its tone:\n' + rows);
  assert.ok(rows.includes('>LT<'), 'a client has no initials badge:\n' + rows);
  assert.ok(rows.includes('>11<'), 'a device known only by its address is not badged by its last octet:\n' + rows);
  // Badges: a name's initials, an address's last octet, a MAC's last byte.
  assert.strictEqual(m.badgeText('Lounge TV'), 'Lounge TV');
  assert.strictEqual(m.badgeText('192.168.88.15'), '15');
  assert.strictEqual(m.badgeText('02:00:00:00:00:0a'), '0A');
  assert.strictEqual(m.badgeText('2001:db8::1a2b'), '2B');
  const all = m.clientsCardRows(list, 10);
  assert.ok(!all.includes('<b>x</b>') && all.includes('&lt;b&gt;x&lt;/b&gt;'), 'a client name is not escaped');
  assert.strictEqual((m.clientsCardRows(list, 0).match(/au-card-row/g) || []).length, 1, 'a card with no height shows none');
  assert.ok(m.clientsCardRows([], 5).includes('No client traffic in the last hour yet.'), 'an empty hour does not say so');
  console.log('ok  the rows: busiest first, toned, escaped, as many as fit');
}

// ── the card, through its real module ───────────────────────────────────────
(async () => {
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const IDS = ['dc-card-clients', 'dcClientsSpan', 'dcClientsRing', 'dcClientsTotal', 'dcClientsTotals', 'dcClientsList'];
  const doc = makeDoc(IDS, { allowUnknown: [] });
  const prev = { d: global.document, f: global.fetch };
  global.document = doc;
  const calls: string[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  global.fetch = (url) => {
    calls.push(String(url));
    const body = { recording: false, since: 0, clients: [client('mac:02:00:00:00:00:0a', 'Lounge TV', '198.51.100.10', 9000, 90),
      client('ip:198.51.100.11', '', '198.51.100.11', 1000, 10)] };
    const answer = { ok: true, statusText: 'OK', json: () => Promise.resolve(body) };
    if (!hold) return Promise.resolve(answer);
    return new Promise((r) => { release = () => r(answer); });
  };
  const handlers: Record<string, (d?: unknown) => void> = {};
  try {
    m.initClientsCard({ on: (ev: string, fn: (d?: unknown) => void) => { handlers[ev] = fn; }, emit: () => {} });
    handlers['apps:update']({});
    await tick();
    assert.deepStrictEqual(calls, [], 'it read before it knew the router');

    handlers['router:active']({ activeId: 'r1' });
    // A reading twelve minutes into measuring: the card's span is the reading's.
    handlers['apps:update']({ from: 0, to: 12 * 60000 });
    await tick();
    assert.deepStrictEqual(calls, ['/api/apps/clients?routerId=r1&period=hour'], 'not the hour\'s clients: ' + calls);
    assert.strictEqual(doc.nodes['dcClientsTotal'].textContent, '9.8 KB', 'the centre is not the clients summed (10000 B)');
    assert.strictEqual(doc.nodes['dcClientsSpan'].textContent, 'last 12 minutes', 'the span is not the reading\'s');
    const totals = String(doc.nodes['dcClientsTotals'].innerHTML);
    assert.ok(totals.includes('2 clients') && totals.includes('au-rx') && totals.includes('au-tx'), 'totals: ' + totals);
    const list = String(doc.nodes['dcClientsList'].innerHTML);
    assert.ok(list.indexOf('Lounge TV') >= 0 && list.indexOf('Lounge TV') < list.indexOf('198.51.100.11'), 'list:\n' + list);

    // Readings during a read: one more read when it ends, not one each.
    hold = true;
    handlers['apps:update']({});
    handlers['apps:update']({});
    handlers['apps:update']({});
    await tick();
    assert.strictEqual(calls.length, 2, 'a read was started during another: ' + calls.length);
    hold = false;
    release!();
    await tick();
    assert.strictEqual(calls.length, 3, 'the readings during a read were not caught up once: ' + calls.length);

    // A router switch clears the card until the new router's first read.
    handlers['router:switched']({ activeId: 'r2' });
    assert.strictEqual(doc.nodes['dcClientsTotal'].textContent, '-', 'the old router\'s total survived the switch');
    assert.ok(String(doc.nodes['dcClientsList'].innerHTML).includes('Waiting for the first reading.'), 'the old router\'s clients survived');
    handlers['apps:update']({});
    await tick();
    assert.strictEqual(calls[calls.length - 1], '/api/apps/clients?routerId=r2&period=hour', 'not the new router: ' + calls);
  } finally {
    global.document = prev.d;
    global.fetch = prev.f;
  }
  console.log('ok  the card reads the active router\'s hour at each reading, one read at a time, and clears on a switch');
  console.log('clients-card: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
