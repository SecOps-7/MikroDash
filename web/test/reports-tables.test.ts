// Every table on the Reports page is built the same way, and this holds it.
//
// The six tabs drifted apart once already: two paged, four drew every row, one
// had no sortable headers and the loss colour on Ping never rendered. The rule
// is one box, one pager and one sort helper for every table, so a seventh tab
// that copies the markup and leaves something out fails here.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'page-reports.html'), 'utf8');

// ── 1. Every box has the same parts ──────────────────────────────────────────
const boxes = html.split('<div class="bw-table-wrap rpt-table-box">').slice(1);
assert.strictEqual(boxes.length, 6, `expected six table boxes, found ${boxes.length}`);
const keys: string[] = [];
for (const box of boxes) {
  const m = box.match(/<div class="rpt-table-scroll data-scroll" id="rpt(\w+)Scroll">/);
  assert.ok(m, 'a table box has no rpt<Key>Scroll');
  const k = (m as RegExpMatchArray)[1] as string;
  keys.push(k);
  for (const part of ['Pager', 'PageInfo', 'Prev', 'Next', 'Thead', 'Tbody']) {
    assert.ok(box.includes(`id="rpt${k}${part}"`), `the ${k} table has no rpt${k}${part}`);
  }
  // A static header must have as many columns as its empty row spans.
  const head = box.slice(box.indexOf('<thead>'), box.indexOf('</thead>'));
  const ths = (head.match(/<th[\s>]/g) || []).length;
  const span = box.match(/colspan="(\d+)" class="tbl-empty"/);
  assert.ok(span, `the ${k} table has no empty-state row`);
  assert.strictEqual(+(span as RegExpMatchArray)[1]!, ths, `the ${k} table's header has ${ths} columns and its empty row spans ${(span as RegExpMatchArray)[1]}`);
}

// ── 2. One pager, used by every table, and no other ─────────────────────────
const pages = path.join(ROOT, 'web', 'src', 'pages');
const src = fs.readdirSync(pages).filter((f) => /^reports-.*\.ts$/.test(f) && f !== 'reports-pager.ts')
  .map((f) => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
for (const k of keys) {
  assert.ok(src.includes(`new ReportPager<`) && new RegExp(`new ReportPager<\\w+>\\('${k}'`).test(src),
    `the ${k} table does not use ReportPager`);
  assert.ok(src.includes(`renderSortHeader('rpt${k}Thead'`), `the ${k} table's headers are not sortable`);
}
assert.ok(!/PAGE_SIZE\s*=/.test(src), 'a Reports table keeps its own page size again');

// ── 3. The pager pages, and hides when one page holds everything ────────────
const OUT = path.join(ROOT, 'web', 'dist', '_compare', 'reports-pager.cjs');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [path.join(pages, 'reports-pager.ts'), '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'),
    '--bundle', '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });

const els: Record<string, any> = {};
const mk = (id: string) => {
  const ls: Array<() => void> = [];
  return (els[id] = { id, style: {}, textContent: '', disabled: false, scrollTop: 9,
    addEventListener: (_: string, f: () => void) => ls.push(f), click: () => ls.forEach((f) => f()) });
};
['rptXScroll', 'rptXPager', 'rptXPageInfo', 'rptXPrev', 'rptXNext'].forEach(mk);
(global as any).document = { getElementById: (id: string) => els[id] || null };
const { ReportPager, REPORT_PAGE_SIZE } = require(OUT);
assert.strictEqual(REPORT_PAGE_SIZE, 100);

let drawn: number[] = [];
const p = new ReportPager('X', (slice: number[]) => { drawn = slice.slice(); });
p.wire();
p.set(Array.from({ length: 250 }, (_, i) => i));
assert.deepStrictEqual([drawn.length, drawn[0]], [100, 0]);
assert.strictEqual(els.rptXPager.style.display, '', 'the pager is hidden with 250 rows');
assert.strictEqual(els.rptXScroll.scrollTop, 0, 'a page does not start at its first row');
assert.ok(els.rptXPrev.disabled && !els.rptXNext.disabled);
els.rptXNext.click(); els.rptXNext.click(); els.rptXNext.click();
assert.deepStrictEqual([drawn.length, drawn[0]], [50, 200], 'the last page');
assert.ok(els.rptXNext.disabled && !els.rptXPrev.disabled);
p.set([1, 2, 3]);
assert.deepStrictEqual(drawn, [1, 2, 3], 'new rows start again at the first page');
assert.strictEqual(els.rptXPager.style.display, 'none', 'the pager shows for one page of rows');
console.log('reports-tables: ok');
