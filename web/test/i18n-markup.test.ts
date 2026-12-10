/**
 * NO NEW ENGLISH GOES UNMARKED, AND THE UNCONVERTED ARE A LEDGER.
 *
 * Converting every page to t() and data-i18n is a long migration. These gates
 * keep it honest while it runs:
 *
 *   - a template or module NOT in PENDING has no raw English, so a converted
 *     file cannot regress;
 *   - PENDING is exact, in both directions: an unconverted file that is not
 *     listed fails, and a listed file that is already clean fails, so the list
 *     is always the work that is left and never a list of excuses.
 *
 * Each conversion task deletes its own entries. When PENDING is empty the
 * migration is done, and the list is removed.
 *
 * `rawEnglish` is the one definition of "raw English". It reads web/src only:
 * this file quotes English on purpose and must not scan itself (see i18n-scan.ts).
 *
 * KNOWN BLIND SPOTS (the scanner is a lexer, not a parser; all are English a
 * later reading has to catch by eye):
 *   - a literal that reaches the DOM by a path with no recognisable sink:
 *     `label: 'Foo'` in a table that a renderer later prints, `x ?? 'Foo'`
 *     fallbacks, a literal returned from a helper;
 *   - text inside an inline <svg> <text>, which is not skipped but rarely holds words;
 *   - a literal split over a conditional inside parentheses of a sink's RHS
 *     (only the depth-0 literals of an assignment are read);
 *   - `alt=` attributes (the gate reads title, placeholder and aria-label only).
 */
import test from 'node:test';
import assert from 'node:assert';
import { lex, read, srcHtml, srcTs, type Str } from './i18n-scan.ts';

// ── Text that needs no translation ───────────────────────────────────────────
// Whole words. Brand and product names, units, and the RouterOS acronyms the
// app never translates. Anything else with a letter in it is English.
const UNTRANSLATED: ReadonlySet<string> = new Set([
  // brands and products
  // ("Mikro" and "Dash" are the logo's two halves, set apart so the second takes the accent colour.)
  'MikroDash', 'Mikro', 'Dash', 'MikroTik', 'RouterOS', 'SwOS', 'WinBox', 'WireGuard', 'CHR',
  // units
  'bps', 'Kbps', 'Mbps', 'Gbps', 'kbps', 'pps', 'ms', 'B', 'KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB',
  'dBm', 'dB', 'Hz', 'kHz', 'MHz', 'GHz', 'V', 'W', 'mA', 'RPM',
  // RouterOS acronyms and protocol names
  'VLAN', 'DNS', 'DHCP', 'NAT', 'IP', 'IPv4', 'IPv6', 'OSPF', 'BGP', 'CAPsMAN', 'SNMP', 'NTP', 'PPPoE', 'IPsec', 'OpenVPN',
  'DoH', 'ECMP', 'TCP', 'UDP', 'ICMP',
]);

/** A token that is an address or an id, by its shape and nothing looser: a URI
 *  (tgram://x/y), an e-mail address, a lower-case host name (smtp.example.com), a
 *  snake_case id, or a letters-then-digits id (ether1). A slash or a colon between
 *  two words (Enable/Disable, Yes/No, Name:Value) is prose and is NOT exempt, and
 *  neither is a full stop that ends a sentence. */
const IDENTIFIER = /^[a-z][\w+.-]*:\/\/\S+$|^[^\s@]+@[^\s@]+\.[a-z]+$|^[a-z0-9-]+(\.[a-z0-9-]+)+$|^[a-z0-9]+(_[a-z0-9]+)+$|^[a-z]+\d+$|^(X+-)*X+$/i;

/** Account names the app shows as examples and defaults. They are identifiers only
 *  where they are typed or quoted: in an input's placeholder or value, or inside
 *  <code> or an element marked translate="no". In running text "admin" is a word like any other, so this set is NOT
 *  part of UNTRANSLATED. */
const ACCOUNT_NAMES: ReadonlySet<string> = new Set(['mikrodash', 'admin', 'noc', 'readonly']);

/** The words of a shell command shown for copying (`docker compose logs mikrodash`).
 *  Like ACCOUNT_NAMES they are literal only inside <code> or translate="no": in
 *  running text "logs" is a word like any other. */
