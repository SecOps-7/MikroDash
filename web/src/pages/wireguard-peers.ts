// The WireGuard page's Peers tab - a hand-built panel on a generated area.
//
// ── WHY THIS IS NOT A GENERATED TABLE ───────────────────────────────────────
//
// Every other tab on a generated page is a `Table` in `internal/areas`, filled
// by the shared `areas` collector. That collector reads a menu plainly once a
// minute and keeps no previous sample, which makes two of this tab's three most
// useful columns impossible:
//
//   - transfer RATES need two readings and a clock. The areas collector has
//     one reading, so a rate is not merely missing but unrepresentable.
//   - "active / stale / never" is a word DERIVED from the age of
//     `last-handshake` by `PeerState` in internal/collect/vpn.go. No router
//     returns it, and `Pills` maps a COLUMN to a kind - it cannot grade a
//     duration.
//
// A generated table would render `1m33s` in grey beside `8224731432`, which is
// the opposite of a status indicator.
//
// ── WHAT IT COSTS THE ROUTER: NOTHING ───────────────────────────────────────
//
// This panel renders `vpn:update`, the payload the dashboard's WireGuard card
// and the VPN alert rules already pay for. `page-wireguard` is in `vpnRooms`
// (internal/collect/rooms.go), so opening this tab joins a room the collector
// already emits to. No second read, no second menu, no second cadence.
//
// ── AND WHY IT OWNS THE HEADER BADGE ────────────────────────────────────────
//
// `area.ts` stops updating the count pill while a panel is up, because the
// number it would write is the Interfaces row count. So the panel writes the
// peer count itself while it is shown, and `render` in area.ts takes the badge
// back on the way to a table tab.

import { copyText, el, esc, fmtBytes, pill, renderSortHeader, resRow, sortRows } from '../dom';
import type { SortState } from '../dom';
import type { Socket } from '../socket';
import type { Tunnel } from '../gen/payloads';
import { onLangChange, t } from '../i18n';
import { mountAdds, mountRows } from '../resource';
import { openAreaPanel, registerAreaPanel } from './area';

/**
 * A RouterOS last-handshake duration in seconds.
 *
 * Lifted from the VPN page, whose peer grid this tab replaces, and with its
 * reasoning: `total` is returned rather than `total || Infinity`, because a peer
 * that has just completed a handshake reports `0s` and the falsy fallback turned
 * a freshly connected peer into the stalest possible one.
 */
function hsToSecs(s: string): number {
  if (!s || s === 'never') return Infinity;
  let total = 0;
  const re = /(\d+)([wdhms])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const n = parseInt(m[1] as string, 10);
    if (m[2] === 'w') total += n * 604800;
    else if (m[2] === 'd') total += n * 86400;
    else if (m[2] === 'h') total += n * 3600;
    else if (m[2] === 'm') total += n * 60;
    else total += n;
  }
  return total;
}

/**
 * The handshake badge, graded by age.
 *
 * WireGuard re-keys about every three minutes while a peer passes traffic, so
 * the age of the last handshake is the only real evidence a tunnel is up. Under
 * 3 minutes is fine, under 10 a warning, older is stale - and a peer that has
 * NEVER handshaken is its own state, because "was never used" and "went away"
 * are different problems with different fixes.
 */
function hsBadge(handshake: string, state: string): string {
  if (state === 'never' || !handshake || handshake === 'never') {
    return pill(t('pages.wireguard.neverConnected'), 'muted');
  }
  const secs = hsToSecs(handshake);
  const tone = secs < 180 ? 'ok' : secs < 600 ? 'warn' : 'err';
  return '<span class="pill pill-dot pill-' + tone + '">' + esc(handshake) + '</span>';
}

