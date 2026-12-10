// The shared DOM helpers, ported from public/app.js.
//
// Ported, not redesigned. Each one produces the same markup the live app
// produces, because the stylesheet and the DOM shape are the contract: a
// helper that emitted tidier HTML would render a page that no longer matches
// the one it replaced.

import { paletteCss, type PillTone } from './palette';

/**
 * A translated sentence with markup inside it: the translator keeps `{{name}}`
 * where the markup goes, and the page says what each name stands for.
 *
 *   const m = marks({ open: '<strong>', close: '</strong>' });
 *   el.innerHTML = m.html(t('some.key', { ...m.vars, wan }));
 *
 * Everything else in the sentence, variables included, is escaped; only the
 * markup the page gave is let through.
 */
export function marks(tags: Record<string, string>): { vars: Record<string, string>; html: (text: string) => string } {
  const vars: Record<string, string> = {};
  for (const k of Object.keys(tags)) vars[k] = '\u0001' + k + '\u0002';
  return {
    vars,
    html: (text: string): string => esc(text).replace(/\u0001(\w+)\u0002/g, (_m, k: string) => tags[k] ?? ''),
  };
}

/** Escape for HTML text and attribute contexts, exactly as `esc` does. */
export function esc(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function el<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/**
 * The attributes that make a rendered row editable by the resource engine.
 *
 * `id` addresses the RouterOS row; `identity` is round-tripped so the server can
 * refuse the write if the row no longer carries it - a `.id` survives a rename,
 * which makes it the right key to address a row with and the wrong one to
 * identify it by.
 *
 * No `style` here on purpose: several of these rows already carry one, and a
 * second style attribute is invalid.
 */
export function resRow(id: string, identity: string | null, resource?: string): string {
  if (!id) return '';
  return ` data-id="${esc(id)}" data-identity="${esc(identity == null ? '' : identity)}"` +
    (resource ? ` data-res="${esc(resource)}"` : '');
}

export function debounce(fn: () => void, ms: number): () => void {
  let t: number | undefined;
  return () => {
    if (t !== undefined) clearTimeout(t);
    t = setTimeout(fn, ms) as unknown as number;
  };
}

export interface SortCol {
  key?: string;
  /** Plain words (a `t()` call), read at each draw so the header is in the language
   *  in force, and escaped here. */
  label: () => string;
  /** Trusted markup that replaces the label (a select-all checkbox). Never text. */
  html?: string;
  cls?: string;
  style?: string;
}

/** The direction of a sort, as a multiplier. */
export type SortDir = 'asc' | 'desc';

export interface SortState {
  col: string;
  dir: SortDir;
}

/**
 * The multiplier for a sort direction.
 *
 * Every comparator reading a SortState asks here rather than keeping a +1/-1 of
 * its own. That second convention is exactly what broke nine tables in the live
 * app: this helper owns `sortState` and calls back with no arguments, so a
 * caller that recomputed the state from a `key` it never received assigned
 * `undefined` to the column and killed the sort on the first click - while its
 * numeric `dir` produced a `sort-1` class no stylesheet defines. Fixed upstream;
 * this side follows it.
 */
export function sortMul(sortState: SortState): number {
  return sortState.dir === 'desc' ? -1 : 1;
}

/**
 * Sort rows by one column, the way every report table does.
 *
 * ── NULLS SORT TO THE FRONT ASCENDING, THE BACK DESCENDING ──────────────────
 *
 * Not "always last", which is the commoner choice: this follows the value, so
 * flipping the direction genuinely reverses the table. On the ping report that
 * matters - a null `rtt_ms` is a TIMED-OUT probe, and "sort by RTT descending"
 * putting the timeouts at the bottom is what an operator means by it.
 *
 * Numbers compare numerically and everything else compares as a lower-cased
 * string, so a column holding both does not throw - it just sorts oddly, which
 * is the original's behaviour and better than a crash on a mixed column.
 */
export function sortRows<T>(rows: readonly T[], col: string, dir: SortDir): T[] {
  return rows.slice().sort((a, b) => {
    const av = (a as Record<string, unknown>)[col];
    const bv = (b as Record<string, unknown>)[col];
    // `== null` on purpose: it catches undefined too, which is what a row
    // missing the column entirely has.
    if (av == null && bv == null) return 0;
    if (av == null) return dir === 'asc' ? -1 : 1;
    if (bv == null) return dir === 'asc' ? 1 : -1;
    if (typeof av === 'number' && typeof bv === 'number') {
      return dir === 'asc' ? av - bv : bv - av;
    }
    const as = String(av).toLowerCase();
    const bs = String(bv).toLowerCase();
    if (dir === 'asc') return as < bs ? -1 : as > bs ? 1 : 0;
    return as > bs ? -1 : as < bs ? 1 : 0;
  });
}

/**
 * A sort key for an address, or undefined when the value is not one.
 *
 * ── WHY NOT THE STRING ──────────────────────────────────────────────────────
 *
 * As text, 10.0.0.10 sorts before 10.0.0.9, and an IPv6 address written with
 * `::` sorts by where the author chose to compress it: 2001:db8::10 lands before
 * 2001:db8:0:0:1::. The key spells every address out in full, so the string
 * comparison `sortRows` already does is a numeric one:
 *
 *   family     "0" IPv4, "1" IPv6, so a mixed column groups IPv4 first
 *   address    8 hex digits (IPv4) or 32 (IPv6), every group zero-padded
 *   length     "/" and three digits: a prefix sorts by network, then by length,
 *              and a bare address counts as a /32 or /128
 *
 * A range ("10.0.0.2-10.0.0.254", how pools are written) sorts by its start,
 * then its end. A zone ("fe80::1%bridge") does not take part.
 */
export function addressKey(v: string): string | undefined {
  const range = v.split('-');
  if (range.length === 2) {
    const a = addressKey(range[0]!);
    const b = addressKey(range[1]!);
    // Both ends of one family, or it is not a range of addresses.
    return a && b && a[0] === b[0] ? a + '-' + b : undefined;
  }
  if (range.length !== 1) return undefined;
  const slash = v.indexOf('/');
  const addr = slash < 0 ? v : v.slice(0, slash);
  const v4 = ipv4Hex(addr);
  const hex = v4 ?? ipv6Hex(addr.replace(/%[^%]*$/, ''));
  if (hex === undefined) return undefined;
  const max = v4 !== undefined ? 32 : 128;
  let len = max;
  if (slash >= 0) {
    const l = v.slice(slash + 1);
    if (!/^\d{1,3}$/.test(l) || Number(l) > max) return undefined;
    len = Number(l);
  }
  return (v4 !== undefined ? '0' : '1') + hex + '/' + String(len).padStart(3, '0');
}

function ipv4Hex(s: string): string | undefined {
  const parts = s.split('.');
  if (parts.length !== 4) return undefined;
  let hex = '';
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return undefined;
    hex += Number(p).toString(16).padStart(2, '0');
  }
  return hex;
}

