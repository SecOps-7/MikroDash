// What the two i18n gates read the source with.
//
// Not a TypeScript parser: the gates need to know where the string literals and
// comments of a file are, and nothing else, so this is a lexer that tracks
// exactly that. A regex over raw source is wrong in both directions: it finds
// `t('x')` in a comment, and it reads `//` inside "https://..." as a comment.
//
// The gates scan web/src only. web/test is never scanned: these tests quote the
// very strings and keys they look for, and a check must not read itself.

import fs from 'node:fs';
import path from 'node:path';

export const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
export const SRC = path.join(ROOT, 'web', 'src');
export const LOCALES = path.join(ROOT, 'web', 'locales');

/** Every file under dir whose name passes `keep`, as paths relative to `base`, sorted. */
export function walk(dir: string, base: string, keep: (rel: string) => boolean): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base, keep));
    else {
      const rel = path.relative(base, full).split(path.sep).join('/');
      if (keep(rel)) out.push(rel);
    }
  }
  return out.sort();
}

/** The app's own TypeScript: everything under web/src except the generated tables. */
export function srcTs(): string[] {
  return walk(SRC, SRC, (r) => r.endsWith('.ts') && !r.startsWith('gen/'));
}

export function srcHtml(): string[] {
  return walk(path.join(SRC, 'ui'), SRC, (r) => r.endsWith('.html'));
}

export function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

export interface Str {
  /** The opening quote's offset in the source. */
  at: number;
  quote: string;
  /** The text between the quotes, escapes left as written. */
  body: string;
}

export interface Lexed {
  /** Same length as the source: comments are spaces and each string's body is
   *  filled with \u0001, so a regex over it sees code only and offsets still agree. */
  code: string;
  strings: Str[];
}

const OPENS_REGEX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

export function lex(src: string): Lexed {
  const code = src.split('');
  const strings: Str[] = [];
  const n = src.length;
  let prev = ''; // last significant character, to tell a regex from a division

  const blank = (from: number, to: number, ch: string) => {
    for (let k = from; k < to; k++) if (code[k] !== '\n') code[k] = ch;
  };

  // Skips a ' or " string starting at i; returns the offset after it.
  const skipQuoted = (i: number): number => {
    const q = src[i];
    let j = i + 1;
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === q) return j + 1;
      // A ' or " string never spans a line: a quote that does is not a string
      // (a regex character class, an apostrophe in a stray comment).
      if (c === '\n') return j;
      j++;
    }
    return n;
  };

  // A template literal: its text is blanked like any string, but a ${...} hole
  // is CODE and is lexed as such, so `${esc(t('a.b'))}` is a call the gates can
  // see. Its own strings are recorded too; the template's Str keeps the whole
  // body, holes included, as the callers that read tag text expect.
  const template = (i: number): number => {
    let j = i + 1;
    while (j < n) {
      const c = src[j];
      if (c === '\\') { blank(j, Math.min(j + 2, n), '\u0001'); j += 2; continue; }
      if (c === '$' && src[j + 1] === '{') {
        blank(j, j + 2, '\u0001');
        j = run(j + 2, true);
        if (j < n) { blank(j, j + 1, '\u0001'); j++; }
        continue;
      }
      if (c === '`') {
        strings.push({ at: i, quote: '`', body: src.slice(i + 1, j) });
        return j + 1;
      }
      blank(j, j + 1, '\u0001');
      j++;
    }
    strings.push({ at: i, quote: '`', body: src.slice(i + 1, n) });
    return n;
  };

  // The main pass. `inHole` stops at the } that closes a template's ${ and
  // returns its offset; the top level runs to the end of the source.
  const run = (from: number, inHole: boolean): number => {
    let i = from;
    let depth = 0;
    if (inHole) prev = '('; // an expression opens a fresh one, where a / starts a regex
    while (i < n) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') {
        let j = i;
        while (j < n && src[j] !== '\n') j++;
        blank(i, j, ' ');
        i = j;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        const j = end < 0 ? n : end + 2;
        blank(i, j, ' ');
        i = j;
        continue;
      }
      if (c === '\'' || c === '"') {
        const j = skipQuoted(i);
        const closed = src[j - 1] === c && j - 1 > i;
        const bodyEnd = closed ? j - 1 : j;
        strings.push({ at: i, quote: c, body: src.slice(i + 1, bodyEnd) });
        blank(i + 1, bodyEnd, '\u0001');
        i = j;
        prev = c;
        continue;
      }
      if (c === '`') {
        i = template(i);
        prev = c;
        continue;
      }
      if (c === '/' && (prev === '' || OPENS_REGEX.has(prev))) {
        // A regex literal: skip to the closing slash, honouring escapes and [...].
        let j = i + 1;
        let cls = false;
        while (j < n && src[j] !== '\n') {
          const d = src[j];
          if (d === '\\') { j += 2; continue; }
          if (d === '[') cls = true;
          else if (d === ']') cls = false;
          else if (d === '/' && !cls) break;
          j++;
        }
        blank(i + 1, j, '\u0001');
        i = j + 1;
        prev = '/';
        continue;
      }
      if (inHole) {
        if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) return i; depth--; }
      }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
    return i;
  };

  run(0, false);
  strings.sort((a, b) => a.at - b.at);
  return { code: code.join(''), strings };
}

/** Dotted key paths of a catalog, flattened: { a: { b: "x" } } -> a.b */
export function flatten(obj: unknown, prefix = '', out: Map<string, string> = new Map()): Map<string, string> {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const p = prefix ? prefix + '.' + k : k;
      if (typeof v === 'string') out.set(p, v);
      else flatten(v, p, out);
    }
  }
  return out;
}

export const PLURAL = /_(zero|one|two|few|many|other)$/;