const COMMAND_WORDS: ReadonlySet<string> = new Set(['docker', 'compose', 'logs']);

/** True when the text has no word that is English: only symbols, numbers,
 *  single letters and listed names. `literal` is true for a placeholder, a value
 *  or <code>/translate="no" content, where ACCOUNT_NAMES are identifiers too. */
function isUntranslated(text: string, literal = false): boolean {
  if (!/\p{L}/u.test(text)) return true;
  return text.split(/\s+/).every((token) => IDENTIFIER.test(token) || token.split(/[/,:;|()[\]{}<>"'`+=*&#@!?\\-]+/).every((w) => {
    const word = w.replace(/^[.\d]+|[.\d]+$/g, '');
    // One letter is a symbol, not a word ("x", "A", a column letter).
    return (word.match(/\p{L}/gu) ?? []).length < 2 || UNTRANSLATED.has(word) || (literal && (ACCOUNT_NAMES.has(word) || COMMAND_WORDS.has(word)));
  }));
}

// ── Templates ────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? ' ';
  });
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const ATTRS_OF_TEXT = ['title', 'placeholder', 'aria-label'];

// Comments and script/style bodies, then tags (attribute values may hold '>').
const HTML_TOKEN = /<!--[\s\S]*?-->|<![a-zA-Z][^>]*>|<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1\s*>|<(\/)?([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/)?>/g;
const ATTR = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function attrsOf(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of raw.matchAll(ATTR)) out.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

/** The English in a template: text nodes outside any data-i18n element, and
 *  title, placeholder and aria-label values not named by the tag's data-i18n-attr. */
function htmlEnglish(src: string): string[] {
  const found: string[] = [];
  const stack: { tag: string; marked: boolean; literal: boolean }[] = [];
  const text = (raw: string) => {
    if (stack.some((s) => s.marked)) return;
    const t = decode(raw).replace(/\s+/g, ' ').trim();
    if (!isUntranslated(t, stack.some((s) => s.literal))) found.push(t);
  };
  let last = 0;
  for (const m of src.matchAll(HTML_TOKEN)) {
    text(src.slice(last, m.index));
    last = m.index! + m[0].length;
    const tag = m[3]?.toLowerCase();
    if (!tag) continue; // a comment, script or style
    if (m[2]) { // closing tag: pop to its opener
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const attrs = attrsOf(m[4]);
    const byAttr = new Set((attrs.get('data-i18n-attr') ?? '').split(';').map((p) => p.split(':')[0].trim()));
    if (!stack.some((s) => s.marked)) {
      for (const a of ATTRS_OF_TEXT) {
        const v = attrs.get(a);
        if (v !== undefined && !byAttr.has(a) && !isUntranslated(decode(v), a === 'placeholder')) found.push(`${a}="${decode(v).trim()}"`);
      }
    }
    if (!m[5] && !VOID.has(tag)) stack.push({ tag, marked: attrs.has('data-i18n'), literal: tag === 'code' || attrs.get('translate') === 'no' });
  }
  text(src.slice(last));
  return found;
}

// ── Modules ──────────────────────────────────────────────────────────────────

/** Strings a call hands to the user: a dialog's title and message, an error line. */
const SINKS = ['toast', 'confirmDialog', 'confirmAction', 'askText', 'notice', 'showCopyable', 'showError', 'showErr'];
const SINK_CALL = new RegExp(`(?<![\\w.$])(?:${SINKS.join('|')})\\(`, 'g');
const ASSIGN = /\.(?:textContent|innerText|title|placeholder)\s*=(?!=)\s*/g;

const T_STRIP = /(?<![\w.$])(?:t|tGo)\(/;

/** A literal that reads as a sentence or a label: two letters, not just an enum word.
 *  Option values and ids ('danger', 'loginError') are one lowercase word; English
 *  starts with a capital or has a space in it. */
function isProse(body: string): boolean {
  const flat = body.replace(/\$\{[^}]*\}/g, ' ');
  if ((flat.match(/\p{L}/gu) ?? []).length < 2) return false;
  if (isUntranslated(decode(flat))) return false;
  return /^\s*\p{Lu}/u.test(flat) || /\p{L}\s+\p{L}/u.test(flat);
}

/** Offsets at which a string of `strings` opens, indexed. */
function byOffset(strings: Str[]): Map<number, Str> {
  return new Map(strings.map((s) => [s.at, s]));
}

/** The raw English in a module's source. */
function tsEnglish(src: string): string[] {
  const { code, strings } = lex(src);
  const at = byOffset(strings);
  const found: string[] = [];
  const add = (s: Str | undefined, why: string) => { if (s && isProse(s.body)) found.push(`${why}: ${s.body.slice(0, 60)}`); };

  // 1. textContent / title / placeholder assigned a literal. The right-hand
  //    side is read to the end of the statement, depth-0 literals only, so
  //    `'Switching to ' + name` and `ok ? 'On' : 'Off'` are caught and the
  //    arguments of a call (a format, a key) are not.
  for (const m of code.matchAll(ASSIGN)) {
    let depth = 0;
    for (let i = m.index! + m[0].length; i < code.length; i++) {
      const c = code[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; }
      else if (c === ';' || (c === '\n' && depth === 0)) break;
      else if (depth === 0 && (c === '\'' || c === '"' || c === '`')) {
        const s = at.get(i);
        if (s) add(s, `${m[0].trim().replace(/\s*=$/, '')} =`);
        i += (s?.body.length ?? 0) + 1;
      }
    }
  }

  // 2. A literal passed to a dialog, banner or error sink. Literals already
  //    inside t()/tGo() are not English: their key is, and is checked elsewhere.
  for (const m of code.matchAll(SINK_CALL)) {
    let depth = 1;
    for (let i = m.index! + m[0].length; i < code.length && depth > 0; i++) {
      const c = code[i];
      if (c === '(') {
        if (T_STRIP.test(code.slice(Math.max(0, i - 5), i + 1))) { // skip the whole t(...) call
          let d = 1; i++;
          while (i < code.length && d > 0) { if (code[i] === '(') d++; else if (code[i] === ')') d--; i++; }
          i--;
          continue;
        }
        depth++;
      } else if (c === ')') depth--;
      else if (c === '\'' || c === '"' || c === '`') {
        const s = at.get(i);
        add(s, `${m[0]}…)`);
        i += (s?.body.length ?? 0) + 1;
      }
    }
  }

  // 3. English inside an HTML string: `>Word` between tags, and the same three
  //    attributes the templates are held to.
  for (const s of strings) {
    if (s.body.length < 3) continue;
    // `>` closing a tag. A string with no `<` is a fragment of one only when the
    // `>` follows a quote or starts it ('">Status</td>'); `'.nav > span'` is a selector.
    const hasTag = s.body.includes('<');
    for (const m of s.body.matchAll(/>([^<>]*)/g)) {
      const before = s.body[m.index! - 1];
      if (!hasTag && before !== undefined && before !== '"' && before !== "'") continue;
      const text = m[1].replace(/\$\{[^}]*\}/g, ' ').trim();
      if (/^\p{L}{2}/u.test(text) && !isUntranslated(decode(text))) found.push(`>text: ${text.slice(0, 60)}`);
    }
    for (const a of ATTRS_OF_TEXT) {
      for (const m of s.body.matchAll(new RegExp(`\\b${a}=\\\\?"([^"\\\\$]*)`, 'g'))) {
        if (/\p{L}{2}/u.test(m[1]) && !isUntranslated(decode(m[1]), a === 'placeholder')) found.push(`${a}="…": ${m[1].slice(0, 60)}`);
      }
    }
  }
  return found;
}

/** The raw English in a file's source: a template's text nodes and attributes,
 *  or a module's literals that reach the screen. `html` is true for a template. */
export function rawEnglish(src: string, html = false): string[] {
  return html ? htmlEnglish(src) : tsEnglish(src);
}

// ── The ledger ───────────────────────────────────────────────────────────────
// Files that still hold raw English. Paths are relative to web/src. Each
// conversion task deletes its own entries; nothing is added.
const PENDING: readonly string[] = [
  // templates
  'ui/page-address-lists.html',
  'ui/page-ai-agent.html',
  'ui/page-apps.html',
  'ui/page-arp.html',
  'ui/page-audit-trail.html',
  'ui/page-backups.html',
  'ui/page-bandwidth.html',
  'ui/page-bridges.html',
  'ui/page-capsman.html',
  'ui/page-certificates.html',
  'ui/page-clients.html',
  'ui/page-clock.html',
  'ui/page-config-management.html',
  'ui/page-connections.html',
  'ui/page-containers.html',
  'ui/page-dashboard.html',
  'ui/page-devices.html',
  'ui/page-dhcp-clients.html',
  'ui/page-dhcp-servers.html',
  'ui/page-dhcp.html',
  'ui/page-dns.html',
  'ui/page-files.html',
  'ui/page-firewall.html',
  'ui/page-interface-lists.html',
  'ui/page-interfaces.html',
  'ui/page-ip-addresses.html',
  'ui/page-ip-pools.html',
  'ui/page-ip-services.html',
  'ui/page-ipsec.html',
  'ui/page-logging.html',
  'ui/page-logs.html',
  'ui/page-netwatch.html',
  'ui/page-network-topology.html',
  'ui/page-ntp-client.html',
  'ui/page-openvpn.html',
  'ui/page-ospf.html',
  'ui/page-packages.html',
  'ui/page-ppp.html',
  'ui/page-pppoe-clients.html',
  'ui/page-queues.html',
  'ui/page-reports.html',
  'ui/page-routing-rules.html',
  'ui/page-routing-tables.html',
  'ui/page-routing.html',
  'ui/page-scheduler.html',
  'ui/page-scripts.html',
  'ui/page-security-scan.html',
  'ui/page-settings.html',
  'ui/page-snmp.html',
  'ui/page-terminal.html',
  'ui/page-tools-btest.html',
  'ui/page-tools-ping.html',
  'ui/page-tools-sniffer.html',
  'ui/page-tools-torch.html',
  'ui/page-tools-traceroute.html',
  'ui/page-users.html',
  'ui/page-vlans.html',
  'ui/page-vpn.html',
  'ui/page-vrrp.html',
  'ui/page-wan.html',
  'ui/page-wifi-clients.html',
  'ui/page-wifi-map.html',
  'ui/page-wifi-networks.html',
  'ui/page-wireguard.html',
  // modules
  'account-2fa.ts',
  'account.ts',
  'caps.ts',
  'pages/about.ts',
  'pages/ai-agent.ts',
  'pages/apps-manage.ts',
  'pages/apps-unnamed.ts',
  'pages/apps.ts',
  'pages/area.ts',
  'pages/audit.ts',
  'pages/backups.ts',
  'pages/bandwidth.ts',
  'pages/bridges.ts',
  'pages/caps-versions.ts',
  'pages/capsman.ts',
  'pages/clients.ts',
  'pages/config-management-cards.ts',
  'pages/config-management-credentials.ts',
  'pages/config-management-deploy.ts',
  'pages/config-management-editor.ts',
  'pages/config-management-history.ts',
  'pages/config-management-logins.ts',
  'pages/config-management.ts',
  'pages/connections-lists.ts',
  'pages/connections-table.ts',
  'pages/connections.ts',
  'pages/containers-apps-cards.ts',
  'pages/containers-apps.ts',
  'pages/dashboard-card-apps.ts',
  'pages/dashboard-card-clients.ts',
  'pages/dashboard-card-connlists.ts',
  'pages/dashboard-card-domainroute.ts',
  'pages/dashboard-card-fwactions.ts',
  'pages/dashboard-card-physports.ts',
  'pages/dashboard-grid-edit.ts',
  'pages/dashboard-netwatch.ts',
  'pages/dashboard-networks.ts',
  'pages/dashboard-ping.ts',
  'pages/dashboard-stream-health.ts',
  'pages/dashboard-system.ts',
  'pages/dashboard-vpn.ts',
  'pages/dbcleanup.ts',
  'pages/device-import.ts',
  'pages/devices-card.ts',
  'pages/devices-modal-switch.ts',
  'pages/devices-modal-views.ts',
  'pages/devices-strip.ts',
  'pages/dhcp.ts',
  'pages/dns-bulk.ts',
  'pages/dns-fleet.ts',
  'pages/dns-lists.ts',
  'pages/dns-tools.ts',
  'pages/dns.ts',
  'pages/files-transfer.ts',
  'pages/firewall-stats.ts',
  'pages/firewall.ts',
  'pages/interfaces-history.ts',
  'pages/interfaces.ts',
  'pages/logs.ts',
  'pages/netwatch.ts',
  'pages/notifications.ts',
  'pages/packages.ts',
  'pages/ppp.ts',
  'pages/principal-forms.ts',
  'pages/queues.ts',
  'pages/reports-alerts.ts',
  'pages/reports-ping.ts',
  'pages/reports-schedules.ts',
  'pages/reports-traffic.ts',
  'pages/rosusers.ts',
  'pages/router-form.ts',
  'pages/router-modal.ts',
  'pages/routers.ts',
  'pages/routing.ts',
  'pages/security-scan-cards.ts',
  'pages/security-scan.ts',
  'pages/settings-2fa.ts',
  'pages/settings-notif-test.ts',
  'pages/settings-notify-channels.ts',
  'pages/settings-poll.ts',
  'pages/settings-principals.ts',
  'pages/settings-routers.ts',
  'pages/settings-save.ts',
  'pages/settings-shares.ts',
  'pages/settings-sites.ts',
  'pages/settings-sso.ts',
  'pages/settings.ts',
  'pages/setup-overlay-wire.ts',
  'pages/switch-form.ts',
  'pages/terminal.ts',
  'pages/tools-trace-map.ts',
  'pages/tools.ts',
  'pages/topology-panel.ts',
  'pages/topology-persist.ts',
  'pages/topology.ts',
  'pages/upgrade.ts',
  'pages/vlans.ts',
  'pages/vpn.ts',
  'pages/wan.ts',
  'pages/wifi-clients-features.ts',
  'pages/wifi-map.ts',
  'pages/wifi.ts',
  'pages/wireguard-peers.ts',
  'pages/wireless-fa.ts',
  'pages/wireless.ts',
  'pages/ztp-views.ts',
  'pages/ztp.ts',
  'resource.ts',
];

const FILES = [...srcHtml(), ...srcTs()];

test('no raw English outside the pending list', () => {
  const bad: string[] = [];
  for (const f of FILES) {
    if (PENDING.includes(f)) continue;
    const found = rawEnglish(read(f), f.endsWith('.html'));
    if (found.length) bad.push(`${f}: ${found.slice(0, 3).join(' | ')}${found.length > 3 ? ` (+${found.length - 3})` : ''}`);
  }
  assert.deepStrictEqual(bad, [], 'raw English in a file not listed in PENDING: mark it (data-i18n, t()) or list it');
});

test('PENDING is exact', () => {
  const all = new Set(FILES);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const f of PENDING) {
    if (seen.has(f)) problems.push(`${f}: listed twice`);
    seen.add(f);
    if (!all.has(f)) { problems.push(`${f}: no such file`); continue; }
    if (!rawEnglish(read(f), f.endsWith('.html')).length) problems.push(`${f}: listed but already clean: remove it`);
  }
  assert.deepStrictEqual(problems, []);
});