function ipv6Hex(s: string): string | undefined {
  if (!s.includes(':')) return undefined;
  // An IPv4 tail (::ffff:192.0.2.1) is the last two groups.
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  let groups = s;
  if (tail) {
    const h = ipv4Hex(tail[2]!);
    if (h === undefined) return undefined;
    groups = tail[1]! + h.slice(0, 4) + ':' + h.slice(4);
  }
  const halves = groups.split('::');
  if (halves.length > 2) return undefined;
  const split = (h: string): string[] | undefined => {
    if (h === '') return [];
    const g = h.split(':');
    return g.every((x) => /^[0-9a-fA-F]{1,4}$/.test(x)) ? g : undefined;
  };
  const head = split(halves[0]!);
  const rest = halves.length === 2 ? split(halves[1]!) : [];
  if (!head || !rest) return undefined;
  const n = head.length + rest.length;
  // Without `::` there must be eight groups; with it, `::` stands for one or more.
  if (halves.length === 1 ? n !== 8 : n > 7) return undefined;
  const all = [...head, ...Array(8 - n).fill('0'), ...rest];
  return all.map((g) => g.toLowerCase().padStart(4, '0')).join('');
}

/**
 * A sortable table header.
 *
 * The helper owns `sortState`: it sets the column and flips the direction before
 * calling back. `onSort` therefore takes no arguments and callers just re-render.
 */
