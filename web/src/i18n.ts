// The translation runtime: one i18next instance, English always present.
//
// ── WHAT THE OPTIONS ARE FOR ────────────────────────────────────────────────
//
// `escapeValue: false` because t() returns plain text; anything that reaches
// innerHTML goes through esc() at the call site, as it always has. Escaping
// here as well would show "&amp;" in a textContent. For the same reason router
// data (names, comments, log text) must never be passed through t(): it is a
// variable at most, and a variable stays literal.
//
// `returnEmptyString: false` makes a blank translation fall back to English
// instead of rendering nothing; `returnNull: false` keeps the return a string.

import i18next from '../vendor/i18next/i18next.js';
import { KEYS } from './gen/appearance-tables.js';
import { matchLanguage, type LangCode } from './i18n-langs.js';

export type Catalog = Record<string, unknown>;

/** Dotted paths of the English catalog: the only strings t() accepts. */
type Paths<T> = {
  [K in keyof T & string]: T[K] extends Record<string, unknown> ? `${K}.${Paths<T[K]>}` : K;
}[keyof T & string];
/** A plural key is written once in a call (`t('a.b', { count })`) and stored as
 *  `a.b_one`, `a.b_other`: the call names the base, so the base is a key too. */
type PluralBase<K extends string> = K extends `${infer B}_${'zero' | 'one' | 'two' | 'few' | 'many' | 'other'}` ? B : never;
type AppPaths = Paths<typeof import('../locales/en.json')>;
type PublicPaths = Paths<typeof import('../locales/public/en.json')>;
/** The app's keys and the sign-in and share pages' (the public catalog): which
 *  catalog a bundle actually holds is the gate's business, not the type's. */
export type Key = AppPaths | PluralBase<AppPaths> | PublicPaths | PluralBase<PublicPaths>;

type Vars = Record<string, string | number>;
type Base = '/locales/' | '/locales/public/';

/** Where a language's files come from: `{lng}` in a stem is the language code.
 *  `headers` is read at fetch time, so a credential that is renewed is sent
 *  fresh (the shared page's view ticket). */
export interface Source { base: string; stems: readonly string[]; headers?: () => Record<string, string>;
  /** 'omit' for a document that must never lend its cookies to a request. */
  credentials?: RequestCredentials }

export const LANG_EVENT = 'mikrodash:langchange';

const inst = i18next.createInstance();
let ready = false;
let active: LangCode = 'en';
let sources: readonly Source[] = [];
let fetchTimeoutMs = 5000;
// Bumped by every language request; a request that is no longer the latest
// when its fetch returns must not change anything.
let request = 0;

/** Every read and write is guarded: Safari's private mode throws on both. */
function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* nothing to do about it */ }
}

/** Every file of a language, or null if any of them fails: a half-translated
 *  language would mix catalogs from different releases. */
