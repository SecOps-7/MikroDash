/**
 * A CUT TAB OR COUNT PILL CAN STILL BE READ (final i18n review, 2026-12-10).
 *
 * app.css ends a `.stab` or `.card-badge` in an ellipsis when its text (often a
 * translation longer than the English) is wider than its room. web/src/cut-title.ts
 * titles it with its whole text on hover. Pinned:
 *
 *   - a cut element gets its text as its title, read at hover time, so a later
 *     language change is followed;
 *   - an element that fits gets no title, and loses the one it was given once it
 *     fits again (the CONTROL: without it "always titled" would pass);
 *   - a title of the element's own (an area tab's RouterOS menu) is never touched.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.cut-title-entry.ts');
fs.writeFileSync(ENTRY, "export { cutTitle } from '../web/src/cut-title.js';\n");
const OUT = path.join(ROOT, 'testdata', '.cut-title.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
const { cutTitle } = require(OUT);
fs.rmSync(OUT, { force: true });

function node(text: string, scrollWidth: number, clientWidth: number, attrs: Record<string, string> = {}) {
  const a = new Map(Object.entries(attrs));
  return {
    textContent: text, scrollWidth, clientWidth,
    hasAttribute: (k: string) => a.has(k),
    getAttribute: (k: string) => a.get(k) ?? null,
    setAttribute: (k: string, v: string) => { a.set(k, v); },
    removeAttribute: (k: string) => { a.delete(k); },
  };
}

const tab = node(' Тест пропускной способности ', 240, 180);
cutTitle(tab);
assert.strictEqual(tab.getAttribute('title'), 'Тест пропускной способности', 'a cut tab was not titled with its text');

// A language change rewrites the text; the next hover reads it again.
tab.textContent = 'Bandbreitentest mit sehr langem Namen';
cutTitle(tab);
assert.strictEqual(tab.getAttribute('title'), 'Bandbreitentest mit sehr langem Namen', 'the title did not follow the new text');

// THE CONTROL: once it fits, the title it was given goes.
tab.textContent = 'Test';
tab.scrollWidth = 40;
cutTitle(tab);
assert.strictEqual(tab.getAttribute('title'), null, 'a tab that fits kept the tooltip it was given while cut');

const fits = node('12', 20, 30);
cutTitle(fits);
assert.strictEqual(fits.getAttribute('title'), null, 'a pill that fits was given a title');

const own = node('Routing-Tabellen und mehr', 240, 180, { title: '/routing/table' });
cutTitle(own);
assert.strictEqual(own.getAttribute('title'), '/routing/table', 'an element\'s own title was overwritten');
console.log('cut-title: a cut tab or pill is titled with its text, and only while cut');