export function renderSortHeader(
  theadId: string,
  cols: SortCol[],
  sortState: SortState,
  onSort: () => void,
): void {
  const tr = el(theadId);
  if (!tr) return;
  tr.innerHTML = cols.map((c) => {
    const sortCls = c.key === sortState.col ? 'sort-' + sortState.dir : '';
    const allCls = [c.cls || '', c.key ? 'th-sort' : '', sortCls].filter(Boolean).join(' ');
    const cls = allCls ? ` class="${allCls}"` : '';
    const sty = c.style ? ` style="${c.style}"` : '';
    return `<th${sty}${cls}>${c.html ?? esc(c.label())}</th>`;
  }).join('');

  tr.querySelectorAll('th').forEach((th, i) => {
    const key = cols[i]?.key;
    if (!key) return;
    th.addEventListener('click', () => {
      if (sortState.col === key) {
        sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
      } else {
        sortState.col = key;
        sortState.dir = 'asc';
      }
      onSort();
    });
  });
}

/**
 * A data volume in megabytes, scaled to the unit that reads best.
 *
 * The thresholds are the original's and they are DECIMAL - 1000 MB is a GB here,
 * not 1024. Changing that would move every total on the bandwidth report by two
 * and a half percent, which is exactly the size of discrepancy nobody notices
 * and everybody argues about later.
 */
export function fmtDataMB(mb: number | null | undefined): string {
  const n = +(mb ?? 0) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(2) + ' TB';
  if (n >= 1000) return (n / 1000).toFixed(2) + ' GB';
  if (n >= 1) return n.toFixed(1) + ' MB';
  return (n * 1000).toFixed(0) + ' KB';
}

/**
 * The largest value in an array, WITHOUT spreading it.
 *
 * `Math.max(...a)` passes every element as an argument and blows the call stack
 * somewhere past sixty-odd thousand of them. A report query returns up to
 * 100,000 rows, so the spread form is not a style preference here - it is a
 * crash on a long range, and one that only appears on the ranges an operator
 * reaches for when something has gone wrong.
 *
 * The live app hit this and left a comment on `maxOf` saying so; this port used
 * the spread anyway on its first pass at the ping tab, which is why the comment
 * is repeated here rather than referenced.
 *
 * An empty array is 0, not -Infinity, so a caller can format the result.
 */
export function maxOf(a: readonly (number | null | undefined)[]): number {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) {
    const v = +(a[i] ?? 0);
    if (v > m) m = v;
  }
  return m === -Infinity ? 0 : m;
}

/** Mbps for display, matching `fmtMbps` in public/app.js exactly. */
// app.js's fmtBytes, to the digit. 1024-based; the thresholds and the decimal
// places are what the rendered cell says, so a "nearly right" byte formatter is
// a DOM difference on every row that has a size.
//
// Lives here rather than in a page, because two pages now render byte counts -
// Packages and PPP - and the Add buttons already demonstrated what happens when
// one helper acquires a second copy.
export function fmtBytes(b: number): string {
  if (b >= 1099511627776) return (b / 1099511627776).toFixed(2) + ' TB';
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}

/**
 * app.js's parseUptime: a RouterOS duration, spaced out for a human.
 *
 * "1w2d3h4m5s" becomes "1w 2d 3h 4m". SECONDS ARE DROPPED and a zero component
 * is omitted entirely, so a duration under a minute falls back to the raw input
 * rather than to an empty string.
 *
 * IT RETURNS A STRING, which matters more than it looks: the PPP page uses it as
 * the sort key for its Uptime column, so that column sorts lexicographically on
 * a formatted duration and puts "10m" before "2h". That is the live behaviour,
 * reproduced deliberately; reported in ../MikroDash/ToDo.md.
 */