/**
 * Peers whose allowed addresses collide, by public key.
 *
 * ── THE QUIETEST WAY TO BREAK A WIREGUARD SETUP ─────────────────────────────
 *
 * WireGuard routes by longest prefix across ALL peers on an interface, so two
 * peers claiming the same address means traffic for it reaches whichever the
 * kernel matched - permanently, and with no error anywhere. The router does not
 * refuse the configuration and RouterOS's own interface says nothing.
 *
 * Only the SAME PREFIX is reported, per interface. A genuine overlap between
 * different prefixes (10.0.0.0/24 against 10.0.0.5/32) is frequently deliberate
 * - a site router plus a host route through it - so flagging those would train
 * the operator to ignore the warning, which is worse than having none.
 *
 * "The same prefix" is compared as a prefix, not as text (`prefixKey`). An IPv6
 * address has many spellings - `fd00::2/128`, `FD00:0::2/128`, `fd00::2` - and
 * WireGuard masks every allowed address to its network, so `10.0.0.5/24` and
 * `10.0.0.0/24` are one route too. Compared as strings, each of those pairs was
 * a clash the warning missed.
 */
export function overlappingPeers(rows: readonly Tunnel[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const t of rows) {
    for (const a of String(t.allowedIp || '').split(',')) {
      const addr = a.trim();
      if (!addr) continue;
      const key = (t.interface || '') + '|' + prefixKey(addr);
      const keys = seen.get(key) || [];
      keys.push(t.publicKey);
      seen.set(key, keys);
    }
  }
  const out = new Set<string>();
  for (const keys of seen.values()) {
    if (keys.length > 1) keys.forEach((k) => out.add(k));
  }
  return out;
}

/** The bytes of a dotted IPv4 address, or null. */
function v4Bytes(s: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return null;
  const b = s.split('.').map(Number);
  return b.every((n) => n <= 255) ? b : null;
}

