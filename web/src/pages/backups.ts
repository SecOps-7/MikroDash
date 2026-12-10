/**
 * The Backups page.
 *
 * A thin view over ONE server payload (`backups:state`): settings, summary and
 * history arrive together, so there is no order in which the parts can disagree
 * with each other.
 *
 * ── WRITE PERMISSION IS CARRIED, NOT INFERRED ───────────────────────────────
 *
 * `permitted` comes on the payload rather than being worked out from the role
 * here. The server decides; this only draws. That matters because "may
 * download" is a WRITE-level question - an export describes the whole network
 * and the binary carries every key on the device - and a page inferring it from
 * "can I see this page" would offer both to a viewer.
 *
 * ── A VIEWER GETS NO BUTTONS, NOT DISABLED ONES ─────────────────────────────
 *
 * There is nothing for them to try, so offering a control and then refusing is
 * just noise. Within the permitted case, buttons DIM rather than disappear as
 * the selection changes, because a control that vanishes as you tick boxes is
 * harder to find again than one that greys.
 */

import { fmtTs } from '../timefmt';
import { esc, el, fmtBytes } from '../dom';
import type { PillTone } from '../palette';
import type { Socket } from '../socket';
import type { StatePayload } from '../gen/payloads';
import type { HandEvents } from '../events-hand';
import { hunksHTML } from '../diffview';
import { askText, confirmAction } from '../confirm';
import { t, onLangChange } from '../i18n';

/** Every outcome the runner can record. An unknown one still renders. */
const OUTCOME: Record<string, { label: () => string; tone: PillTone }> = {
  changed: { label: () => t('pages.backups.stored'), tone: 'ok' },
  unchanged: { label: () => t('pages.backups.noChange'), tone: 'rx' },
  skipped: { label: () => t('pages.backups.skipped'), tone: 'warn' },
  failed: { label: () => t('pages.backups.failed'), tone: 'err' },
};

/** The schedule's word, from the Frequency options' own keys. */
function scheduleWord(s: string): string {
  switch (s) {
    case 'hourly': return t('pages.backups.hourly');
    case 'daily': return t('pages.backups.daily');
    case 'weekly': return t('pages.backups.weekly');
    case 'monthly': return t('pages.backups.monthly');
    default: return s.charAt(0).toUpperCase() + s.slice(1);
  }
}

const BTN = 'padding:.3125rem .5rem;font-size:.75rem;line-height:1.3333333333';

const ERRORS: Record<string, () => string> = {
  denied: () => t('pages.backups.errDenied'),
  'not-configured': () => t('pages.backups.errNotConfigured'),
  'not-found': () => t('pages.backups.errNotFound'),
  'confirm-mismatch': () => t('pages.backups.errConfirmMismatch'),
  'no-route-back': () => t('pages.backups.errNoRouteBack'),
  unavailable: () => t('pages.backups.errUnavailable'),
};

/** When a backup was taken, to the minute, in the display timezone. */
function fmtWhen(ts: number): string {
  return fmtTs(ts, false);
}

