/**
 * THE VENDORED i18next WORKS.
 *
 * The library is vendored under web/vendor/i18next and imported by relative
 * path, so this proves the import resolves under the test bundler and that the
 * two behaviours the app depends on hold: interpolation, and falling back to
 * English for a key a language has not translated.
 */
import test from 'node:test';
import assert from 'node:assert';
import i18next from '../vendor/i18next/i18next.js';
import { matchLanguage, LANGS } from '../src/i18n-langs.ts';
import { KEYS } from '../src/gen/appearance-tables.ts';
import { initI18n, t, tGo, tEnglish, setLanguage, currentLanguage, applyI18n, LANG_EVENT, countryName } from '../src/i18n.ts';
import { wireAppearance, syncAppearanceControls, languageOptions } from '../src/appearance.ts';
import enCatalog from '../locales/en.json';

test('vendored i18next translates and falls back', async () => {
  const i = i18next.createInstance();
  await i.init({
    lng: 'de',
    fallbackLng: 'en',
    resources: {
      en: { translation: { a: 'A {{n}}', b: 'B' } },
      de: { translation: { a: 'Ä {{n}}' } },
    },
  });
  assert.strictEqual(i.t('a', { n: 1 }), 'Ä 1');
  assert.strictEqual(i.t('b'), 'B');
});

test('matchLanguage picks the stored, then the browser, then English', () => {
  const cases: Array<[string | null, string[], string]> = [
    [null, ['de-AT', 'en'], 'de'],
    [null, ['pt-PT'], 'pt-BR'],
    [null, ['pt'], 'pt-BR'],
    [null, ['zh-TW'], 'en'],
    [null, ['zh-Hant-HK', 'ru'], 'ru'],
    [null, ['zh', 'en'], 'zh-CN'],
    [null, ['zh-SG'], 'zh-CN'],
    [null, ['zh-Hans-HK'], 'zh-CN'],
    [null, [], 'en'],
    ['uk', ['de'], 'uk'],
    ['fr', ['de'], 'de'],
    [null, ['EN-us'], 'en'],
  ];
  for (const [stored, browser, want] of cases) {
    assert.strictEqual(matchLanguage(stored, browser), want, JSON.stringify([stored, browser]));
  }
});

test('the language list and its storage key', () => {
  assert.strictEqual(LANGS[0].code, 'en');
  assert.strictEqual(LANGS.length, 10);
  assert.strictEqual(KEYS.lang, 'mikrodash_lang');
});

// ── The runtime ─────────────────────────────────────────────────────────────
// A hand-made environment, like appearance-font-default.test.ts: local storage,
// a fetch stub over an in-memory table of files, a window that is an
// EventTarget, and fake nodes answering the two attribute queries applyI18n uses.

type Cat = Record<string, unknown>;
const g = globalThis as Record<string, unknown>;
let store: Record<string, string> = {};
let served: Record<string, Cat> = {};
let fetched: string[] = [];
let warns = 0;
const docEl = { lang: '' };
const win = new EventTarget();

interface FakeNode {
  textContent: string;
  attrs: Record<string, string>;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
}
function node(attrs: Record<string, string>): FakeNode {
  return {
    textContent: '', attrs: { ...attrs },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return k in this.attrs ? this.attrs[k]! : null; },
  };
}
function rootOf(nodes: FakeNode[]) {
  return {
    querySelectorAll: (sel: string) => {
      const attr = sel.slice(1, -1);
      return nodes.filter(n => attr in n.attrs);
    },
  } as unknown as ParentNode;
}

function setup(browser: string[] = ['en']) {
  store = {}; served = {}; fetched = []; warns = 0; docEl.lang = '';
  g.localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
  };
  g.window = win;
  g.document = { documentElement: docEl, querySelectorAll: () => [] };
  Object.defineProperty(globalThis, 'navigator', { value: { languages: browser }, configurable: true });
  g.fetch = async (url: string) => {
    fetched.push(url);
    const body = served[url];
    if (!body) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
  console.warn = () => { warns++; };
}

const EN = { common: { save: 'Save', cancel: 'Cancel' }, x: 'Port {{name}}' };