export function parseUptime(raw: unknown): string {
  const s = String(raw || '');
  const parts: string[] = [];
  for (const unit of ['w', 'd', 'h', 'm']) {
    const v = (s.match(new RegExp('(\\d+)' + unit)) || ['', '0'])[1] as string;
    if (+v) parts.push(v + unit);
  }
  return parts.length ? parts.join(' ') : (s || '-');
}

// ── SVG, and the browser's own storage ──────────────────────────────────────
//
// These were in `pages/topology.ts`, which was their only caller until the Wi-Fi
// map needed the same four SVG calls and the same try/catch around
// `localStorage`. Three pages had grown their own copy of the storage pair by
// then - each with the same comment about private mode - so they moved here
// rather than becoming a fourth.

/**
 * The value that means "no site at all" in a site filter.
 *
 * A LEADING SPACE, which cannot collide with a real site id - those are
 * `/^[A-Za-z0-9_-]{1,64}$/` - so a filter needs no separate flag beside the
 * value. It lives here rather than beside either of its two readers: the
 * Devices page's `<select>` and the topbar picker's chips both need it, and a
 * documented magic string copied into two files is how the localStorage pair
 * above ended up in three.
 */
export const SITE_UNASSIGNED = ' unassigned';

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** An SVG element with attributes - the one shape an SVG renderer builds
 *  constantly. */
export function svgEl(tag: string, attrs?: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(SVG_NS, tag) as SVGElement;
  if (attrs) for (const k of Object.keys(attrs)) e.setAttribute(k, String(attrs[k]));
  return e;
}

/** Set an attribute only when it CHANGED - a keyed diff's inner loop. */
export function attr(e: Element | null, k: string, v: string | number): void {
  if (e && e.getAttribute(k) !== String(v)) e.setAttribute(k, String(v));
}

export function text(e: Element | null, v: string | number): void {
  if (e && e.textContent !== String(v)) e.textContent = String(v);
}

/**
 * Read a JSON preference out of `localStorage`.
 *
 * BOTH HALVES ARE GUARDED, and not out of habit: a browser with site data
 * blocked THROWS on access rather than returning null, so an unguarded read
 * takes down whatever was rendering. A corrupt value is the fallback for the
 * same reason `db.Layout` returns nil on one - a saved preference must not be
 * able to cost the page that reads it.
 */
export function lsGet<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function lsSet(key: string, val: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* private mode */ }
}

export function fmtMbps(v: number | null | undefined): string {
  const n = Number(v) || 0;
  if (n >= 1000) return (n / 1000).toFixed(2) + ' Gbps';
  if (n >= 1) return n.toFixed(2) + ' Mbps';
  return (n * 1000).toFixed(1) + ' Kbps';
}

/** A rate in BITS per second, the unit torch and the sniffer report in.
 *
 *  `fmtMbps` takes megabits, so every caller holding bits divided by 1e6 first.
 *  Two of them now sit on the same page - the Torch table and its cards - and
 *  they must not disagree about what 2000000 reads as. */
export function fmtBps(bits: number | null | undefined): string {
  return fmtMbps((Number(bits) || 0) / 1e6);
}

// ── Shared with the Wifi Clients page ───────────────────────────────────────
//
// Both pages show bands and SSIDs, and two copies of the palette would mean one
// network wearing two colours depending on which page you were looking at. The
// live app arranges this by hanging both on `window` from the Wifi Clients
// IIFE; here they are ordinary exports, and `installWifiGlobals` publishes them
// under the same names so a LIFTED live renderer finds them during a DOM
// comparison. Wifi Clients will import them rather than redefine them.

/** A band's tone, the same on every pill and legend that names one:
 *  2.4 GHz purple, 5 GHz blue, 6 GHz green. */
