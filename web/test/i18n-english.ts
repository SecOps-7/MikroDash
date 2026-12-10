// Injected (esbuild --inject) into a test's bundle of app code, so that code reads
// English as the app does once it has started: without a catalog t() answers with
// its own key. Not a test (no .test.ts suffix), and never part of the app.
import fs from 'node:fs';
import path from 'node:path';
import { initI18n } from '../src/i18n';

const ROOT = process.env.MIKRODASH_ROOT || process.cwd();
// With the catalog inline i18next sets itself up synchronously (see initI18n).
void initI18n(JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'locales', 'en.json'), 'utf8')) as Record<string, unknown>,
  '/locales/', ['{lng}']);