/** The sixteen bytes of an IPv6 address, `::` and a dotted IPv4 tail included, or null. */
function v6Bytes(s: string): number[] | null {
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (h: string | undefined): number[] | null => {
    if (!h) return [];
    const out: number[] = [];
    const parts = h.split(':');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i] as string;
      if (i === parts.length - 1 && p.includes('.')) {
        const v4 = v4Bytes(p);
        if (!v4) return null;
        out.push(v4[0]! * 256 + v4[1]!, v4[2]! * 256 + v4[3]!);
      } else if (/^[0-9a-f]{1,4}$/i.test(p)) {
        out.push(parseInt(p, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = groups(halves[0]);
  const tail = groups(halves[1]);
  if (!head || !tail) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...new Array(halves.length === 2 ? fill : 0).fill(0), ...tail];
  return all.flatMap((g) => [g >> 8, g & 255]);
}

/**
 * One allowed address as the prefix it routes: the family, the network bytes
 * with the host bits cleared, and the length (a bare address is a host route).
 * Text that is not an address comes back as itself, lower-cased, so it is still
 * compared, only less cleverly.
 */
function prefixKey(text: string): string {
  const [addr = '', len, extra] = text.trim().split('/');
  const bytes = extra === undefined ? (v4Bytes(addr) || v6Bytes(addr)) : null;
  if (!bytes) return text.trim().toLowerCase();
  const bits = bytes.length * 8;
  const n = len === undefined ? bits : /^\d{1,3}$/.test(len) ? Number(len) : NaN;
  if (!(n >= 0 && n <= bits)) return text.trim().toLowerCase();
  const net = bytes.map((b, i) => {
    const keep = Math.max(0, Math.min(8, n - i * 8));
    return b & ((0xff << (8 - keep)) & 0xff);
  });
  return (bytes.length === 4 ? 'v4 ' : 'v6 ') + net.join('.') + '/' + n;
}

const COLS = [
  { key: 'name', label: () => t('pages.wireguard.peer') },
  { key: 'interface', label: () => t('common.interface') },
  { key: 'state', label: () => t('common.status') },
  { key: 'lastHandshake', label: () => t('pages.wireguard.handshake') },
  { key: 'allowedIp', label: () => t('pages.wireguard.allowedAddresses') },
  { key: 'endpoint', label: () => t('pages.wireguard.endpoint') },
  { key: 'keepalive', label: () => t('pages.wireguard.keepalive') },
  { key: '', label: () => 'Rx / Tx', style: 'text-align:right' },
  // NOT SORTABLE, and not a field: the Config button. A viewer who may not
  // reveal a configuration still sees it - the server refuses and audits the
  // attempt, and hiding a button is not an access control. See
  // internal/server/wireguard.go.
  { key: '', label: () => '', style: 'text-align:right' },
];

const sort: SortState = { col: 'name', dir: 'asc' };

export function initWireguardPeers(socket: Socket): void {
  let host: HTMLElement | null = null;
  let shown = false;
  let last: Tunnel[] = [];
  let routerId = '';

  // ── THE CONFIG DIALOG HOLDS A CREDENTIAL, SO IT IS WIPED, NOT HIDDEN ─────
  //
  // A peer's configuration contains its PRIVATE KEY. It is fetched over HTTP
  // rather than the socket - see internal/server/wireguard.go for why - and it
  // lives only in these nodes, so closing the dialog empties them rather than
  // setting `hidden`. A router switch and a page change do the same: a key left
  // in the DOM outlives the moment the operator meant to reveal it.
  function wipeConfig(): void {
    const pre = el('wgConfText');
    if (pre) pre.textContent = '';
    const qr = el('wgConfQR');
    if (qr) qr.innerHTML = '';
    const note = el('wgConfNote');
    if (note) note.textContent = '';
    const modal = el('wgConfModal');
    if (modal) modal.hidden = true;
  }

  async function showConfig(publicKey: string): Promise<void> {
    const modal = el('wgConfModal');
    const pre = el('wgConfText');
    const qr = el('wgConfQR');
    const note = el('wgConfNote');
    const title = el('wgConfTitle');
    if (!modal || !pre || !qr || !note) return;
    wipeConfig();
    modal.hidden = false;
    if (note) note.textContent = t('pages.wireguard.asking');

    const q = '?routerId=' + encodeURIComponent(routerId) +
      '&publicKey=' + encodeURIComponent(publicKey);
    try {
      const res = await fetch('/api/wireguard/peer-config' + q, { credentials: 'same-origin' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        note.textContent = (body && body.error) ? String(body.error)
          : t('pages.wireguard.noConfig');
        return;
      }
      if (title) title.textContent = t('pages.wireguard.clientConfigPeer', { peer: String(body.peer || '') });
      // THE CONFIG IS TEXT, so it goes in as text. `textContent`, never
      // `innerHTML`: it is the operator's own router data and it is not markup.
      pre.textContent = String(body.config || '');
      // THE QR IS MARKUP, and it is safe to be: `Matrix.SVG` builds it from the
      // module grid alone and a test pins its output to <svg>, <rect> and
      // integers. None of the payload can reach it.
      qr.innerHTML = String(body.qr || '');
      note.textContent = String(body.note || '');
      const dl = el<HTMLAnchorElement>('wgConfDownload');
      if (dl) dl.href = '/api/wireguard/peer-config' + q + '&download=1';
    } catch {
      note.textContent = t('pages.wireguard.noServer');
    }
  }

  function draw(): void {
    // NOT DRAWN WHILE HIDDEN. `vpn:update` arrives every few seconds whether or
    // not this tab is up, and rebuilding a table nobody is looking at is work
    // charged to every viewer of every other tab on this page.
    if (!shown || !host) return;

    const badge = el('areaBadge-wireguard');
    if (badge) {
      badge.textContent = String(last.length);
      badge.className = 'card-badge' + (last.length ? ' active-blue' : '');
    }

    const body = el('wgPeerRows');
    if (!body) return;
    if (!last.length) {
      body.innerHTML = '<tr><td colspan="' + COLS.length +
        '"><div class="empty-state">' + esc(t('pages.wireguard.noPeers')) + '</div></td></tr>';
      return;
    }

    const clashing = overlappingPeers(last);
    const rows = sortRows(last, sort.col, sort.dir);
    body.innerHTML = rows.map((peer) => {
      const rxR = peer.rxRate || 0;
      const txR = peer.txRate || 0;
      const rate = (rxR > 0 || txR > 0)
        ? '<span style="color:var(--accent-rx)">↓ ' + esc(fmtBytes(Math.round(rxR))) + '/s</span> ' +
          '<span style="color:var(--accent-tx)">↑ ' + esc(fmtBytes(Math.round(txR))) + '/s</span>'
        : '<span style="color:var(--accent-rx)">↓ ' + esc(fmtBytes(peer.rx || 0)) + '</span> ' +
          '<span style="color:var(--accent-tx)">↑ ' + esc(fmtBytes(peer.tx || 0)) + '</span>';
      const config = '<button class="sbtn sbtn-outline is-sm" data-wg-config="' + esc(peer.publicKey) +
        '" title="' + esc(t('pages.wireguard.showConfigTitle')) + '">' + esc(t('pages.wireguard.config')) + '</button>';
      const flags =
        (peer.disabled ? pill('disabled', 'warn') + ' ' : '') +
        (peer.responder ? pill('responder', 'rx') + ' ' : '') +
        (clashing.has(peer.publicKey)
          ? '<span class="pill pill-err" title="' + esc(t('pages.wireguard.overlapTitle')) + '">' + esc(t('pages.wireguard.overlap')) + '</span>'
          : '');
      return '<tr' + resRow(peer.id, peer.publicKey, 'wgPeer') + '>' +
        '<td style="font-weight:600">' + esc(peer.name || '-') + '</td>' +
        '<td>' + esc(peer.interface || '-') + '</td>' +
        '<td>' + hsBadge(peer.lastHandshake, peer.state) + '</td>' +
        '<td>' + esc(peer.lastHandshake || '-') + '</td>' +
        '<td>' + esc(peer.allowedIp || '-') +
          (flags ? ' ' + flags : '') + '</td>' +
        '<td>' + esc(peer.endpoint || '-') + '</td>' +
        '<td>' + esc(peer.keepalive || '-') + '</td>' +
        '<td style="text-align:right">' + rate + '</td>' +
        '<td style="text-align:right">' + config + '</td>' +
        '</tr>';
    }).join('');
  }

  function markup(): string {
    return '<div class="hdr-actions" style="justify-content:flex-end;margin-bottom:.5rem">' +
        '<span data-res-add="wgPeer"></span>' +
      '</div>' +
      '<div class="table-responsive">' +
        '<table class="table rt-table">' +
          '<thead><tr id="wgPeerHead"></tr></thead>' +
          '<tbody id="wgPeerRows" data-res-rows="wgPeer"></tbody>' +
        '</table>' +
      '</div>' +
      '<div class="apps-modal" id="wgConfModal" hidden>' +
        '<div class="apps-modal-card" style="width:min(720px,94vw)">' +
          '<h3 class="card-title" id="wgConfTitle">' + esc(t('pages.wireguard.clientConfig')) + '</h3>' +
          '<p style="font-size:.78rem;color:var(--accent-err);margin:.3rem 0 .6rem">' +
            esc(t('pages.wireguard.privateKeyWarning')) +
          '</p>' +
          '<div style="display:flex;gap:1rem;flex-wrap:wrap;align-items:flex-start">' +
            '<div id="wgConfQR" style="width:min(240px,60vw)"></div>' +
            '<pre id="wgConfText" style="flex:1;min-width:16rem;font-size:.72rem;' +
              'white-space:pre-wrap;word-break:break-all;margin:0"></pre>' +
          '</div>' +
          '<p id="wgConfNote" style="font-size:.75rem;color:var(--text-muted);margin:.6rem 0 0"></p>' +
          '<div class="hdr-actions" style="justify-content:flex-end;gap:.4rem;margin-top:.8rem">' +
            '<button class="sbtn sbtn-outline" data-wg-copy>' + esc(t('common.copy')) + '</button>' +
            '<a class="sbtn sbtn-primary" id="wgConfDownload" download>' + esc(t('pages.wireguard.download')) + '</a>' +
            '<button class="sbtn sbtn-outline" data-wg-close>' + esc(t('common.close')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function layout(h: HTMLElement): void {
    h.innerHTML = markup();
    renderSortHeader('wgPeerHead', COLS, sort, draw);

    h.addEventListener('click', (e) => {
      const t = (e as unknown as { target: HTMLElement | null }).target;
      if (!t || !t.closest) return;
      const open = t.closest('[data-wg-config]') as HTMLElement | null;
      if (open) {
        // ── STOPPED HERE, OR THE ROW OPENS ITS EDIT FORM TOO ──────────────
        //
        // `mountRows` delegates from `document`, and this button lives inside a
        // row carrying `data-id`, so without this the click reaches both: the
        // configuration dialog opens ON TOP of an edit form nobody asked for.
        // Seen in the browser, not by any test - the DOM shim has no document
        // level row handler to collide with.
        (e as unknown as { stopPropagation: () => void }).stopPropagation();
        void showConfig(open.getAttribute('data-wg-config') || '');
        return;
      }
      if (t.closest('[data-wg-close]') || t === el('wgConfModal')) {
        wipeConfig();
        return;
      }
      if (t.closest('[data-wg-copy]')) {
        const pre = el('wgConfText');
        const text = pre ? pre.textContent || '' : '';
        // Guarded, so it never threw - but on an insecure origin it copied
        // NOTHING and said nothing, which for a client configuration means an
        // operator pastes an empty file and wonders why the tunnel is down.
        if (text) copyText(text);
      }
    });
    // THE ADD SLOT IS NEW MARKUP, so the resource engine has to be told: it
    // binds slots on mount and on this event, which is how every generated
    // area's tab switch does it (area.ts syncAddSlot).
    document.dispatchEvent(new CustomEvent('mikrodash:resmount'));
  }

  socket.on('vpn:update', (d) => {
    last = (d.tunnels || []).filter((t) => t.type === 'WireGuard');
    draw();
  });

  socket.on('router:switched', (d) => {
    routerId = d.activeId;
    last = [];
    // THE KEY GOES WITH THE ROUTER. A configuration left on screen after a
    // switch belongs to a device the operator is no longer looking at.
    wipeConfig();
    draw();
  });

  document.addEventListener('mikrodash:pagechange', () => { wipeConfig(); });

  // The tab's markup is built once, so a language change builds it again. A
  // configuration dialog left open is closed (and wiped) rather than half-translated.
  onLangChange(() => {
    if (!host) return;
    wipeConfig();
    host.innerHTML = markup();
    renderSortHeader('wgPeerHead', COLS, sort, draw);
    document.dispatchEvent(new CustomEvent('mikrodash:resmount'));
    draw();
  });

  // ── AN APPROVED ASSISTANT ACTION OPENS THE DIALOG, NOT THE MODEL ─────────
  //
  // `wireguard_show_config` sends this operator the peer's PUBLIC key and
  // nothing else. The page and the Peers tab come up, and the dialog fetches
  // the configuration over its own audited route, so the private key reaches
  // this browser exactly as the Config button would bring it, and never the
  // conversation. Navigating first: the page change wipes the dialog.
  socket.on('wireguard:showconfig', (d) => {
    document.dispatchEvent(new CustomEvent('mikrodash:navigate', { detail: 'wireguard' }));
    if (!openAreaPanel('wireguard', 'peers')) return;
    void showConfig(d.publicKey);
  });

  registerAreaPanel('wireguard', 'peers', {
    show(h: HTMLElement) {
      if (host !== h) {
        host = h;
        layout(h);
      }
      shown = true;
      draw();
    },
    hide() {
      shown = false;
      wipeConfig();
    },
  });

  mountAdds(socket);
  mountRows(socket);
}
