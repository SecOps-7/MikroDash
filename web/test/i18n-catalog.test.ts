/**
 * THE CATALOGS AND THE CODE AGREE.
 *
 * The English files under web/locales are the source of every key. These gates
 * pin both directions of the contract between them and the code: a key the code
 * uses that no file holds renders as its own dotted name, and a key no code uses
 * is a string somebody pays to translate for nothing.
 *
 * What they read: web/src only (see i18n-scan.ts). Nothing here scans web/test,
 * which quotes keys on purpose.
 *
 * `tGo` keys are not checked against en-go.json: that file is generated from the
 * Go declarations (cmd/i18ngen, whose `-check` keeps it current), and the English
 * is carried at the call site as the default, so a key missing from it is not a
 * failure there. The file itself is held to the same gates as the others.
 */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { LANGS } from '../src/i18n-langs.ts';
import { languageOptions } from '../src/appearance.ts';
import { LOCALES, PLURAL, flatten, lex, read, srcHtml, srcTs, walk } from './i18n-scan.ts';

const json = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8')) as unknown;
const EN_FULL = flatten(json(path.join(LOCALES, 'en.json')));
const EN_PUBLIC = flatten(json(path.join(LOCALES, 'public', 'en.json')));

// ── Which catalog a key belongs to ───────────────────────────────────────────
// The sign-in and share pages run before there is a session, so their strings
// live in the public catalog; everything else is served to signed-in users only.
function isPublicSource(file: string, key: string): boolean {
  return file.startsWith('entry/') || file === 'ui/login.html' || file === 'ui/share.html'
    || key.startsWith('login.') || key.startsWith('share.');
}

interface Use { key: string; file: string }

/** A call's key may be exact, or the base of plural forms (key_one, key_other). */
function exists(cat: Map<string, string>, key: string): boolean {
  return cat.has(key) || cat.has(key + '_other');
}

