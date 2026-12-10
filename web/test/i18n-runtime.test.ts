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
