/**
 * A GENERATED PAGE'S COLUMN HEADERS KEEP THEIR ENGLISH (i18n, Task 11).
 *
 * The header was the camelCase column name split into words. It now comes from the
 * Go label in en-go.json (tGo), which is the same words for most columns and not
 * for a few (`proto` is "Protocol" in Go, "Proto" on the page). Those few have an
 * entry in SPLIT_HEADERS (area.ts) with a hand-written key. This reads the
 * generated areas, the Go labels and area.ts, and fails in BOTH directions: a
 * column whose Go label differs from the split name needs an entry, and an entry
 * for a column whose Go label already says the same is a stale excuse.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.area-columns-entry.ts');
fs.writeFileSync(ENTRY, "export { AREAS } from '../web/src/gen/areas.js';\n");
const OUT = path.join(ROOT, 'testdata', '.area-columns.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });
const { AREAS } = require(OUT);
fs.rmSync(OUT, { force: true });

const goLabels: Record<string, string> = {};
const flatten = (o: Record<string, unknown>, prefix: string): void => {
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string') goLabels[prefix + k] = v;
    else flatten(v as Record<string, unknown>, prefix + k + '.');
  }
};
flatten(JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'locales', 'en-go.json'), 'utf8')), '');
const areaSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages', 'area.ts'), 'utf8');
const entries = new Set([...areaSrc.matchAll(/^ {2}'([A-Za-z0-9]+\.[A-Za-z0-9]+)': \(\) => t\(/gm)].map((m) => m[1]!));

// The split the page used to draw: area.ts's columnLabel, copied here so a change to either shows.
const split = (name: string): string => {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const needed = new Set<string>();
const missing: string[] = [];
for (const a of AREAS) {
  for (const tb of a.tables) {
    for (const col of tb.columns) {
      const key = tb.resource + '.' + col;
      const go = goLabels['res.' + tb.resource + '.field.' + col + '.label'];
      if (go === undefined) { missing.push(key + ': no Go label'); continue; }
      if (go !== split(col)) {
        needed.add(key);
        if (!entries.has(key)) missing.push(key + ': Go label "' + go + '", the page said "' + split(col) + '"');
      }
    }
  }
}
assert.deepStrictEqual(missing, [], 'columns whose header would change its English: add them to SPLIT_HEADERS');
const stale = [...entries].filter((k) => !needed.has(k));
assert.deepStrictEqual(stale, [], 'SPLIT_HEADERS entries whose Go label already reads the same: delete them');
console.log('area-columns: ' + needed.size + ' split headers, every other column reads its Go label');