const T_CALL = /(?<![\w.$])t\(\s*(['"])([^'"\n]+)\1/g;

/** Every literal key the code uses: t('…') calls and data-i18n markup, in .ts and .html. */
function usedKeys(): Use[] {
  const uses: Use[] = [];
  for (const file of srcTs()) {
    if (file === 'i18n.ts') continue;
    const src = read(file);
    const { code, strings } = lex(src);
    // The key sits inside a string, which `code` has blanked: find the call in
    // `code` (so a comment or a string cannot fake one) and read the literal from `strings`.
    for (const m of code.matchAll(/(?<![\w.$])t\(\s*(['"])/g)) {
      const open = m.index! + m[0].length - 1;
      const s = strings.find((x) => x.at === open);
      if (s) uses.push({ key: s.body, file });
    }
    // data-i18n inside an HTML string literal.
    for (const s of strings) markupKeys(s.body, (k) => uses.push({ key: k, file }));
  }
  for (const file of srcHtml()) markupKeys(stripHtmlComments(read(file)), (k) => uses.push({ key: k, file }));
  return uses;
}

function stripHtmlComments(s: string): string {
  return s.replace(/<!--[\s\S]*?-->/g, '');
}

function markupKeys(text: string, add: (k: string) => void): void {
  for (const m of text.matchAll(/\bdata-i18n="([^"]+)"/g)) add(m[1]);
  for (const m of text.matchAll(/\bdata-i18n-attr="([^"]+)"/g)) {
    for (const pair of m[1].split(';')) {
      const i = pair.indexOf(':');
      if (i > 0) add(pair.slice(i + 1).trim());
    }
  }
}

test('every key used exists', () => {
  const missing: string[] = [];
  for (const u of usedKeys()) {
    const cat = isPublicSource(u.file, u.key) ? EN_PUBLIC : EN_FULL;
    if (!exists(cat, u.key)) missing.push(`${u.file}: ${u.key} (${cat === EN_PUBLIC ? 'public/en.json' : 'en.json'})`);
  }
  assert.deepStrictEqual(missing, [], 'keys used in web/src that their English file does not hold');
});

test('every English key is used', () => {
  const used = usedKeys();
  const unused: string[] = [];
  const check = (cat: Map<string, string>, name: string, isPublic: boolean) => {
    const keys = new Set(used.filter((u) => isPublicSource(u.file, u.key) === isPublic).map((u) => u.key));
    for (const k of cat.keys()) {
      const base = k.replace(PLURAL, '');
      if (!keys.has(k) && !keys.has(base)) unused.push(`${name}: ${k}`);
    }
  };
  check(EN_FULL, 'en.json', false);
  check(EN_PUBLIC, 'public/en.json', true);
  assert.deepStrictEqual(unused, [], 'English keys nothing in web/src uses');
});

test('t takes a literal first argument', () => {
  const bad: string[] = [];
  for (const file of srcTs()) {
    if (file === 'i18n.ts') continue;
    const { code } = lex(read(file));
    const lines = code.split('\n');
    lines.forEach((ln, i) => {
      // `t(` followed by anything but a quote: a variable, a template, a
      // concatenation. Keys are literals so this file can find every one of them.
      if (/(?<![\w.$])t\(\s*[^'"\s)\u0001]/.test(ln)) bad.push(`${file}:${i + 1}: ${read(file).split('\n')[i].trim()}`);
    });
  }
  assert.deepStrictEqual(bad, [], 't() with a first argument that is not a string literal');
});

test('nothing calls t at module top level', () => {
  // A call at column 0 runs when the module loads, before initI18n has: it
  // would freeze English into the page whatever the language.
  const bad: string[] = [];
  for (const file of srcTs()) {
    if (file === 'i18n.ts') continue;
    const src = read(file);
    const { code } = lex(src);
    const orig = src.split('\n');
    code.split('\n').forEach((ln, i) => {
      if (/^\S/.test(ln) && /(?<![\w.$])(t|tGo)\(/.test(ln)) bad.push(`${file}:${i + 1}: ${orig[i].trim()}`);
    });
  }
  assert.deepStrictEqual(bad, [], 't() or tGo() at column 0');
});

// ── Translation files ────────────────────────────────────────────────────────

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([^},\s]+)/g)].map((m) => m[1]).sort();
const baseOf = (k: string) => k.replace(PLURAL, '');

/** What is wrong with one translation file, given the English file it derives from. */
export function translationProblems(en: Map<string, string>, tr: Map<string, string>): string[] {
  const out: string[] = [];
  const enBases = new Set([...en.keys()].map(baseOf));
  for (const [k, v] of tr) {
    if (!enBases.has(baseOf(k))) { out.push(`${k}: not a key of the English file`); continue; }
    // A language has plural forms English lacks (ru: few, many), and those are
    // compared with English's "other"; every other key with its own English.
    const english = en.get(k) ?? en.get(baseOf(k) + '_other') ?? en.get(baseOf(k));
    if (english === undefined) continue;
    const want = placeholders(english).join(',');
    const got = placeholders(v).join(',');
    if (want !== got) out.push(`${k}: placeholders {{${got}}} but English has {{${want}}}`);
  }
  return out;
}

/** Plural suffixes per base key, for the plural-form gate. */
export function pluralProblems(lng: string, cat: Map<string, string>): string[] {
  const want = [...new Intl.PluralRules(lng).resolvedOptions().pluralCategories].sort().join(',');
  const forms = new Map<string, string[]>();
  for (const k of cat.keys()) {
    const m = PLURAL.exec(k);
    if (!m) continue;
    const b = baseOf(k);
    forms.set(b, [...(forms.get(b) ?? []), m[1]]);
  }
  const out: string[] = [];
  for (const [b, suffixes] of forms) {
    const got = suffixes.sort().join(',');
    if (got !== want) out.push(`${b}: has ${got}, ${lng} needs ${want}`);
  }
  return out;
}

/** Every catalog file with the language it is in and the English file it derives from. */
function catalogFiles(): { rel: string; lng: string; english: string }[] {
  const out: { rel: string; lng: string; english: string }[] = [];
  for (const rel of walk(LOCALES, LOCALES, (r) => r.endsWith('.json'))) {
    const dir = path.posix.dirname(rel);
    const stem = path.posix.basename(rel, '.json');
    const go = stem.endsWith('-go');
    const lng = go ? stem.slice(0, -3) : stem;
    out.push({ rel, lng, english: (dir === '.' ? '' : dir + '/') + (go ? 'en-go.json' : 'en.json') });
  }
  return out;
}

test('translations hold only English keys and its placeholders', () => {
  const problems: string[] = [];
  for (const f of catalogFiles()) {
    if (f.lng === 'en') continue;
    const enPath = path.join(LOCALES, f.english);
    if (!fs.existsSync(enPath)) { problems.push(`${f.rel}: its English file ${f.english} does not exist`); continue; }
    const p = translationProblems(flatten(json(enPath)), flatten(json(path.join(LOCALES, f.rel))));
    problems.push(...p.map((x) => `${f.rel}: ${x}`));
  }
  assert.deepStrictEqual(problems, []);
});

test('plural forms fit the language', () => {
  const problems: string[] = [];
  for (const f of catalogFiles()) {
    problems.push(...pluralProblems(f.lng, flatten(json(path.join(LOCALES, f.rel)))).map((x) => `${f.rel}: ${x}`));
  }
  assert.deepStrictEqual(problems, []);
});

// ── The list and the files ───────────────────────────────────────────────────
// The picker's half of "the list, the files and the picker agree" is the next
// test: the box in Settings has no options of its own, so LANGS is the only list.
//
// Languages in LANGS whose three files do not exist yet. Tasks 15 and 16 write
// them and shrink this list; it fails both ways, so a file landing without the
// list moving fails, and a code listed after its files exist fails.
const DRAFTS_PENDING: readonly string[] = ['pt-BR', 'es', 'id', 'de', 'ru', 'it', 'uk', 'pl', 'zh-CN'];

const filesOf = (code: string) => [`${code}.json`, `${code}-go.json`, `public/${code}.json`];

test('the language list and the files agree', () => {
  const have = new Set(catalogFiles().map((f) => f.rel));
  const problems: string[] = [];
  const codes = new Set(LANGS.map((l) => l.code as string));

  for (const code of DRAFTS_PENDING) if (!codes.has(code)) problems.push(`DRAFTS_PENDING names ${code}, which LANGS does not`);
  for (const l of LANGS) {
    if (l.code === 'en') continue;
    const files = filesOf(l.code);
    const present = files.filter((f) => have.has(f));
    if (DRAFTS_PENDING.includes(l.code)) {
      if (present.length) problems.push(`${l.code} is listed in DRAFTS_PENDING but ${present.join(', ')} exist: remove it from the list`);
    } else {
      const absent = files.filter((f) => !have.has(f));
      if (absent.length) problems.push(`${l.code} is not pending but ${absent.join(', ')} are missing`);
    }
  }
  // A file whose language LANGS does not offer would never be loaded.
  for (const f of catalogFiles()) if (!codes.has(f.lng)) problems.push(`${f.rel}: ${f.lng} is not in LANGS`);
  // English is the source: its three files must exist. en-go.json is generated
  // (cmd/i18ngen); the translations of it are held to it by the gates above.
  for (const f of ['en.json', 'en-go.json', 'public/en.json']) if (!have.has(f)) problems.push(`${f} is missing`);
  assert.deepStrictEqual(problems, []);
});

test('the English catalogs share no top-level key', () => {
  // main.ts and the share page spread the files into one object, so a name in
  // two of them would silently drop one.
  const owner = new Map<string, string>();
  const clash: string[] = [];
  for (const f of ['en.json', 'en-go.json', 'public/en.json']) {
    for (const k of Object.keys(json(path.join(LOCALES, f)) as object)) {
      if (owner.has(k)) clash.push(`${k}: ${owner.get(k)} and ${f}`);
      owner.set(k, f);
    }
  }
  assert.deepStrictEqual(clash, []);
});

test('the picker offers exactly the languages in the list', () => {
  const html = read('ui/page-settings.html');
  const m = /<select\b[^>]*\bid="appearanceLanguage"[^>]*>([\s\S]*?)<\/select>/.exec(html);
  assert.ok(m, 'page-settings.html has no #appearanceLanguage select');
  // An <option> written in the template would be a second list, free to drift.
  assert.ok(!/<option\b/.test(m[1]!), '#appearanceLanguage holds options in the template: appearance.ts fills it from LANGS');
  assert.deepStrictEqual(
    languageOptions(),
    LANGS.map((l) => ({ value: l.code, label: l.native + (l.beta ? ' (beta)' : '') })),
  );
  assert.strictEqual(languageOptions().length, LANGS.length);
});

test('the lexer reads code inside a template hole', () => {
  const src = 'const a = `x ${esc(t(\'a.b\'))} y ${n > 1 ? \'many\' : \'one\'} z`;\nconst re = /t\\(\'no\'/; // t(\'c.d\')';
  const { code, strings } = lex(src);
  assert.ok(/\bt\(/.test(code), 'the call inside ${...} is visible as code');
  assert.deepStrictEqual(strings.filter((x) => x.quote !== '`').map((x) => x.body), ['a.b', 'many', 'one']);
  assert.ok(!code.includes('c.d'), 'a comment stays blanked');
  assert.strictEqual(strings.find((x) => x.quote === '`')!.body.startsWith('x ${esc('), true, 'the template keeps its whole body');
});

// ── The gates themselves ─────────────────────────────────────────────────────
// A gate that cannot fail proves nothing, and the translation files they check
// do not exist yet, so their logic is exercised on made-up catalogs here.

test('the translation gate flags what it should', () => {
  const en = flatten({ a: 'Port {{name}}', n_one: 'One', n_other: '{{count}} things' });
  assert.deepStrictEqual(translationProblems(en, flatten({ a: 'Porta {{name}}', n_one: 'Uno', n_other: '{{count}} cosas' })), []);
  assert.deepStrictEqual(translationProblems(en, flatten({ n_few: '{{count}} x', n_many: '{{count}} y' })), []);
  assert.strictEqual(translationProblems(en, flatten({ zzz: 'x' })).length, 1, 'a key English lacks');
  assert.strictEqual(translationProblems(en, flatten({ a: 'Porta' })).length, 1, 'a dropped placeholder');
  assert.strictEqual(translationProblems(en, flatten({ a: 'Porta {{nome}}' })).length, 1, 'a renamed placeholder');
  assert.strictEqual(translationProblems(en, flatten({ a: 'Porta {{name}} {{extra}}' })).length, 1, 'an added placeholder');
});

test('the plural gate flags what it should', () => {
  assert.deepStrictEqual(pluralProblems('en', flatten({ n_one: 'a', n_other: 'b' })), []);
  assert.deepStrictEqual(pluralProblems('zh-CN', flatten({ n_other: 'b' })), []);
  assert.deepStrictEqual(pluralProblems('ru', flatten({ n_one: 'a', n_few: 'b', n_many: 'c', n_other: 'd' })), []);
  assert.strictEqual(pluralProblems('ru', flatten({ n_one: 'a', n_other: 'd' })).length, 1, 'ru needs few and many');
  assert.strictEqual(pluralProblems('zh-CN', flatten({ n_one: 'a', n_other: 'd' })).length, 1, 'zh-CN has only other');
});
