/**
 * NO NEW ENGLISH GOES UNMARKED.
 *
 * Every template and module under web/src is read for raw English: a visible
 * word in markup, or a literal that reaches the DOM through a recognisable sink,
 * that is not marked (data-i18n, t(), translate="no"). The conversion that
 * kept a ledger of unconverted files is finished, and the ledger is gone with it.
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
  'MikroDash', 'Mikro', 'Dash', 'MikroTik', 'RouterOS', 'RouterBOOT', 'SwOS', 'WinBox', 'WireGuard', 'CHR',
  // units
  'bps', 'Kbps', 'Mbps', 'Gbps', 'kbps', 'pps', 'ms', 'B', 'KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB',
  'dBm', 'dB', 'Hz', 'kHz', 'MHz', 'GHz', 'V', 'W', 'mA', 'RPM',
  // RouterOS acronyms and protocol names
  'VLAN', 'DNS', 'DHCP', 'NAT', 'IP', 'IPv4', 'IPv6', 'OSPF', 'BGP', 'CAPsMAN', 'SNMP', 'NTP', 'PPPoE', 'IPsec', 'OpenVPN',
  'DoH', 'ECMP', 'TCP', 'UDP', 'ICMP', 'TLS', 'ZTP',
  // network and hardware abbreviations (a column or a label that is only the abbreviation)
  'WAN', 'LAN', 'MAC', 'CAP', 'ROS', 'RAM', 'PoE', 'SFP', 'RX', 'TX', 'Rx', 'Tx',
]);

/** A token that is an address or an id, by its shape and nothing looser: a URI
 *  (tgram://x/y), an e-mail address, a lower-case host name (smtp.example.com), a
 *  snake_case id, a letters-then-digits id (ether1), or a file path with an extension (flash/notes.txt). A slash or a colon between
 *  two words (Enable/Disable, Yes/No, Name:Value) is prose and is NOT exempt, and
 *  neither is a full stop that ends a sentence. */