test('falls back per key', async () => {
  setup(['de']);
  served['/locales/de.json'] = { common: { save: 'Speichern' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(currentLanguage(), 'de');
  assert.strictEqual(t('common.cancel' as never), 'Cancel');
});

test('an empty translation falls back', async () => {
  setup(['de']);
  served['/locales/de.json'] = { common: { save: '' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(t('common.save' as never), 'Save');
});

test('a failed fetch leaves English and no key', async () => {
  setup(['de']);
  g.fetch = async () => { throw new Error('offline'); };
  const got = await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(got, 'en');
  assert.strictEqual(currentLanguage(), 'en');
  assert.strictEqual(t('common.save' as never), 'Save');
  assert.strictEqual(warns, 1);
});

test('a language with one file missing is not loaded', async () => {
  setup(['de']);
  served['/locales/de.json'] = { common: { save: 'Speichern' } };
  const got = await initI18n(EN, '/locales/', ['{lng}', '{lng}-go']);
  assert.strictEqual(got, 'en');
  assert.strictEqual(t('common.save' as never), 'Save');
  assert.strictEqual(warns, 1);
  assert.deepStrictEqual(fetched.sort(), ['/locales/de-go.json', '/locales/de.json']);
});

test('English needs no fetch', async () => {
  setup(['en']);
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.deepStrictEqual(fetched, []);
  assert.strictEqual(docEl.lang, 'en');
});

test('tGo returns the translation or the English given', async () => {
  setup(['de']);
  served['/locales/de.json'] = {};
  served['/locales/de-go.json'] = { 'go.hello': 'Hallo {{n}}' };
  await initI18n(EN, '/locales/', ['{lng}', '{lng}-go']);
  assert.strictEqual(tGo('go.hello', 'Hello {{n}}', { n: 3 }), 'Hallo 3');
  assert.strictEqual(tGo('go.missing', 'Nothing {{n}}', { n: 3 }), 'Nothing 3');
});

test('tEnglish answers English whatever language is in force', async () => {
  setup(['de']);
  served['/locales/de.json'] = { common: { save: 'Speichern' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(t('common.save' as never), 'Speichern', 'German is not in force, so this proves nothing');
  assert.strictEqual(tEnglish('common.save' as never), 'Save');
  assert.strictEqual(tEnglish('x' as never, { name: 'ether1' }), 'Port ether1');
});

test('applyI18n sets text and attributes', async () => {
  setup(['de']);
  served['/locales/de.json'] = { common: { save: 'Speichern', cancel: 'Abbrechen' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  const b = node({ 'data-i18n': 'common.save' });
  b.textContent = 'Save';
  const input = node({ 'data-i18n-attr': 'placeholder:common.cancel;title:common.save' });
  applyI18n(rootOf([b, input]));
  assert.strictEqual(b.textContent, 'Speichern');
  assert.strictEqual(input.attrs['placeholder'], 'Abbrechen');
  assert.strictEqual(input.attrs['title'], 'Speichern');
});

test('setLanguage re-applies, persists and announces', async () => {
  setup(['en']);
  served['/locales/de.json'] = { common: { save: 'Speichern' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  const marker = node({ 'data-i18n': 'common.save' });
  (g.document as Record<string, unknown>).querySelectorAll = rootOf([marker]).querySelectorAll;
  let events = 0;
  win.addEventListener(LANG_EVENT, () => { events++; });
  await setLanguage('de');
  assert.strictEqual(marker.textContent, 'Speichern');
  assert.strictEqual(store[KEYS.lang], 'de');
  assert.strictEqual(docEl.lang, 'de');
  assert.strictEqual(events, 1);
  assert.strictEqual(currentLanguage(), 'de');
});

test('interpolated router data stays literal', async () => {
  setup(['en']);
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(t('x' as never, { name: '<b>&{{y}}' }), 'Port <b>&{{y}}');
});

test('overlapping language switches: the last request wins, whatever order the fetches finish', async () => {
  setup(['en']);
  served['/locales/de.json'] = { common: { save: 'Speichern' } };
  served['/locales/es.json'] = { common: { save: 'Guardar' } };
  await initI18n(EN, '/locales/', ['{lng}']);
  const release: Record<string, () => void> = {};
  const inner = g.fetch as (u: string) => Promise<unknown>;
  g.fetch = (u: string) => new Promise((res) => { release[u] = () => res(inner(u)); });
  const seen: string[] = [];
  win.addEventListener(LANG_EVENT, (e) => { seen.push((e as CustomEvent).detail); });
  const first = setLanguage('de');
  const second = setLanguage('es');
  release['/locales/es.json']!();
  await second;
  release['/locales/de.json']!();
  await first;
  assert.strictEqual(currentLanguage(), 'es');
  assert.strictEqual(docEl.lang, 'es');
  assert.strictEqual(store[KEYS.lang], 'es');
  assert.strictEqual(t('common.save' as never), 'Guardar');
  assert.deepStrictEqual(seen, ['es']);
});

// ── The picker in Settings > Appearance ──────────────────────────────────────

/** The Appearance panel's language box and one shell label, as far as the
 *  picker touches them: the select fills itself from LANGS and answers `change`. */
function pickerPage(): { select: Record<string, any>; options: { value: string; textContent: string }[]; label: FakeNode } {
  const options: { value: string; textContent: string }[] = [];
  const listeners: Record<string, () => void> = {};
  const select: Record<string, any> = {
    value: '',
    appendChild: (o: { value: string; textContent: string }) => { options.push(o); },
    addEventListener: (ev: string, fn: () => void) => { listeners[ev] = fn; },
    fire: (ev: string) => listeners[ev]?.(),
  };
  const label = node({ 'data-i18n': 'nav.dashboard' });
  label.textContent = 'Dashboard';
  const marked = rootOf([label]);
  // syncAppearanceControls reads the theme attributes of <html>.
  Object.assign(docEl, { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: () => {}, removeProperty: () => {} } });
  g.document = {
    documentElement: docEl,
    getElementById: (id: string) => (id === 'appearanceLanguage' ? select : null),
    querySelectorAll: (sel: string) => (sel.startsWith('[') ? marked.querySelectorAll(sel) : []),
    createElement: () => ({ value: '', textContent: '' }),
    addEventListener: () => {},
  };
  return { select, options, label };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('the picker lists every language and switches live', async () => {
  setup(['en']);
  served['/locales/de.json'] = { nav: { dashboard: 'Übersicht' } };
  await initI18n(enCatalog as Cat, '/locales/', ['{lng}']);
  const { select, options, label } = pickerPage();
  wireAppearance();

  assert.strictEqual(options.length, 10);
  assert.deepStrictEqual(options.map((o) => o.value), LANGS.map((l) => l.code));
  const labels = options.map((o) => o.textContent);
  assert.ok(labels.includes('Deutsch'));
  assert.ok(!labels.some((l) => /beta/i.test(l)), 'no language is labelled beta');
  assert.ok(labels.includes('English'), 'English carries no suffix');
  assert.deepStrictEqual(labels, languageOptions().map((o) => o.label));

  syncAppearanceControls();
  assert.strictEqual(select.value, 'en', 'the box shows the language in force');

  select.value = 'de';
  select.fire('change');
  await settle();
  assert.strictEqual(store[KEYS.lang], 'de');
  assert.strictEqual(label.textContent, 'Übersicht', 'a shell label is German');
  assert.strictEqual(select.value, 'de');
});

test('a language that cannot be fetched puts the picker back, and says so', async () => {
  setup(['en']);
  await initI18n(enCatalog as Cat, '/locales/', ['{lng}']);
  const { select } = pickerPage();
  // The notice dialog's frame (confirm.ts) is appended to <body>: record it.
  const shown: string[] = [];
  const doc = g.document as Record<string, unknown>;
  doc.createElement = () => ({ value: '', textContent: '', innerHTML: '', className: '', addEventListener: () => {}, querySelector: () => null, remove: () => {} });
  doc.body = { appendChild: (n: { innerHTML: string }) => { shown.push(n.innerHTML); } };
  wireAppearance();
  select.value = 'es';
  select.fire('change');
  await settle();
  assert.strictEqual(currentLanguage(), 'en');
  assert.strictEqual(select.value, 'en');
  assert.strictEqual(store[KEYS.lang], undefined);
  assert.strictEqual(shown.length, 1, 'a language that failed to load said nothing');
  assert.ok(shown[0]!.includes('Español could not be loaded'), 'the notice does not name the language: ' + shown[0]);

  // THE CONTROL: a language that loads shows no notice.
  served['/locales/de.json'] = { nav: { dashboard: 'Übersicht' } };
  select.value = 'de';
  select.fire('change');
  await settle();
  assert.strictEqual(currentLanguage(), 'de');
  assert.strictEqual(shown.length, 1, 'a language that loaded showed the failure notice');
});

test('a fetch that never answers leaves English within the timeout', async () => {
  setup(['de']);
  // Never resolves and ignores its signal: the race, not the abort, must end it.
  g.fetch = () => new Promise(() => {});
  const t0 = Date.now();
  const got = await initI18n(EN, '/locales/', ['{lng}'], 30);
  assert.strictEqual(got, 'en');
  assert.ok(Date.now() - t0 < 2000);
  assert.strictEqual(currentLanguage(), 'en');
  assert.strictEqual(t('common.save' as never), 'Save');
  assert.strictEqual(warns, 1);
});

test('countryName: English keeps the table, another language asks the browser, a code it lacks uses the table', async () => {
  setup(['de']);
  served['/locales/de.json'] = {};
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(countryName('DE', { DE: 'Germany' }), 'Deutschland');
  assert.strictEqual(countryName('QQ', { QQ: 'Nowhere' }), 'Nowhere', 'a code DisplayNames lacks must fall to the table');
  assert.strictEqual(countryName('QQ', {}), 'QQ');
  setup(['en']);
  await initI18n(EN, '/locales/', ['{lng}']);
  assert.strictEqual(countryName('DE', { DE: 'Germany' }), 'Germany');
});