// ── The detector itself ──────────────────────────────────────────────────────
// A detector that misses English or flags non-English makes the ledger above
// meaningless, so it is pinned on small samples, both ways.

test('rawEnglish finds English in a template', () => {
  assert.strictEqual(rawEnglish('<div><span>Hello</span></div>', true).length, 1);
  assert.strictEqual(rawEnglish('<input placeholder="Search here">', true).length, 1);
  assert.strictEqual(rawEnglish('<button title="Delete">x</button>', true).length, 1);
  assert.strictEqual(rawEnglish('<a aria-label="Close dialog"></a>', true).length, 1);
  assert.strictEqual(rawEnglish('<p>Waiting&hellip;</p>', true).length, 1);
  // a full stop that ends a sentence does not make a word an address
  assert.strictEqual(rawEnglish('<span>Optional.</span>', true).length, 1);
  assert.strictEqual(rawEnglish('<span>See smtp.example.com first</span>', true).length, 1);
  // a slash or a colon between words is prose, not an identifier
  for (const t of ['Enable/Disable', 'Yes/No', 'Add/Remove', 'Name:Value']) {
    assert.strictEqual(rawEnglish(`<span>${t}</span>`, true).length, 1, t);
  }
  // an account name is a word in running text and in a title
  assert.strictEqual(rawEnglish('<span>Sign in as admin</span>', true).length, 1);
  assert.strictEqual(rawEnglish('<span>admin</span>', true).length, 1);
  assert.strictEqual(rawEnglish('<button title="admin">x</button>', true).length, 1);
});

