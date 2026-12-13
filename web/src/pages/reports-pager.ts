// The one pager every Reports table uses.
//
// ── ONE MECHANISM, SIX TABLES ───────────────────────────────────────────────
//
// Ping and Bandwidth each had a copy of this, and the other four tables had
// none: Traffic drew all 11,300 rows of a week into the DOM, Alerts all 3,733.
// Every table now pages the same way, a hundred rows at a time, with the pager
// at the foot of its box and hidden while everything fits on one page.
//
// THE ELEMENT IDS FOLLOW ONE PATTERN, `rpt<Key>Scroll`, `rpt<Key>Pager`,
// `rpt<Key>PageInfo`, `rpt<Key>Prev` and `rpt<Key>Next`, so the markup of each
// table's box is the same apart from its key.

import { el } from '../dom';
import { t } from '../i18n';

/** Rows per page, on every Reports table. */
export const REPORT_PAGE_SIZE = 100;

export class ReportPager<T> {
  private rows: readonly T[] = [];
  private page = 0;

  /**
   * @param key  the id stem: `Ping` for `rptPingPager` and the rest.
   * @param draw draws one page of rows into the table body; an empty slice
   *             means the table has no rows at all.
   */
  constructor(private readonly key: string, private readonly draw: (slice: readonly T[]) => void) {}

  /** New rows, from a load or a sort: back to the first page. */
  set(rows: readonly T[]): void {
    this.rows = rows;
    this.page = 0;
    this.render();
  }

  /** Draw the current page again, as after a language change. */
  render(): void {
    const total = this.rows.length;
    const pages = total ? Math.ceil(total / REPORT_PAGE_SIZE) : 1;
    // CLAMPED HERE rather than on the click: a re-load can shrink the rows under
    // the page already shown, and this covers every route in.
    if (this.page >= pages) this.page = pages - 1;
    const start = this.page * REPORT_PAGE_SIZE;
    const scroller = el('rpt' + this.key + 'Scroll');
    if (scroller) scroller.scrollTop = 0; // a page starts at its first row, in the table's own scroll
    this.draw(this.rows.slice(start, start + REPORT_PAGE_SIZE));

    const pager = el('rpt' + this.key + 'Pager');
    if (pager) pager.style.display = total > REPORT_PAGE_SIZE ? '' : 'none';
    const info = el('rpt' + this.key + 'PageInfo');
    // `toLocaleString` on the count, so 12,345 rows reads as a number.
    if (info) info.textContent = t('pages.reports.pageOf', { page: this.page + 1, pages, rows: total.toLocaleString() });
    const prev = el<HTMLButtonElement>('rpt' + this.key + 'Prev');
    if (prev) prev.disabled = this.page === 0;
    const next = el<HTMLButtonElement>('rpt' + this.key + 'Next');
    if (next) next.disabled = this.page >= pages - 1;
  }

  /** Wire the two buttons. Once, at page start. */
  wire(): void {
    el('rpt' + this.key + 'Prev')?.addEventListener('click', () => {
      if (this.page > 0) {
        this.page--;
        this.render();
      }
    });
    el('rpt' + this.key + 'Next')?.addEventListener('click', () => {
      if (this.page < Math.ceil(this.rows.length / REPORT_PAGE_SIZE) - 1) {
        this.page++;
        this.render();
      }
    });
  }
}