export function bandTone(band: string): PillTone {
  return band.indexOf('5') === 0 ? 'rx' : band.indexOf('6') === 0 ? 'tx' : 'alt';
}

/** The band pill. Three bands, spelled as both pages spell them. */
export function bandBadge(band: string): string {
  if (!band) return '';
  return pill(band, bandTone(band));
}

/**
 * A band's place in the order 2.4 → 5 → 6, for sorting.
 *
 * ── NEVER ALPHABETICAL, EVEN THOUGH IT WOULD WORK TODAY ─────────────────────
 *
 * "2.4GHz" < "5GHz" < "6GHz" as strings, and that is luck rather than
 * construction: a band written "6E" sorts straight to the wrong place and
 * nothing fails - the column is simply ordered wrongly, which is the quietest
 * kind of bug a table can have. The vocabulary is closed and owned by the
 * collector (`BandLabel` emits exactly these three), so ranking is reading a
 * fixed list rather than guessing at free text.
 *
 * UNKNOWN RANKS LAST ASCENDING. A row with no band is not the lowest of
 * anything; it is unknown, and belongs at the end of the natural order.
 *
 * Here rather than on either page, because both sort by it and two copies of an
 * ordering is two chances to disagree about what comes first.
 */
export function bandRank(band: string): number {
  switch (band) {
    case '2.4GHz': return 1;
    case '5GHz': return 2;
    case '6GHz': return 3;
  }
  return 999;
}

/**
 * The 802.11 generation a client NEGOTIATED, as a coloured pill.
 *
 * ── IT ANSWERS A DIFFERENT QUESTION FROM THE BAND PILL ──────────────────────
 *
 * Band says which radio a client is on; this says which standard it agreed with
 * that radio. They are orthogonal, and the gap between them is the useful part:
 * a client showing 5GHz + Wi-Fi 5 on a Wi-Fi 6 access point is not getting
 * Wi-Fi 6, and nothing else on the page would tell you that. Measured on a live
 * hAP AX3 on 2026-09-07, which is exactly what one of its clients was doing.
 *
 * ── EMPTY RENDERS A DASH, NOT AN EMPTY PILL ─────────────────────────────────
 *
 * A CAPsMAN row carries no band at all, so its generation is genuinely unknown
 * rather than old. A blank pill would read as a value; the dash matches what the
 * other columns already do with an absent field.
 *
 * A tone per generation, drawn as the one pill, so the palette moves it with
 * every other pill.
 */
export function standardBadge(standard: string): string {
  if (!standard) return '<span class="muted-note">-</span>';
  // Keyed on the rendered label because that IS the vocabulary: `WifiStandard`
  // in internal/collect emits exactly these six strings and nothing else, and
  // its test pins that list against MikroTik's documented band enum.
  const TONE: Record<string, PillTone> = {
    'Legacy': 'muted',
    'Wi-Fi 4': 'err',
    'Wi-Fi 5': 'warn',
    'Wi-Fi 6': 'tx',
    'Wi-Fi 6E': 'rx',
    'Wi-Fi 7': 'pink',
  };
  // An unrecognised string still renders, in the neutral colour. The collector
  // should never send one, but a pill that vanishes is a worse way to find out
  // than a pill that looks plain.
  return pill(standard, TONE[standard] || 'muted');
}

// Drawn from the palette, so a chosen palette or the light theme recolours them.
// Seven slots, not five distinct tokens: the slot count is part of the hash, and
// changing it would move every SSID to a different colour.
const SSID_COLOURS = [
  'var(--accent-rx)',                  /* blue   */
  paletteCss('--accent-tx', 0.95),     /* green  */
  paletteCss('--accent-alt', 0.95),    /* purple */
  paletteCss('--accent-warn', 0.95),   /* amber  */
  paletteCss('--accent-pink', 0.95),   /* pink   */
  paletteCss('--accent-tx', 0.75),     /* teal   */
  paletteCss('--accent-warn', 0.75),   /* orange */
];