test('rawEnglish leaves marked and non-English text alone in a template', () => {
  const clean = [
    '<span data-i18n="a.b">Hello</span>',
    '<span data-i18n="a.b"><b>Hello</b> there</span>',
    '<button aria-label="Close" data-i18n-attr="aria-label:a.b"></button>',
    '<input placeholder="Search" data-i18n-attr="placeholder:a.b;title:a.c" title="Find">',
    '<!-- Hello there --><script>var s = "Hello there";</script><style>.a::after{content:"Hello"}</style>',
    '<div class="card-title nav-label" id="Hello" data-page="Hello" href="http://example.com/Hello"></div>',
    '<span>MikroDash</span><span>RouterOS 7.24</span><span>Mbps</span><span>12 ms</span><span>VLAN / DNS</span>',
    '<span>&#9679;</span><span>&times;</span><span>1,234</span><span>%</span><span>&nbsp;</span>',
    '<img src="/logo.png" alt="Logo" /><br/><select><option value="Hello"></option></select>',
    // addresses, URIs and ids are not words; a logo's halves and an account name are not either
    '<input placeholder="smtp.example.com"><input placeholder="alerts@example.com"><input placeholder="tgram://bot_token/chat_id"><input placeholder="ether1">',
    '<h1>Mikro<span>Dash</span></h1><code>mikrodash</code><code>admin</code><input placeholder="noc-readonly">',
  ];
  for (const c of clean) assert.deepStrictEqual(rawEnglish(c, true), [], c);
});