export function initBackupsPage(socket: Socket, isVisible: (page: string) => boolean): void {
  if (!el('bkTable')) return;

  let state: StatePayload | null = null;
  let busy = false;
  let pendingRestore: number | null = null;

  // IDS RATHER THAN ROW INDEXES, so a list that re-renders under a scheduled
  // run does not silently move the selection onto different backups.
  const picked = new Set<number>();
  // Which selected rows Restore could actually act on. Delete works on any row;
  // Restore needs one whose files are still on disk, so the two cannot share a
  // single "is it selected" answer.
  const restorable = new Set<number>();

  const pickBoxes = (): HTMLInputElement[] => {
    const table = el('bkTable');
    return table ? Array.from(table.querySelectorAll<HTMLInputElement>('[data-bk-pick]:not([disabled])')) : [];
  };

  /** Drop ids that have left the table entirely - deleted, or a router switch. */
  function prunePicked(st: StatePayload): void {
    const live = new Set((st.rows || []).map((r) => r.id));
    Array.from(picked).forEach((id) => { if (!live.has(id)) picked.delete(id); });
    restorable.clear(); // rebuilt as renderRows walks the rows
  }

  function renderSummary(st: StatePayload): void {
    const set = (id: string, v: string): void => { const e = el(id); if (e) e.textContent = v; };
    set('bkSumLast', fmtWhen(st.summary?.lastAt || 0));
    set('bkSumStored', String(st.summary?.stored || 0));
    set('bkSumBytes', fmtBytes(st.summary?.bytes || 0));
    set('bkSumSchedule', st.settings.enabled
      ? scheduleWord(st.settings.schedule)
      : t('pages.backups.off'));
    set('bkRouterName', st.label || '');
  }

  /**
   * An hourly backup that waits for 02:00 is a daily backup, so the time is not
   * offered for that frequency - greyed WITH THE REASON, rather than silently
   * accepted and then ignored by the scheduler.
   *
   * The hint names the clock, because "02:00" is meaningless until you know
   * whose 02:00. An empty timezone is the server's own.
   */
  function syncTime(st: StatePayload | null): void {
    const input = el<HTMLInputElement>('bkTime');
    const hint = el('bkTimeHint');
    if (!input || !hint) return;
    const hourly = el<HTMLSelectElement>('bkSchedule')?.value === 'hourly';
    input.disabled = hourly || !st?.permitted;
    if (hourly) { hint.textContent = t('pages.backups.notUsedHourly'); return; }
    if (!input.value) { hint.textContent = t('pages.backups.anyTime'); return; }
    const tz = st?.settings?.timezone;
    hint.textContent = tz ? t('pages.backups.tzTime', { tz }) : t('pages.backups.serverTime');
  }

  function renderSettings(st: StatePayload): void {
    const enabled = el<HTMLInputElement>('bkEnabled');
    if (enabled) enabled.checked = !!st.settings.enabled;
    const sched = el<HTMLSelectElement>('bkSchedule');
    if (sched) sched.value = st.settings.schedule;
    const time = el<HTMLInputElement>('bkTime');
    if (time) time.value = st.settings.time || '';
    const kc = el<HTMLInputElement>('bkKeepCount');
    if (kc) kc.value = String(st.settings.keepCount);
    const kd = el<HTMLInputElement>('bkKeepDays');
    if (kd) kd.value = String(st.settings.keepDays);
    const sec = el<HTMLInputElement>('bkSecrets');
    if (sec) sec.checked = !!st.settings.migrationExport;

    ['bkEnabled', 'bkSchedule', 'bkTime', 'bkKeepCount', 'bkKeepDays',
      'bkSecrets'].forEach((id) => {
      const e = el<HTMLInputElement>(id);
      if (e) e.disabled = !st.permitted;
    });
    syncTime(st);

    const actions = el('bkSettingsActions');
    if (actions) {
      actions.innerHTML = st.permitted
        ? '<button class="sbtn sbtn-primary" style="' + BTN + '" id="bkSave">' + esc(t('common.save')) + '</button>' : '';
      if (st.permitted) el('bkSave')?.addEventListener('click', saveSettings);
    }

    const hist = el('bkHistoryActions');
    if (hist) {
      // Restore and Delete lead; Back Up Now anchors the right-hand end, so the
      // button that needs no selection never changes state as rows are ticked.
      hist.innerHTML = st.permitted
        ? '<button class="sbtn sbtn-purple" style="' + BTN + '" id="bkRestore" disabled>' + esc(t('pages.backups.restore')) + '</button>' +
          '<button class="sbtn sbtn-danger" style="' + BTN + '" id="bkDelete" disabled>' + esc(t('common.delete')) + '</button>' +
          '<button class="sbtn sbtn-primary" style="' + BTN + '" id="bkRun"' + (busy ? ' disabled' : '') + '>' +
          esc(busy ? t('pages.backups.backingUp') : t('pages.backups.backUpNow')) + '</button>' : '';
      if (st.permitted) {
        el('bkRun')?.addEventListener('click', runNow);
        el('bkDelete')?.addEventListener('click', deleteSelected);
        el('bkRestore')?.addEventListener('click', restoreSelected);
      }
    }
  }

  function renderRows(st: StatePayload): void {
    const rows = st.rows || [];
    const badge = el('bkBadge');
    if (badge) badge.textContent = String(rows.length);
    const note = el('bkNote');
    if (note) {
      note.textContent = rows.length ? '' : t('pages.backups.noBackups');
      note.style.color = '';
    }

    const tbody = el('bkTable');
    if (!tbody) return;
    tbody.innerHTML = rows.map((r) => {
      const o = OUTCOME[r.outcome] || { label: () => r.outcome, tone: 'muted' as PillTone };
      const actions: string[] = [];
      if (r.stem && !r.pruned) {
        actions.push('<button class="sbtn sbtn-ghost" style="' + BTN +
          '" data-bk-diff="' + r.id + '">' + esc(t('pages.backups.changes')) + '</button>');
        if (st.permitted) {
          // PLAIN LINKS, so the browser saves the file rather than the page
          // having to hold several MB in memory to hand it over.
          const q = '?routerId=' + encodeURIComponent(st.routerId);
          actions.push('<a class="sbtn sbtn-ghost" style="' + BTN +
            '" href="/api/backups/' + r.id + '/rsc' + q + '">.rsc</a>');
          // ── ONLY WHEN THE ROW HAS ONE ───────────────────────────────
          //
          // Per ROW, not per router: switching the setting on does not
          // retrofit backups taken before it, so a link drawn from the
          // router's setting would 404 on every older row.
          if (r.hasSecrets) {
            actions.push('<a class="sbtn sbtn-ghost" style="' + BTN +
              '" title="' + esc(t('pages.backups.secretsTip')) + '" href="/api/backups/' + r.id + '/secrets' + q +
              '">.rsc (secrets)</a>');
          }
          actions.push('<a class="sbtn sbtn-ghost" style="' + BTN +
            '" href="/api/backups/' + r.id + '/backup' + q + '">.backup</a>');
        }
      } else if (r.pruned) {
        actions.push('<span class="muted-note">' + esc(t('pages.backups.pruned')) + '</span>');
      }

      const detail = r.error ? esc(r.error) : (r.stem ? esc(r.stem) : '');
      // EVERY row is selectable, because Delete clears the row itself and a row
      // with no files - an unchanged run, or one retention took - is still the
      // operator's to remove. Restore is the narrower action, so it is gated on
      // `restorable` rather than on the checkbox.
      const pickable = !!st.permitted;
      const canRestore = !!(r.stem && !r.pruned);
      if (canRestore) restorable.add(r.id);
      const isPicked = pickable && picked.has(r.id);

      return '<tr' + (isPicked ? ' class="bk-row-picked"' : '') + '>' +
        '<td class="text-center tbl-pick">' +
          '<input type="checkbox" class="bk-pick" data-bk-pick="' + r.id + '"' +
          (isPicked ? ' checked' : '') + (pickable ? '' : ' disabled') +
          ' aria-label="' + esc(t('pages.backups.selectThisRestorePoint')) + '">' +
        '</td>' +
        // The row id is what an audit entry names and what a support question
        // quotes - so it needs to be readable, not dug out of the DOM.
        '<td><span class="pill pill-rx">' + esc(String(r.id)) + '</span></td>' +
        '<td>' + esc(fmtWhen(r.takenAt)) +
          (detail ? '<div class="muted-note" style="font-size:.7rem">' + detail + '</div>' : '') + '</td>' +
        // ── A PRUNED ROW SAID "Stored", AND 3.3 MB ─────────────────────────
        //
        // `outcome` records what the RUN did and never changes afterwards, so a
        // row whose files retention has since removed went on reporting the
        // outcome of the day it ran: a green "Stored" badge and the size of a
        // file that no longer exists. The only thing saying otherwise was the
        // word "pruned" in the actions column.
        //
        // That is why "Keep at most 10" read as broken. This table is HISTORY
        // and legitimately holds more rows than there are restore points - the
        // summary card counts those correctly - but nine tombstones claiming to
        // be stored 3.3MB backups is not history, it is nine wrong rows. The
        // count in the header is the number of runs; the number of BACKUPS is
        // what the badges have to be honest about.
        //
        // The state is applied over the outcome rather than folded into
        // OUTCOME, because they answer different questions and both are worth
        // keeping: the run DID store something, and that something is gone now.
        '<td><span class="pill pill-' + (r.pruned ? 'muted' : o.tone) + '"' +
          (r.pruned ? ' title="' + esc(t('pages.backups.prunedTip')) + '"' : '') +
          '>' + esc(r.pruned ? t('pages.backups.pruned2') : o.label()) + '</span></td>' +
        '<td>' + esc(r.source === 'manual' ? (t('pages.backups.manual') + (r.actor ? ' · ' + r.actor : '')) : t('pages.backups.schedule')) + '</td>' +
        '<td>' + esc(r.osVersion || '-') + '</td>' +
        // NO SIZE ON A PRUNED ROW. The bytes are still in the record and are
        // still true of the past, but printing them here claims disk that has
        // been freed - and contradicts the Disk used card, which already counts
        // live rows only.
        '<td>' + (r.bytes && !r.pruned ? esc(fmtBytes(r.bytes)) : '-') + '</td>' +
        '<td class="text-end">' + actions.join(' ') + '</td>' +
      '</tr>';
    }).join('');
  }

  /**
   * Delete needs one or more; Restore needs EXACTLY ONE, because it replaces a
   * whole configuration and "which of these three?" has no sensible answer.
   */
  function syncBulk(): void {
    const n = picked.size;
    const del = el<HTMLButtonElement>('bkDelete');
    if (del) {
      del.disabled = n === 0 || busy;
      del.textContent = n > 1 ? t('pages.backups.deleteCount', { count: n }) : t('common.delete');
      del.title = n === 0 ? t('pages.backups.selectToDelete') : '';
    }
    const rst = el<HTMLButtonElement>('bkRestore');
    if (rst) {
      // Exactly one, AND that one has files. Selecting a row whose backup is
      // gone leaves nothing to restore from, so the button stays dim and says
      // which case it is.
      const only = n === 1 ? Array.from(picked)[0]! : null;
      const ok = only !== null && restorable.has(only);
      rst.disabled = !ok || busy;
      rst.title = n === 0 ? t('pages.backups.selectToRestore')
        : n > 1 ? t('pages.backups.restoreOne')
        : !ok ? t('pages.backups.noStoredBackup')
        : '';
    }
    const all = el<HTMLInputElement>('bkPickAll');
    if (all) {
      const boxes = pickBoxes();
      const on = boxes.filter((b) => b.checked).length;
      all.disabled = boxes.length === 0;
      all.checked = boxes.length > 0 && on === boxes.length;
      all.indeterminate = on > 0 && on < boxes.length;
    }
  }

  function render(): void {
    if (!state) return;
    // Before the rows, so a selection retention pruned under us is dropped
    // rather than left pointing at a row that no longer offers a checkbox.
    prunePicked(state);
    renderSummary(state);
    renderSettings(state);
    renderRows(state);
    // After renderSettings (which rebuilds the header buttons) and renderRows
    // (which rebuilds the boxes the select-all state is derived from).
    syncBulk();
  }

  function saveSettings(): void {
    socket.emit('backups:settings', {
      enabled: el<HTMLInputElement>('bkEnabled')?.checked,
      schedule: el<HTMLSelectElement>('bkSchedule')?.value,
      // SENT EVEN WHEN HOURLY DISABLED THE FIELD: a chosen time should survive
      // a trip through Hourly and back rather than being silently discarded.
      time: el<HTMLInputElement>('bkTime')?.value,
      keepCount: el<HTMLInputElement>('bkKeepCount')?.value,
      keepDays: el<HTMLInputElement>('bkKeepDays')?.value,
      migrationExport: el<HTMLInputElement>('bkSecrets')?.checked,
    });
  }

  function runNow(): void {
    busy = true;
    render();
    socket.emit('backups:run');
  }

  function deleteSelected(): void {
    if (!state || !picked.size) return;
    const ids = Array.from(picked);
    const msg = ids.length === 1
      ? t('pages.backups.deleteOneQ')
      : t('pages.backups.deleteManyQ', { count: ids.length });
    // BOTH HALVES GO - the files and the row listing them - so say so, and say
    // where the record does survive rather than implying nothing is kept.
    void confirmAction({
      title: ids.length === 1 ? t('pages.backups.deleteOneTitle') : t('pages.backups.deleteManyTitle'),
      message: msg + ' ' + t('pages.backups.deleteWarning'),
      confirmLabel: t('common.delete'), danger: true,
    }).then((yes) => {
      if (!yes) return;
      socket.emit('backups:delete', { ids });
      picked.clear();
      syncBulk();
    });
  }

  function restoreSelected(): void {
    if (picked.size !== 1) return;
    askRestore(Array.from(picked)[0]!, false);
  }

  /**
   * Restoring replaces the whole configuration and reboots, so the prompt says
   * so in those words and asks the operator to type the router's name - the same
   * confirmation a package upgrade requires.
   *
   * `acceptVersion` carries a second pass: the server refuses once on a RouterOS
   * version mismatch, and the answer to that question is what turns the refusal
   * into a go-ahead.
   */
  function askRestore(id: number, acceptVersion: boolean, versionNote?: string): void {
    if (!state) return;
    const lines = [
      t('pages.backups.restoreQ', { label: state.label }),
      t('pages.backups.restoreReplaces'),
      t('pages.backups.restoreLost'),
      t('pages.backups.restoreApiUser'),
    ];
    if (versionNote) lines.push(versionNote);
    void askText({
      title: t('pages.backups.restoreTitle'), message: lines.join(' '),
      label: t('pages.backups.typeName'), value: '', confirmLabel: t('pages.backups.restore'),
    }).then((answer) => {
      if (answer === null) return;
      socket.emit('backups:restore', { id, confirm: answer, acceptVersion: !!acceptVersion });
      pendingRestore = id;
    });
  }

  function renderDiff(d: HandEvents['backups:diff']): void {
    const title = el('bkDiffTitle');
    const summary = el('bkDiffSummary');
    const body = el('bkDiffBody');
    if (!title || !summary || !body) return;

    if (d.baseline) {
      title.textContent = t('pages.backups.firstBackup');
      summary.textContent = t('pages.backups.firstBackupNote');
      body.innerHTML = '<div class="bk-diff-empty">' + esc(t('pages.backups.noEarlierBackup')) + '</div>';
    } else if (d.truncated) {
      title.textContent = t('pages.backups.changes');
      summary.textContent = '';
      body.innerHTML = '<div class="bk-diff-empty">' + esc(t('pages.backups.tooWide')) + '</div>';
    } else if (!d.hunks.length) {
      title.textContent = t('pages.backups.changes');
      summary.textContent = '';
      body.innerHTML = '<div class="bk-diff-empty">' + esc(t('pages.backups.noDifferences')) + '</div>';
    } else {
      title.textContent = t('pages.backups.changes');
      summary.textContent = t('pages.backups.addedRemoved', { added: d.added ?? 0, removed: d.removed ?? 0 });
      body.innerHTML = hunksHTML(d.hunks);
    }
    el('bkDiffModal')?.classList.add('open');
  }

  // ── Wiring ────────────────────────────────────────────────────────────────

  socket.on('backups:state', (st) => {
    state = st;
    busy = st.running || false;
    render();
  });

  socket.on('backups:running', () => { busy = true; render(); });

  socket.on('backups:ran', () => {
    // A scheduled run finished while the page was open.
    if (isVisible('backups')) socket.emit('backups:list');
  });

  socket.on('backups:diff', renderDiff);

  socket.on('backups:restoring', () => {
    const n = el('bkNote');
    if (n) { n.textContent = t('pages.backups.sending'); n.style.color = ''; }
  });

  socket.on('backups:restored', () => {
    pendingRestore = null;
    const n = el('bkNote');
    if (n) {
      n.textContent = t('pages.backups.restoreStarted');
      n.style.color = '';
    }
  });

  socket.on('backups:error', (e) => {
    busy = false;
    render();
    if (e?.code === 'version-mismatch' && pendingRestore !== null) {
      // Asked once, then answered by re-submitting. The server refuses the first
      // attempt precisely so this sentence can name both versions.
      askRestore(pendingRestore, true,
        t('pages.backups.versionWarning', { was: e.was ?? '', now: e.now ?? '' }));
      return;
    }
    const note = el('bkNote');
    if (e?.code === 'serial-mismatch') {
      if (note) {
        note.textContent = t('pages.backups.serialMismatch', { was: e.was ?? '', now: e.now ?? '' });
        note.style.color = 'var(--accent-warn)';
      }
      pendingRestore = null;
      return;
    }
    pendingRestore = null;
    // The page's own note line is the sink: there is no global toast, and each
    // page surfaces its errors where the thing that failed is on screen.
    if (note) {
      note.textContent = (e?.code ? ERRORS[e.code]?.() : '') || e?.message || t('pages.backups.requestFailed');
      note.style.color = 'var(--accent-warn)';
    }
  });

  // Frequency drives whether the time applies at all, so re-evaluate as it
  // changes rather than only on the next payload from the server.
  document.addEventListener('change', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.id === 'bkSchedule' || target.id === 'bkTime') { syncTime(state); return; }

    // CHANGE, not click: a checkbox toggled by keyboard has to count too.
    if (target.id === 'bkPickAll') {
      const on = (target as HTMLInputElement).checked;
      pickBoxes().forEach((b) => {
        b.checked = on;
        const id = Number(b.getAttribute('data-bk-pick'));
        if (on) picked.add(id); else picked.delete(id);
        b.closest('tr')?.classList.toggle('bk-row-picked', on);
      });
      syncBulk();
      return;
    }
    if (target.hasAttribute?.('data-bk-pick')) {
      const id = Number(target.getAttribute('data-bk-pick'));
      const on = (target as HTMLInputElement).checked;
      if (on) picked.add(id); else picked.delete(id);
      target.closest('tr')?.classList.toggle('bk-row-picked', on);
      syncBulk();
    }
  });

  document.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.('[data-bk-diff]');
    if (!btn) return;
    ev.preventDefault();
    socket.emit('backups:diff', { id: Number(btn.getAttribute('data-bk-diff')) });
  });

  document.addEventListener('mikrodash:pagechange', (ev) => {
    if ((ev as CustomEvent).detail === 'backups') socket.emit('backups:list');
  });

  // A router switch makes every row on screen belong to the wrong device.
  // The table, buttons and notes are drawn in code, and applyI18n has just put
  // the template's own wording back on the hint beside Backup time.
  onLangChange(() => { if (state) render(); else syncTime(null); });

  socket.on('router:switched', () => {
    state = null;
    busy = false;
    // And every selected id belongs to the device we just left. The server
    // rejects a foreign id anyway (the row lookup is router-scoped), but leaving
    // them ticked would show Delete armed for rows no longer on screen.
    picked.clear();
    if (isVisible('backups')) socket.emit('backups:list');
  });
}