/**
 * One colour per SSID, HASHED rather than counted down the list.
 *
 * A dual-band SSID appears on two rows and must read as the same network on
 * both, so the colour has to come from the name rather than from position.
 * Collisions probe forward; past SSID_COLOURS.length networks the palette is
 * exhausted and colours necessarily repeat, and probing simply wraps back to the
 * preferred slot.
 *
 * `>>> 0` is carried over verbatim rather than tidied away: it coerces to
 * unsigned 32-bit, which is what keeps the hash positive. Without it `h` goes
 * negative and `h % length` picks a different slot - a different colour for the
 * same SSID.
 */
export function ssidColours(names: string[]): Record<string, string> {
  const taken: Record<number, boolean> = {};
  const out: Record<string, string> = {};
  for (const name of names) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    const start = h % SSID_COLOURS.length;
    let slot = start;
    for (let n = 0; n < SSID_COLOURS.length && taken[slot]; n++) {
      slot = (slot + 1) % SSID_COLOURS.length;
    }
    taken[slot] = true;
    out[name] = SSID_COLOURS[slot]!;
  }
  return out;
}

/**
 * Publish both under the names the live app uses.
 *
 * Not for this app's own benefit - its pages import them directly. It is so a
 * renderer a Node-era script LIFTED (since deleted) found them: the lifted Wifi
 * Networks code reads `window._bandBadge` and `window._ssidColours`, and
 * without them it silently takes its fallback path while the port takes the
 * real one, which would read as a rendering difference that does not exist.
 */
export function installWifiGlobals(): void {
  const w = window as unknown as {
    _bandBadge?: typeof bandBadge;
    _ssidColours?: typeof ssidColours;
  };
  w._bandBadge ??= bandBadge;
  w._ssidColours ??= ssidColours;
}

/**
 * A sparkline's polyline points, `x,y` pairs in a `w`×`h` box inset by `pad`.
 * Scaled from zero, so a rise reads as a rise, or from the series' minimum when
 * `fromMin` (a value that only ever drifts, such as a route count). The five
 * sparkline builders each drew this themselves; each keeps its own styling.
 */