test('rawEnglish finds English a module sends to the screen', () => {
  const dirty = [
    `el.textContent = 'Saved';`,
    `el.textContent = 'Switching to ' + name + '…';`,
    `el.textContent = ok ? 'On' : 'Off';`,
    'el.textContent = `Found ${n} devices`;',
    `btn.title = "Copy to clipboard";`,
    `input.placeholder = 'Search devices';`,
    `await confirmAction({ title: 'Delete it?', message: 'This cannot be undone.', confirmLabel: 'Delete' });`,
    `showError('loginError', 'Sign in failed.');`,
    `toast('Saved');`,
    `x.innerHTML = '<b>Name</b>';`,
    'x.innerHTML = `<td>${esc(a)}</td><td>Status</td>`;',
    `x.innerHTML = '<button title="Remove it">x</button>';`,
    `x.innerHTML = '<td class="' + c + '">Status</td>';`,
  ];
  for (const d of dirty) assert.ok(rawEnglish(d).length > 0, d);
});

test('rawEnglish leaves router data, ids, keys and comments alone in a module', () => {
  const clean = [
    `el.textContent = name;`,
    `el.textContent = d.error;`,
    `el.textContent = t('nav.dashboard');`,
    `el.textContent = tGo('a.b', 'Saved');`,
    `el.textContent = fmt(x, 'bytes');`,
    `el.textContent = '';`,
    `el.textContent = '—';`,
    `el.textContent = '12 ms';`,
    `el.textContent = 'MikroDash';`,
    `el.textContent = n + ' Mbps';`,
    `// el.textContent = 'Saved';`,
    `/* toast('Saved'); */`,
    `showError('loginError', t('login.failed'));`,
    `confirmAction({ title: t('a.b'), message: t('a.c', { n: 1 }), confirmLabel: t('a.d'), danger: true });`,
    `x.className = 'card-title mb-0'; x.id = 'saveButton'; x.dataset.page = 'wifi-map';`,
    `fetch('/api/Settings'); sock.on('page-change', f); el.addEventListener('click', f);`,
    `x.innerHTML = '<div class="empty-state"></div>' + '<span id="rx">' + esc(a) + '</span>';`,
    `x.innerHTML = '<a href="https://example.com/Hello" data-page="Hello">' + esc(n) + '</a>';`,
    `q.querySelector('.nav > span'); q.querySelector('ul>li');`,
    'const re = /textContent = \'Hello\'/;',
  ];
  for (const c of clean) assert.deepStrictEqual(rawEnglish(c), [], c);
});
