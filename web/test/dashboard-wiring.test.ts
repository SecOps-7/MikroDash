// Moved from the dashboard-wiring check when the port-parity harness was retired.
//
// The body is VERBATIM apart from its imports and the path to the repository
// root: this test drives the port's OWN TypeScript and asserts what it does, so
// nothing in it referred to the implementation this app replaced.
/**
 * Is the Dashboard actually LISTENING?
 *
 * ── THE GAP THIS FILLS ──────────────────────────────────────────────────────
 *
 * Four card renderers were ported, each with a gate that drives it directly and
 * compares the DOM against the live renderer. All four passed while NOTHING
 * CALLED ANY OF THEM. A renderer that is never invoked still renders correctly
 * when a test invokes it, so a DOM gate cannot tell a wired page from an unwired
 * one - and `event-audit.js` did not catch it either, because the events were
 * emitted by the Go side and consumed by no one: a gap in the CONSUMER, not in
 * the vocabulary.
 *
 * ── IT ASKS THE PORT, IT DOES NOT GREP IT ───────────────────────────────────
 *
 * The port half RUNS `initDashboard` against a fake socket and records what it
 * subscribes. Grepping for `socket.on('x'` would be a guess about spelling, and
 * this session has lost time to nine such guesses.
 *
 * ── AND THE CARD TABLE IS FORCED TO GROW ────────────────────────────────────
 *
 * An earlier version tried to DERIVE which live events feed the Dashboard, by
 * looking for handlers that touch a Dashboard element id. It was hopeless in the
 * other direction: with 122 ids on the page and one level of call-following, it
 * claimed `disconnect`, `settings:pages` and `ros:status` as card events. A
 * check whose expected set is that noisy teaches people to ignore it.
 *
 * So the table is EXPLICIT - and kept honest by discovery instead: every
 * `dashboard-*.ts` module in the port must appear in it, so porting a new card
 * fails this gate until its event is named and wired. That is the direction the
 * failure actually comes from.
 *
 *   MIKRODASH_SRC=../MikroDash node tools/dashboard-wiring-check.js
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { is, parseSource } from './ts-parse';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const LIVE = path.resolve(process.env.MIKRODASH_SRC || path.join(ROOT, '..', 'MikroDash'));
// The block that compared this against the deleted implementation was removed
// when the port-parity harness was retired. It had been dead since cutover --
// `LIFT.hasReference` has answered false ever since -- so removing it changes
// nothing that ran. Everything below drives the PORT and asserts what it does.

// module basename → the event the LIVE app delivers that card on.
// `gauge` is deliberately absent and listed as a helper below: it renders no
// card and subscribes to nothing.
// A card's entry is the event it renders from, or an object when it needs more:
//   also    - further events the same module owns, allowed but not probed
//   prelude - events that must be delivered FIRST for the probe to render
const CARDS = {
  'dashboard-talkers': 'talkers:update',
  'dashboard-netwatch': 'netwatch:update',
  'dashboard-vpn': 'vpn:update',
  'dashboard-system': 'system:update',
  'dashboard-conn': 'conn:update',
  'dashboard-card-physports': 'ifstatus:update',
  'dashboard-networks': 'lan:overview',
  // The chart IGNORES a sample for an interface it is not showing - `currentIf`
  // is empty until `traffic:history` names one, and that guard is the whole
  // reason a viewer switching interfaces does not get two streams interleaved.
  // So the probe delivers history first; without the prelude the gate would
  // report a swallowed payload for behaviour that is correct.
  'dashboard-ping': { event: 'ping:update', also: ['ping:history'] },
  'dashboard-card-wireless': 'wireless:update',
  // The Network Flow card's Wired count. It renders from `ifstatus:names`, which
  // every browser receives, because the card's own room never gets
  // `ifstatus:update` (issue #132).
  'dashboard-netflow': 'ifstatus:names',
  // Shares `lan:overview` with dashboard-networks; the probe below drives the
  // event once and both must write.
  'dashboard-card-iputil': 'lan:overview',
  'dashboard-card-routing': 'routing:update',
  'dashboard-card-fwactions': 'firewall:update',
  'dashboard-card-diagnostics': 'diagnostics:update',
  // The Agent Overview card (#98). Like diagnostics, it is fed by the SERVER
  // rather than by a collector - there is no menu behind it - so its event
  // arrives on a per-socket ticker that runs only while the card is on a
  // Dashboard.
  'dashboard-card-agent': 'ai:overview',
  // The Security Score card: fed by scans the server runs on demand (the page's,
  // its own, or the assistant's), per router, so it also owns the router switch
  // that drops a frame about the router just left.
  'dashboard-card-secscore': { event: 'secscore:state', also: ['router:switched'] },
  // Domain Routing (Settings -> Features): fed by the server's feature loop,
  // per router, and so it owns the router switch too.
  'dashboard-card-domainroute': { event: 'dnsrouting:state', also: ['router:switched'] },
  // WAN Flow: the WAN page's Sankey on the Dashboard, fed by the WAN collector
  // through the card's own room, and cleared on a router switch.
  'dashboard-card-wanflow': { event: 'wan:update', also: ['router:switched'] },
  // Apps Usage: the Apps Usage page's last hour, fed through the card's own
  // room and cleared on a router switch.
  'dashboard-card-apps': { event: 'apps:update', also: ['router:switched'] },
  // Clients Usage: each apps:update is its cue to read the Clients page's
  // last hour (a fetch, so its drawing is web/test/dashboard-card-clients
  // .test.ts's to check, not this synchronous probe's); it follows the active
  // router and clears on a switch.
  'dashboard-card-clients': { event: 'apps:update', also: ['router:active', 'router:switched'] },
  'dashboard-card-connlists': 'conn:update',
  'dashboard-card-logs': { event: 'logs:new', also: ['logs:history'] },
  // Shares traffic:update with the chart, and owns two more events of its own.
  'dashboard-card-bandwidth': {
    event: 'traffic:update', also: ['routers:update', 'router:active'],
    prelude: ['traffic:history'],
  },
  'dashboard-traffic': {
    event: 'traffic:update',
    also: ['traffic:history'],
    prelude: ['traffic:history'],
  },
};
// Subscriptions that are NOT a card's payload. Each belongs to a module named in
// HELPERS and needs a reason, because "not a card" is otherwise indistinguishable
// from "nobody remembered to add it to the table".
const EXTRA_EVENTS = {
  'stream:health': 'the per-card stream-degradation warning (dashboard-stream-health.ts). It ' +
    'tints a card and writes an element whose id is BUILT from the collector name, which is why ' +
    'neither shows up in a search for its literal id',
  'wan:status': 'the WAN badge (dashboard-stream-health.ts) - chrome on the Dashboard rather ' +
    'than one of the grid\'s cards',
};

const cardEvent = (v) => (typeof v === 'string' ? v : v.event);
const cardEvents = (v) => (typeof v === 'string' ? [v] : [v.event, ...(v.also || [])]);
const cardPrelude = (v) => (typeof v === 'string' ? [] : (v.prelude || []));
// Modules under pages/ that are not cards. Named, so a new one cannot be waved
// through as "probably a helper".
const HELPERS = new Set([
  'dashboard-gauge',
  // The Network Flow card's RENDERER, and a helper for a real reason rather
  // than a convenient one: it subscribes to nothing. Its inputs are PUSHED in -
  // the wired count from `dashboard-netflow` (ifstatus:names), the wireless
  // count from `wireless.ts` (wireless:update), the WAN address from `dhcp.ts`
  // (lan:wan) and the WAN rates from `dashboard.ts`'s traffic:update handler.
  // Each of those IS wired and is checked as its own entry. A CARDS entry here
  // would mean inventing an event this module does not listen to.
  'dashboard-card-netflow',
  'dashboard',
  // Pure buffer and clock arithmetic for the traffic chart, with no DOM and no
  // Chart.js. It is a helper TODAY and must not stay one: the card that draws
  // from it is `dashboard-traffic`, which will need a CARDS entry. Listing this
  // here does not excuse that one.
  'dashboard-traffic-buffer',
  // Pure grid arithmetic - overlap, bounds, free slots, cell/pixel conversion.
  // A helper TODAY, for the same reason and with the same caveat: the module
  // that WIRES the grid (drag, resize, the add panel, room bookkeeping) is not
  // written yet, and it does not subscribe to a card event - it is the page's
  // layout, not a card. When it lands it belongs in neither list without a
  // note explaining which.
  'dashboard-grid-layout',
  // The Layout dialog (#181): what the device is showing and the per-device,
  // default and named-layout actions. Page chrome opened by a button, not a
  // card; it subscribes to nothing and talks to the layout routes only.
  'dashboard-layout-menu',
  // Persistence, DOM application and room bookkeeping for the grid. Same
  // caveat as the layout arithmetic: a helper until the module that WIRES the
  // grid lands.
  'dashboard-grid-store',
  // Edit mode and the Add panel. Same caveat again: a helper until the module
  // that wires the grid lands.
  'dashboard-grid-edit',
  // Dragging a card. Same caveat: a helper until the grid's wiring module lands.
  'dashboard-grid-drag',
  // Resizing a card. Same caveat: a helper until the grid's wiring module lands.
  'dashboard-grid-resize',
  // The grid's own wiring module. Not a CARD: it subscribes to no socket event
  // - the grid is the page's LAYOUT, and its inputs are pointer events, a
  // MutationObserver and a ResizeObserver. The grid-wiring check is what
  // holds it to account, the way this file does for the cards.
  'dashboard-grid',
  // Shared helpers for the fourteen EXTRA cards - escaping, flags, rate
  // splitting and the IP Utilisation arc. Pure; the cards that call them are the
  // next slices and each will need a CARDS entry of its own.
  'dashboard-cards-util',
  // The Connections Map's arc geometry and highlight rule. Pure; the card that
  // builds the SVG around them is the next slice and will need a CARDS entry.
  'dashboard-map-geometry',
  // The Connections Map card. NOT in CARDS: it does not subscribe an event of
  // its own - `dashboard.ts` feeds it from the `conn:update` handler alongside
  // the two list cards, and it initialises off a `worldmap:ready` DOM event.
  'dashboard-card-map',
  // The Connection Flow card: a wrapper around the connections page's sankey
  // renderer, fed from the same `conn:update` handler as the other three.
  'dashboard-card-connflow',
  // The stream-degradation warnings and the WAN badge: two small renderers on
  // two events of their own, neither of which is a CARD in the grid's sense.
  'dashboard-stream-health',
]);

// ── discovery: every dashboard module must be accounted for ────────────────
const modules = fs.readdirSync(path.join(ROOT, 'web', 'src', 'pages'))
  .filter((f) => /^dashboard.*\.ts$/.test(f))
  .map((f) => f.replace(/\.ts$/, ''));
assert.ok(modules.length >= 5, 'only ' + modules.length + ' dashboard modules found');

const problems = [];
for (const m of modules) {
  if (!CARDS[m] && !HELPERS.has(m)) {
    problems.push(m + '.ts exists and is neither a card in CARDS nor named in HELPERS.\n' +
      '      A new card must be wired AND named here, or it is a renderer nothing calls.');
  }
}

// ── the live app must still deliver each card on that event ────────────────
//
// GUARDED: this asks the live SOURCE a question - does it still register a
// handler for this event - and exists to catch the CARD TABLE going stale
// against an upstream that moved. With no upstream there is nothing to drift
// from. Every other check here drives the port and runs unconditionally.


// ── what the port subscribes, by running it ────────────────────────────────
const ENTRY = path.join(ROOT, 'testdata', '.dashwiring-entry.ts');
fs.writeFileSync(ENTRY, "export { initDashboard } from '../web/src/pages/dashboard.js';\n");
const OUT = path.join(ROOT, 'testdata', '.dashwiring-port.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

const subscribed = new Map();
const docEvents = [];
const touched = new Set();
function fakeEl(id) {
  return {
    id, className: '', style: {}, children: [],
    appendChild(c) { this.children.push(c); return c; },
    // BOTH kinds of write count. Counting only innerHTML reported the traffic
    // chart as swallowing its payload: it renders the live RX/TX figures with
    // textContent, and its canvas through Chart.js, so it never sets innerHTML
    // at all. Any text-only card would have been misreported the same way.
    set innerHTML(v) { touched.add(id); this._h = v; },
    get innerHTML() { return this._h || ''; },
    set textContent(v) { touched.add(id); this._t = String(v); },
    get textContent() { return this._t === undefined ? '' : this._t; },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelectorAll: () => [], querySelector: () => null,
    addEventListener() {}, removeEventListener() {}, closest: () => null,
    getAttribute: () => null, setAttribute() {}, remove() {},
  };
}
const els = new Map();
globalThis.document = {
  hidden: false,
  getElementById: (id) => { if (!els.has(id)) els.set(id, fakeEl(id)); return els.get(id); },
  createElement: () => fakeEl(''),
  addEventListener: (type, fn) => docEvents.push({ type, fn }),
  dispatchEvent: () => true,
  querySelectorAll: () => [], querySelector: () => null,
};
const winEvents = [];
globalThis.window = {
  addEventListener: (type, fn) => winEvents.push({ type, fn }),
  devicePixelRatio: 1,
};
// QUEUED, not run inline. The traffic chart's keepalive re-books itself every
// frame, so a stub that executed callbacks synchronously recursed until the
// stack blew - which looked like the handler throwing. Frames are drained a
// bounded number of rounds instead: enough for the cards that defer their
// render by one frame, finite for the loop that never ends on its own.
const frameQueue = [];
globalThis.requestAnimationFrame = (fn) => { frameQueue.push(fn); return frameQueue.length; };
function drainFrames(rounds = 3) {
  for (let i = 0; i < rounds && frameQueue.length; i++) {
    for (const fn of frameQueue.splice(0)) fn();
  }
  frameQueue.length = 0;
}
globalThis.CustomEvent = function (type, init) { return { type, detail: init && init.detail }; };
const { initDashboard } = require(OUT);
const emitted = [];
// EVERY handler is kept and called, as the real socket does. Keeping only the
// last one per event meant an event two cards share probed only the card
// registered last: a second `apps:update` card (Clients Usage) hid the Apps
// Usage card from this check entirely.
initDashboard({
  on: (e, cb) => { if (!subscribed.has(e)) subscribed.set(e, []); subscribed.get(e).push(cb); },
  emit: (e, d) => emitted.push([e, d]),
});
const allOf = (e) => { const cbs = subscribed.get(e); return cbs ? (d) => { for (const f of cbs) f(d); } : undefined; };
fs.rmSync(OUT, { force: true });

// ── every card's event is subscribed, AND its handler reaches the DOM ──────
//
// Subscribing is not enough: a handler that swallows its payload would satisfy
// a subscription check and render nothing. Each one is CALLED with a minimal
// payload and must write to at least one element.
const PROBE = {
  'talkers:update': { devices: [], talkers: [] },
  'netwatch:update': { hosts: [] },
  'vpn:update': { tunnels: [] },
  'system:update': { uptimeRaw: '1d00:00:00', cpuLoad: 1, memPct: 1, totalHdd: 0, hddPct: 0 },
  'lan:overview': { internetIfaces: [], networks: [] },
  // The chart ignores a sample for an interface it is not showing, so the probe
  // must name the one `traffic:history` selected - see the note below.
  'traffic:update': { ifName: '__probe__', ts: 1, rx_mbps: 1, tx_mbps: 1 },
  // The three-layer payload, with one menu of each delivery mode so the probe
  // reaches both branches of the menu list.
  'diagnostics:update': {
    acquisition: {
      commandsPerMin: 42, inFlight: 1, cap: 4, channels: 2, menus: 3, streamed: 1, polled: 2,
      reads: [
        { menu: '/ip/dhcp-server/lease/print', streamed: true },
        { menu: '/ip/arp/print', streamed: false },
      ],
      more: 0,
      sources: [{ source: 'Collectors', perMin: 40 }, { source: 'Tools', perMin: 2 }],
      busiest: [{ menu: '/ip/arp/print', source: 'Collectors', perMin: 40 }],
      busiestMore: 0,
    },
    derivation: { payloadsPerMin: 90 },
    views: { running: 5, gated: 22, dormant: 1, rooms: 4, holds: ['alerts'] },
  },
  'firewall:update': { filter: [{ action: 'accept' }], nat: [], mangle: [], raw: [] },
  'logs:new': { time: '10:00:00', topics: 'system', message: 'probe', severity: 'info' },
  'routers:update': [{ id: '__probe__', bwDownMbps: 100, bwUpMbps: 50 }],
  'router:active': { activeId: '__probe__' },
  'routing:update': { routeCounts: { connect: 1, static: 2, total: 3 }, summary: { total: 1 } },
  'wireless:update': { clients: [{ signal: '-58', band: '5GHz' }] },
  'ping:update': { target: '1.1.1.1', rtt: 12, loss: 0, minRtt: 9, maxRtt: 20, ts: 1 },
  'traffic:history': { ifName: '__probe__', points: [{ ts: 1, rx_mbps: 1, tx_mbps: 1 }] },
  'conn:update': { ts: 1, total: 0, protoCounts: { tcp: 0, udp: 0, icmp: 0, other: 0 }, topSources: [], topDestinations: [] },
  // NOT `{}` and not undefined: the live handler dereferences `data` unguarded,
  // and an EMPTY interface list takes the early return before the card writes
  // anything - which this gate would then report as a handler that touched no
  // element. One real port is the smallest payload that exercises the card.
  'ifstatus:update': { interfaces: [{ name: 'ether1', type: 'ether', running: true, disabled: false, ips: [] }] },
  'ifstatus:names': { interfaces: [{ name: 'ether1', type: 'ether', running: true, disabled: false }] },
  // One uplink, the smallest payload the card writes from.
  'wan:update': { ts: 1, pollMs: 1000, ratesAvailable: true, activeDefaultWan: 'ether1', publicIp: '',
    detectionEnabled: true, available: true, denied: false, uplinkSource: 'detect', manualNames: [], interfaces: [],
    wans: [{ name: 'ether1', type: 'ether', isTunnel: false, state: 'internet', manual: false, since: '', running: true,
      address: '', isPublic: null, gateway: '', routeDistance: '1', routeActive: true, hasDefaultRoute: true,
      rxMbps: 1, txMbps: 1, rxBytes: null, txBytes: null, dhcp: null }] },
  // One app, the smallest hour the card draws a row from.
  'apps:update': { ts: 2, from: 1, to: 2, rxBytes: 2000, txBytes: 1000, unnamedBytes: 0, dnsNames: 0, dnsAt: 0,
    devices: {}, apps: [{ id: 'zoom', name: 'Zoom', category: 'conferencing', color: '#0b5cff', logo: 'mask', dark: false,
      rxBytes: 2000, txBytes: 1000, totalBytes: 3000, share: 100, devices: 1, via: 'name', spark: [], top: '' }] },
  'secscore:state': { routerId: '', has: true, score: 72, issues: 3, critical: 0, high: 1, medium: 2, low: 0,
    passed: 30, checks: 46, scannedAt: 1, running: false, done: 0, total: 37, code: '', message: '' },
  'dnsrouting:state': { routerId: '', list: 'to_vpn', feeding: 2, entries: 3, ok: true, why: '', error: '', ts: 1,
    withheld: [], rules: [{ id: '*1', chain: 'prerouting', mark: 'vpn', packets: '7', disabled: false, comment: '' }],
    routes: [{ table: 'vpn', dst: '0.0.0.0/0', gateway: 'wg0', active: true }] },
};
for (const [m, entry] of Object.entries(CARDS)) {
  const event = cardEvent(entry);
  const cb = allOf(event);
  if (!cb) {
    problems.push('nothing subscribes ' + event + ' - ' + m + ' is a renderer nothing calls');
    continue;
  }
  touched.clear();
  try {
    for (const pre of cardPrelude(entry)) {
      const preCb = allOf(pre);
      if (!preCb) { problems.push('nothing subscribes ' + pre + ', the prelude for ' + event); continue; }
      preCb(PROBE[pre]);
      drainFrames();
    }
    touched.clear(); // the prelude's own writes do not count as the probe's
    cb(PROBE[event]);
    drainFrames();
  } catch (e) {
    problems.push(event + ' handler threw on a minimal payload: ' + e.message);
    continue;
  }
  if (!touched.size) {
    problems.push(event + ' is subscribed but its handler wrote to no element - ' +
      'the payload is being swallowed');
  }
}

for (const event of subscribed.keys()) {
  // LIFECYCLE, asserted separately below. `disconnect` joined 2026-09-13: the
  // card-room relay forgets its once-per-connection record on it, and the
  // 'A CARD ROOM IS SUBSCRIBED ONCE PER CONNECTION' case drives that handler.
  if (event === 'connect' || event === 'disconnect') continue;
  if (EXTRA_EVENTS[event]) continue;
  if (!Object.values(CARDS).flatMap(cardEvents).includes(event)) {
    problems.push('the port subscribes ' + event + ', which is not in the card table');
  }
}

// ── the grid's room events reach the SOCKET ────────────────────────────────
//
// The grid dispatches `dashcard:room:focus`/`blur` on the document and something
// must turn those into `dashcard:focus`/`blur` on the wire. Checked by
// DISPATCHING, not by matching source: two mutations that removed the relay
// survived a regex over the TypeScript, because the strings it looked for were
// still present in code nothing calls.
{
  for (const [dispatched, expected] of [
    ['dashcard:room:focus', 'dashcard:focus'],
    ['dashcard:room:blur', 'dashcard:blur'],
  ]) {
    emitted.length = 0;
    const handler = docEvents.find((e) => e.type === dispatched);
    if (!handler) {
      problems.push('nothing listens for ' + dispatched + ' - every room the grid computes ' +
        'reaches nobody');
      continue;
    }
    handler.fn({ type: dispatched, detail: 'firewall' });
    const got = emitted.find((x) => x[0] === expected);
    if (!got) {
      problems.push(dispatched + ' did not reach the socket as ' + expected +
        ' (emitted: ' + JSON.stringify(emitted) + ')');
    } else if (got[1] !== 'firewall') {
      problems.push(expected + ' carried ' + JSON.stringify(got[1]) + ', not the room name');
    }
    // A non-string detail must be ignored rather than emitted: the room name
    // becomes part of a room key on the server.
    emitted.length = 0;
    handler.fn({ type: dispatched, detail: { not: 'a string' } });
    if (emitted.length) {
      problems.push(dispatched + ' relayed a non-string detail: ' + JSON.stringify(emitted));
    }
  }
}

// ── A CARD ROOM IS SUBSCRIBED ONCE PER CONNECTION ──────────────────────────
//
// The grid re-syncs its rooms on first paint, on every connect and when the
// dashboard becomes active, and the server replays each card's latest payload
// on every `dashcard:focus` - so a page load sent each subscription three times
// and received three replays. The server already remembers the subscriptions
// for the connection and re-joins them on a router select, so one send per
// connection is all it needs; a disconnect starts a new connection.
{
  const focus = docEvents.find((e) => e.type === 'dashcard:room:focus');
  const blur = docEvents.find((e) => e.type === 'dashcard:room:blur');
  const sends = () => emitted.filter((x) => x[0] === 'dashcard:focus' && x[1] === 'ping').length;
  if (!focus || !blur) {
    problems.push('the room relay is missing, so the once-per-connection rule reads nothing');
  } else {
    emitted.length = 0;
    focus.fn({ type: 'dashcard:room:focus', detail: 'ping' });
    focus.fn({ type: 'dashcard:room:focus', detail: 'ping' });
    if (sends() !== 1) {
      problems.push('a card room focused twice on one connection was sent ' + sends() + ' times, want 1');
    }
    const disconnect = allOf('disconnect');
    if (!disconnect) {
      problems.push('nothing clears the sent rooms on disconnect, so a reconnect would never re-subscribe');
    } else {
      disconnect(null);
      focus.fn({ type: 'dashcard:room:focus', detail: 'ping' });
      if (sends() !== 2) {
        problems.push('after a disconnect the room was not sent again (' + sends() + ' sends, want 2)');
      }
    }
    blur.fn({ type: 'dashcard:room:blur', detail: 'ping' });
    focus.fn({ type: 'dashcard:room:focus', detail: 'ping' });
    if (sends() !== 3) {
      problems.push('a room blurred and focused again was not re-sent (' + sends() + ' sends, want 3)');
    }
  }
}

// ── the System card's two non-payload signals ──────────────────────────────
if (!subscribed.has('connect')) {
  problems.push('nothing re-arms the System card meta line on connect - a reconnect to a ' +
    'different board would keep the old board name under the new gauges');
}
// The chart freezes on visibilitychange ONLY, NOT on window blur. It used to
// bind blur too, as the live app did, but a window that loses focus while still
// on screen keeps painting: there was no catch-up to hide, so the hide blanked
// the Traffic chart until the next sample every time the operator clicked into
// another application. Re-aimed deliberately from "a blur handler must exist".
if (winEvents.some((e) => e.type === 'blur')) {
  problems.push('a window blur handler is back: the traffic chart blanks whenever the ' +
    'browser loses focus while still on screen, until the next sample fades it in');
}
if (!docEvents.some((e) => e.type === 'visibilitychange')) {
  problems.push('no visibilitychange handler - a tab that was hidden holds its last payload ' +
    'pending and would never render it');
}
// And the router-switch half, which lives in main.ts because that is where the
// switch happens. Source-level on purpose: booting main.ts needs the whole page.
// ── main.ts's two calls, checked against the AST rather than the text ───────
//
// These pin that a CONNECTION EXISTS, which is structural by nature: booting
// main.ts needs the whole page, so there is no cheap way to observe the effect.
// That is a different thing from pinning a behaviour's MECHANISM - the live repo
// passed back a case where a green test asserted `lastTalkers=null;` appeared in
// its source, proving an old fix's implementation rather than its effect, and
// failing on a change no user could see.
//
// The distinction is worth keeping, and so is not being fragile about it. This
// used to be `/switchRouter[\s\S]{0,400}?resetSysMeta\(\)/` - a regex that
// would break on a reformat, a longer comment, or a reordered body, none of
// which change what is wired. Parsing asks the actual question: does the body of
// `switchRouter` contain a call to `resetSysMeta`?
{
  const mainPath = path.join(ROOT, 'web', 'src', 'main.ts');
  const sf = parseSource(mainPath, fs.readFileSync(mainPath, 'utf8'));

  const callsIn = (node) => {
    const out = new Set();
    const walk = (n) => {
      if (is.isCallExpression(n) && is.isIdentifier(n.expression)) out.add(n.expression.text);
      n.forEachChild(walk);
    };
    walk(node);
    return out;
  };

  let switchRouterBody = null;
  const findFn = (n) => {
    if (is.isFunctionDeclaration(n) && n.name && n.name.text === 'switchRouter') switchRouterBody = n;
    n.forEachChild(findFn);
  };
  findFn(sf);

  if (!switchRouterBody) {
    problems.push('main.ts has no switchRouter function - this check no longer knows what to ask');
  } else {
    if (!callsIn(switchRouterBody).has('resetSysMeta')) {
      problems.push('switchRouter does not call resetSysMeta - the new router would show the ' +
        'PREVIOUS board name, version and CPU count under its own gauges');
    }
    // The pages that accumulate per router (review loop): without these, B's
    // ether1 sparkline drew A's history and a generated table showed A's rows.
    for (const fn of ['resetInterfacesPage', 'resetVlansPage', 'resetAreaPages']) {
      if (!callsIn(switchRouterBody).has(fn)) {
        problems.push('switchRouter does not call ' + fn + ' - that page keeps the previous ' +
          "router's data under the new router's name");
      }
    }
  }
  if (!callsIn(sf).has('initDashboard')) {
    problems.push('main.ts never calls initDashboard - nothing is wired at boot');
  }
  // A payload that arrives while the tab is hidden is dropped by every page's
  // visibility guard; refocusOnReturn asks for it again (review loop).
  if (!callsIn(sf).has('refocusOnReturn')) {
    problems.push('main.ts never calls refocusOnReturn - a page stays stale after its tab returns');
  }
  // perms:changed was subscribed twice, refreshing the caps twice per nudge.
  const permsSubs = (fs.readFileSync(mainPath, 'utf8').match(/socket\.on\('perms:changed'/g) || []).length;
  if (permsSubs !== 1) {
    problems.push('main.ts subscribes to perms:changed ' + permsSubs + ' times, want 1');
  }
}

// ── the visibilitychange handler brings the traffic chart back to now ───────
//
// Structural, for the same reason as the main.ts checks above: this is the one
// place a returning tab reaches `resumeTrafficChart`, whose behaviour
// `traffic-resume.test.ts` drives directly. Without the call the chart comes
// back on the axis it was left on, and no behavioural test can see the wiring.
{
  const dashPath = path.join(ROOT, 'web', 'src', 'pages', 'dashboard.ts');
  const sf = parseSource(dashPath, fs.readFileSync(dashPath, 'utf8'));
  let handler = null;
  const find = (n) => {
    if (is.isCallExpression(n) && is.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'addEventListener' && n.arguments.length >= 2 &&
        is.isStringLiteral(n.arguments[0]) && n.arguments[0].text === 'visibilitychange') {
      handler = n.arguments[1];
    }
    n.forEachChild(find);
  };
  find(sf);
  const calls = new Set();
  const walk = (n) => {
    if (is.isCallExpression(n) && is.isIdentifier(n.expression)) calls.add(n.expression.text);
    n.forEachChild(walk);
  };
  if (handler) walk(handler);
  if (!handler) {
    problems.push('dashboard.ts has no visibilitychange listener this check can find');
  } else if (!calls.has('resumeTrafficChart')) {
    problems.push('the visibilitychange handler does not call resumeTrafficChart: a returning ' +
      'tab shows the traffic chart on the axis it was left on');
  }
}

if (problems.length) {
  console.error('dashboard-wiring-check: %d problem(s)\n', problems.length);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('dashboard-wiring-check: %d cards wired and rendering, %d modules accounted for',
  Object.keys(CARDS).length, modules.length);