async function load(code: LangCode): Promise<Catalog[] | null> {
  // A fetch that never answers must not hold the page invisible: past the
  // limit it counts as a failed fetch and the app stays in English. Raced as
  // well as aborted, so a fetch that ignores its signal cannot hold it either.
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctl.abort(); reject(new Error('timeout')); }, fetchTimeoutMs);
  });
  try {
    return await Promise.race([late, Promise.all(sources.flatMap((src) => src.stems.map(async (stem) => {
      const init: RequestInit = { signal: ctl.signal };
      if (src.headers) init.headers = src.headers();
      if (src.credentials) init.credentials = src.credentials;
      const res = await fetch(src.base + stem.replace('{lng}', code) + '.json', init);
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.json() as Catalog;
    })))]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Adds a language's files and makes it current. False leaves things as they were. */
async function activate(code: LangCode, token: number): Promise<boolean> {
  if (code !== 'en') {
    const files = await load(code);
    if (!files) return false;
    if (token !== request) return false;
    for (const f of files) inst.addResourceBundle(code, 'translation', f, true, true);
  }
  await inst.changeLanguage(code);
  active = code;
  return true;
}

function markLang(): void {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = active;
}

/** `timeoutMs` bounds each language fetch; a test passes a short one. `more`
 *  are further sources whose files must load too (all or nothing), for a page
 *  whose full catalog sits behind a credential. */
export async function initI18n(english: Catalog, root: Base, files: readonly string[], timeoutMs = 5000,
  more: readonly Source[] = []): Promise<LangCode> {
  fetchTimeoutMs = timeoutMs;
  sources = [{ base: root, stems: files }, ...more];
  active = 'en';
  const token = ++request;
  // With the catalog inline i18next sets itself up synchronously, so English works
  // from here on; the await only lets its promise settle. A test that does not
  // await initI18n can still read English straight away.
  const setup = inst.init({
    lng: 'en',
    fallbackLng: 'en',
    returnEmptyString: false,
    returnNull: false,
    interpolation: { escapeValue: false },
    resources: { en: { translation: english } },
  });
  ready = true;
  await setup;
  const want = matchLanguage(lsGet(KEYS.lang), (typeof navigator === 'undefined' ? [] : navigator.languages) ?? []);
  if (!(await activate(want, token)) && token === request) console.warn(`i18n: could not load ${want}, staying in English`);
  markLang();
  return active;
}

export function t(key: Key, vars?: Vars): string {
  return ready ? inst.t(key, vars ?? {}) : key;
}

/** A key's English, whatever language is in force: for recognising text the
 *  server wrote in English (a refusal that repeats the mapped sentence). Never shown. */
export function tEnglish(key: Key, vars?: Vars): string {
  return ready ? inst.t(key, { ...vars, lng: 'en' }) : key;
}

/** A string whose English lives in the Go source: the catalog key may be
 *  missing, in which case the English given is shown. */
export function tGo(key: string, english: string, vars?: Vars): string {
  return ready ? inst.t(key, { defaultValue: english, ...vars }) : english;
}

/** A key-safe segment for text that is not one: lower case, every run of
 *  characters outside a-z0-9 one hyphen. The same function as `slug` in
 *  cmd/i18ngen, which writes the keys this builds. */
export function keySlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function currentLanguage(): LangCode {
  return active;
}

const regionNames = new Map<string, Intl.DisplayNames | null>();

/** A country's name in the language in force. English keeps the app's own table
 *  (short names such as "DR Congo" that the browser would spell out); any other
 *  language asks the browser, and falls back to the table where it has no name. */
export function countryName(cc: string, english: Record<string, string>): string {
  const own = english[cc];
  if (active === 'en') return own || cc;
  if (!regionNames.has(active)) {
    try { regionNames.set(active, new Intl.DisplayNames([active], { type: 'region', fallback: 'none' })); } catch { regionNames.set(active, null); }
  }
  try { return regionNames.get(active)?.of(cc) || own || cc; } catch { return own || cc; }
}

/** Runs `fn` after every language change: for a module that builds words in
 *  code, to draw again what it drew. A no-op where there is no window (a test
 *  driving a module on its own). */
export function onLangChange(fn: () => void): void {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener(LANG_EVENT, fn);
}

/** False when this request's files could not be loaded and no later request
 *  replaced it: the app stays in the language it was in, and the caller says so. */
export async function setLanguage(code: LangCode): Promise<boolean> {
  const token = ++request;
  if (!(await activate(code, token))) {
    if (token !== request) return true;
    console.warn(`i18n: could not load ${code}`);
    return false;
  }
  if (token !== request) return true;
  applyI18n(document);
  markLang();
  lsSet(KEYS.lang, code);
  window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: code }));
  return true;
}

/** `data-i18n="key"` sets the text; `data-i18n-attr="attr:key;attr:key"` sets
 *  attributes. Keys are literals in markup, so they are looked up as given. */
export function applyI18n(root: ParentNode): void {
  for (const n of root.querySelectorAll('[data-i18n]')) {
    n.textContent = inst.t(n.getAttribute('data-i18n') ?? '');
  }
  for (const n of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of (n.getAttribute('data-i18n-attr') ?? '').split(';')) {
      const i = pair.indexOf(':');
      if (i > 0) n.setAttribute(pair.slice(0, i).trim(), inst.t(pair.slice(i + 1).trim()));
    }
  }
}
