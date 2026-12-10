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

import { matchLanguage, LANGS } from '../src/i18n-langs.ts';
import { KEYS } from '../src/gen/appearance-tables.ts';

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