const IDENTIFIER = /^[a-z][\w+.-]*:\/\/\S+$|^[^\s@]+@[^\s@]+\.[a-z]+$|^[a-z0-9-]+(\.[a-z0-9-]+)+$|^[a-z0-9]+(_[a-z0-9]+)+$|^[a-z]+\d+$|^(X+-)*X+$|^\*\.[a-z0-9-]+(\.[a-z0-9-]+)+$|^\d+\/(tcp|udp)$|^[a-z0-9-]+\/[\w.-]+\.[a-z0-9]+$/i;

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
    // translate="no" is the template saying "this is an identifier, not a word": its own
    // attributes and everything inside it are exempt, so the marker is visible in the markup.
    const untranslated = attrs.get('translate') === 'no';
    if (!stack.some((s) => s.marked) && !untranslated) {
      for (const a of ATTRS_OF_TEXT) {
        const v = attrs.get(a);
        if (v !== undefined && !byAttr.has(a) && !isUntranslated(decode(v), a === 'placeholder')) found.push(`${a}="${decode(v).trim()}"`);
      }
    }
    if (!m[5] && !VOID.has(tag)) stack.push({ tag, marked: attrs.has('data-i18n') || untranslated, literal: tag === 'code' || attrs.get('translate') === 'no' });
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
      // The text of a <code> or translate="no" element is literal, as in a template.
      const opener = s.body.slice(s.body.lastIndexOf('<', m.index!), m.index! + 1);
      if (/^<code\b|\btranslate=\\?"no/.test(opener)) continue;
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

const FILES = [...srcHtml(), ...srcTs()];

/** Tags in a template with an attribute after a stray slash: `<input a="b" /  data-x="y">`. */
export function slashAttributes(html: string): string[] {
  // The browser reads the slash as a stray character and the attribute as a second, unmarked one.
  const bad: string[] = [];
  for (const m of html.matchAll(HTML_TOKEN)) {
    if (!m[3] || m[2]) continue;
    const bare = m[4].replace(/"[^"]*"|'[^']*'/g, '');
    if (/\/\s*[\w:-]+(\s*=|\s|$)/.test(bare)) bad.push(`<${m[3]} ${m[4].trim().slice(0, 50)}`);
  }
  return bad;
}

test('no template has an attribute after a self-closing slash', () => {
  const bad: string[] = [];
  for (const f of srcHtml()) bad.push(...slashAttributes(read(f)).map((b) => `${f}: ${b}`));
  assert.deepStrictEqual(bad, []);
});

test('the slash rule fails a stray slash and passes a closing one', () => {
  assert.strictEqual(slashAttributes('<input a="x"/ data-i18n-attr="placeholder:k">').length, 1);
  assert.strictEqual(slashAttributes('<input a="x" /  data-i18n-attr="placeholder:k">').length, 1);
  assert.strictEqual(slashAttributes('<input a="x" data-i18n-attr="placeholder:k"/>').length, 0);
  assert.strictEqual(slashAttributes('<input a="x" data-i18n-attr="placeholder:k" />').length, 0);
});

/** Options whose submitted value would be their translated text.
 *
 * An <option> with no value attribute submits its text. Once that text is
 * translated, the select sends "beide" where the server expects "both": the
 * Bandwidth Test was refused in five languages this way. In a template, an
 * <option> carrying data-i18n must carry an explicit value. In a module, an
 * option tag with no value whose text is a t()/tGo() call is the same bug. */
export function translatedOptionsWithoutValue(src: string, html = false): string[] {
  const bad: string[] = [];
  if (html) {
    for (const m of src.matchAll(HTML_TOKEN)) {
      if (m[3]?.toLowerCase() !== 'option' || m[2]) continue;
      const attrs = attrsOf(m[4]);
      if (attrs.has('data-i18n') && !attrs.has('value')) bad.push(`<option ${m[4].trim().slice(0, 60)}>`);
    }
    return bad;
  }
  for (const m of src.matchAll(/<option\b(?![^>]*\bvalue=)[^>]*>(?:['"`]\s*\+\s*|\$\{)\s*(?:esc\(\s*)?(?:t|tGo)\(/g)) {
    bad.push(m[0].slice(0, 60));
  }
  return bad;
}

test('no translated <option> submits its translated text', () => {
  const bad: string[] = [];
  for (const f of FILES) bad.push(...translatedOptionsWithoutValue(read(f), f.endsWith('.html')).map((b) => `${f}: ${b}`));
  assert.deepStrictEqual(bad, [], 'give the option an explicit value="<the value the code sends>"');
});

test('the option rule fails a translated option with no value and passes one with a value', () => {
  assert.strictEqual(translatedOptionsWithoutValue('<select><option selected data-i18n="a.b">both</option></select>', true).length, 1);
  assert.strictEqual(translatedOptionsWithoutValue('<option data-i18n="a.b">x</option><option data-i18n="a.c">y</option>', true).length, 2);
  assert.strictEqual(translatedOptionsWithoutValue('<option value="both" selected data-i18n="a.b">both</option>', true).length, 0);
  assert.strictEqual(translatedOptionsWithoutValue('<option value="" data-i18n="a.b">Any</option>', true).length, 0);
  assert.strictEqual(translatedOptionsWithoutValue('<option>5</option><option value="tcp" translate="no">tcp</option>', true).length, 0);
  assert.strictEqual(translatedOptionsWithoutValue(`return '<option disabled selected>' + esc(t('a.b')) + '</option>';`).length, 1);
  assert.strictEqual(translatedOptionsWithoutValue('return `<option>${t(\'a.b\')}</option>`;').length, 1);
  assert.strictEqual(translatedOptionsWithoutValue(`return '<option value="" disabled selected>' + esc(t('a.b')) + '</option>';`).length, 0);
  assert.strictEqual(translatedOptionsWithoutValue(`names.map((n) => '<option>' + esc(n) + '</option>')`).length, 0);
});

test('translate="no" exempts its own text and attributes, and nothing outside it', () => {
  assert.strictEqual(rawEnglish('<code translate="no">Europe Berlin zone</code>', true).length, 0);
  assert.strictEqual(rawEnglish('<input translate="no" placeholder="Search here">', true).length, 0);
  assert.strictEqual(rawEnglish('<code>Europe Berlin zone</code>', true).length, 1);
  assert.strictEqual(rawEnglish('<input placeholder="Search here">', true).length, 1);
  assert.strictEqual(rawEnglish('<p><code translate="no">Zone name</code> and more words</p>', true).length, 1);
});

test('no file holds raw English', () => {
  const bad: string[] = [];
  for (const f of FILES) {
    const found = rawEnglish(read(f), f.endsWith('.html'));
    if (found.length) bad.push(`${f}: ${found.slice(0, 3).join(' | ')}${found.length > 3 ? ` (+${found.length - 3})` : ''}`);
  }
  assert.deepStrictEqual(bad, [], 'raw English: mark it (data-i18n, t(), translate="no") or, if it is not words, say why in the gate');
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