export function sparkPoints(data: number[], w: number, h: number, pad: number, fromMin = false): string {
  const lo = fromMin ? Math.min.apply(null, data) : 0;
  const range = (Math.max.apply(null, data) - lo) || 1;
  return data.map((v, i) => {
    const x = pad + (i / (data.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - lo) / range) * (h - pad * 2);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
}

/** The one label pill (app.css PILLS). `text` is escaped. `small` is the dense
 *  size, for a card that holds several pills in a narrow column. */
export function pill(text: string, tone: PillTone, small = false): string {
  return '<span class="pill ' + (small ? 'pill-sm ' : '') + 'pill-' + tone + '"' +
    (small ? ' title="' + esc(text) + '"' : '') + '>' + esc(text) + '</span>';
}

/** The tone of each ASN service category, shared by the pill and the
 *  Connections diagram so a service reads the same colour in both. */
export const SVC_TONE: Record<string, PillTone> = {
  cdn: 'rx', cloud: 'warn', social: 'alt', streaming: 'pink',
  messaging: 'tx', video: 'warn', dns: 'tx', other: 'muted',
};

/** The service pill beside an organisation. `cat` is the ASN category, or `other`.
 *  `small` for the dense Top Countries cards. */
export function svcBadge(org: string, cat: string | null, small = false): string {
  if (!org) return '';
  return pill(org, SVC_TONE[cat || 'other'] || 'muted', small);
}

/** A protocol as a coloured pill: TCP blue, UDP green, ICMP (and icmpv6) amber,
 *  anything else grey. Shared by Bandwidth and Torch, so one protocol reads the
 *  same colour on both. */
export function protoPill(p: string): string {
  if (!p) return '-';
  return pill(p, p === 'tcp' ? 'rx' : p === 'udp' ? 'tx' : p.indexOf('icmp') !== -1 ? 'warn' : 'muted');
}

/** A regional-indicator flag from an ISO-3166 alpha-2 code, either case. */
export function iso2Flag(cc: string): string {
  if (!cc || cc.length !== 2) return '';
  return cc.split('').map((c) =>
    String.fromCodePoint(0x1F1E6 - 65 + c.toUpperCase().charCodeAt(0))).join('');
}

/** One key/value cell of a detail grid. `val` is markup; `key` is escaped. */
export function kv(key: string, val: string, cls?: string): string {
  return '<div class="kv-item"><div class="kv-key">' + esc(key) + '</div>' +
    '<div class="kv-val' + (cls ? ' ' + cls : '') + '">' + val + '</div></div>';
}

/** A muted dash for "no value", with an optional tooltip saying why. */
export function mutedDash(title?: string): string {
  return '<span style="color:var(--text-muted)"' + (title ? ' title="' + esc(title) + '"' : '') + '>-</span>';
}

// ── TABS INSIDE A DIALOG ────────────────────────────────────────────────────
//
// The page-level idiom (.stab-bar / .stab) reused inside a modal, with the
// panels sharing ONE grid cell so the box is as tall as the tallest of them and
// switching tabs does not resize the dialog. An inactive panel is hidden with
// `visibility`, not `display`, which is what keeps it occupying that cell.
//
// SCOPED TO ONE DIALOG, AND THAT IS THE POINT OF THE HELPER. The notification
// channel modal did this with `document.querySelectorAll('[data-nchantab]')`,
// which was correct only while it was the only tabbed dialog in the app - an
// invariant of its callers rather than a property of the code. The moment a
// second one existed, clicking a tab in either would have switched both. Every
// query here starts from the dialog element.
export function modalTabs(wrapId: string, initial: string): (which: string) => void {
  const select = (which: string): void => {
    const wrap = el(wrapId);
    if (!wrap) return;
    wrap.querySelectorAll('[data-modaltab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-modaltab') === which);
    });
    wrap.querySelectorAll('[data-modalpanel]').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-modalpanel') === which);
    });
  };
  const wrap = el(wrapId);
  wrap?.querySelectorAll('[data-modaltab]').forEach((b) => {
    b.addEventListener('click', () => select(b.getAttribute('data-modaltab') || initial));
  });
  select(initial);
  return select;
}

// ── COPYING TEXT WHERE THERE IS NO ASYNC CLIPBOARD ──────────────────────────
//
// `navigator.clipboard` is UNDEFINED ON AN INSECURE ORIGIN, and reaching a
// router dashboard over its LAN address rather than localhost is an insecure
// origin. So the modern API cannot be assumed present, and every call site that
// assumed it silently did nothing for the people most likely to be using it.
//
// ── THE SHAPE THAT LOOKS GUARDED AND IS NOT ────────────────────────────────
//
//	navigator.clipboard?.writeText(text).then(ok, fail)
//
// The `?.` short-circuits the WHOLE chain, so with no clipboard neither `ok`
// nor `fail` runs: no copy, no error, no feedback. The button appears dead,
// which is exactly how it was reported. Three call sites had this.
//
// The fallback is a temporary off-screen textarea and `execCommand('copy')`,
// which still works on an insecure origin. It is synchronous, so the caller
// gets a definite answer either way rather than a promise that never settles.
export function copyText(text: string, done?: (ok: boolean) => void): void {
  const nav = navigator as Navigator & { clipboard?: Clipboard };
  if (nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    nav.clipboard.writeText(text).then(() => done?.(true), () => done?.(false));
    return;
  }
  let ok = false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    // OFF SCREEN RATHER THAN HIDDEN: `display:none` and `visibility:hidden`
    // are not selectable, and an unselectable textarea copies nothing.
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ok = !!(document.execCommand && document.execCommand('copy'));
    document.body.removeChild(ta);
  } catch {
    ok = false;
  }
  done?.(ok);
}
