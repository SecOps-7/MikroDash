// The Scheduled tab: what is set to be mailed out, and whether it worked.
//
// ── WHICH BUTTONS ARE WIRED, AND WHY THE REST ARE NOT ───────────────────────
//
// The server answers `permitted` - whether this principal may create a schedule
// - and the New/Edit/Send-now/Remove buttons are drawn only when it is true,
// exactly as the live page draws them.
//
// The rule this file has always followed is worth keeping: a button wired to a
// missing endpoint fails at the worst possible moment, so nothing is bound until
// the endpoint behind it exists. What changed is which endpoints exist. This
// header used to say "this port implements the READ endpoints; the write ones
// are a later slice", and that stopped being true - `internal/server/reports.go`
// registers POST, PUT and DELETE on `schedules`.
//
//   History      wired. A read.
//   Remove       wired. DELETE exists, and an enabled button that deletes
//                nothing is the worst of the four to leave dead.
//   Edit         WIRED. This said "NOT wired ... this port has no
//                `openSchedModal`" and was stale: `openSchedModal` is defined
//                below and fills every field, the delegated handler calls it
//                with the row, and the sched-form check covers the form
//                across five cases including edit and the reopen paths. Corrected
//                2026-08-25 - a stale blocker invites the next session to "fix"
//                working code.
//   Send now     WIRED, 2026-08-27. This said "RENDERED BUT DEAD ... there is no
//                Go handler for `schedules/{id}/run`, because it builds a report
//                and hands it to an SMTP server and neither the builder nor the
//                mailer is ported". Both were ported before this line was read
//                again: `internal/server/reports_run.go` serves the route with
//                `internal/reportpdf` and `internal/mailer` behind it. The
//                button was the only half still missing, and the two "options"
//                this used to weigh - hide it or leave it dead - were both moot.
//                Pinned by the sched-run check, 11 mutations.
//
//                THE THIRD STALE CLAIM IN THIS HEADER, after `rptSchedNew` and
//                the edit-modal note above it. All three were notes about
//                something MISSING, and a note about an absence has no gate:
//                nothing fails when the thing arrives. `attr-audit` recorded
//                `rs-run` as a gap and could not notice its REASON had expired,
//                which is the documented limit of that ledger.
//
// ── THE LIST IS NOT PART OF loadReports ─────────────────────────────────────
//
// It is configuration, not report data, and it must not be re-fetched every time
// somebody presses Load on a date range. The tab bar asks for it when the tab is
// opened, which is the live app's behaviour.

import { fmtTs } from '../timefmt';
import { esc, el, fmtBytes, renderSortHeader, sortRows, type SortCol, type SortState } from '../dom';
import { ReportPager } from './reports-pager';
import { confirmAction } from '../confirm';
import { t } from '../i18n';

export interface ScheduleRun {
  ran_at: number;
  outcome: string;
  recipients_n?: number;
  bytes?: number;
  error?: string | null;
}

export interface ScheduleRow {
  id: string;
  name: string;
  sections: string[];
  iface?: string;
  aggregate?: string;
  /**
   * The notification channel this report goes out through.
   *
   * IT REPLACED A `recipients` LIST. Who receives a notification is configured
   * on a channel and nowhere else, so the schedule names one and the channel's
   * To is the recipient list. The server carried every existing list onto a
   * channel on upgrade, one per distinct list, so nobody's report changed hands.
   */
  channelId: string;
  frequency: string;
  sendHour: number;
  enabled: boolean;
  disabledReason?: string | null;
  lastRun?: ScheduleRun | null;
}

interface SchedulePayload {
  ok?: boolean;
  schedules?: ScheduleRow[];
  smtpReady?: boolean;
  permitted?: boolean;
  /** The section vocabulary, sent by the server rather than hardcoded here so
   *  there is one definition of it - see the note in internal/server/reports.go. */
  sections?: string[];
  /** Which of those sections make the interface picker relevant. */
  needsInterface?: string[];
}

const API = '/api/reports/schedules';

const state = {
  rows: [] as ScheduleRow[],
  permitted: false,
  smtpReady: true,
  // Both arrive with the list and were being DISCARDED: the server has always
  // sent them and nothing here kept them, so the form had no vocabulary to draw.
  sections: [] as string[],
  needsInterface: [] as string[],
  // THE MAIL CHANNELS A SCHEDULE MAY USE. Loaded alongside the list rather than
  // when the dialog opens: the TABLE names each schedule's channel too, so the
  // page needs them to draw a row, not only to draw a form.
  channels: [] as MailChannel[],
};

/** One install-owned SMTP channel: a schedule can send through it. */
export interface MailChannel {
  id: string;
  name: string;
  enabled: boolean;
}

/** The row being edited, or null for a new schedule. */
let editing: ScheduleRow | null = null;
// What is drawn, kept so a language change can draw it again without asking.
let schedulesLoaded = false;
let runsShown: ScheduleRun[] | null = null;

/** A report section's name as the page words it; an id this build does not know stays as sent. */
function sectionName(sec: string): string {
  switch (sec) {
    case 'ping': return t('pages.reports.secPing');
    case 'traffic': return t('pages.reports.secTraffic');
    case 'bandwidth': return t('pages.reports.secBandwidth');
    case 'alerts': return t('pages.reports.secAlerts');
    case 'connectivity': return t('pages.reports.secConnectivity');
    default: return sec;
  }
}

/** A schedule's frequency in words. */
function frequencyName(freq: string): string {
  switch (freq) {
    case 'daily': return t('pages.reports.freqDaily');
    case 'weekly': return t('pages.reports.freqWeekly');
    case 'monthly': return t('pages.reports.freqMonthly');
    default: return freq;
  }
}

/** A last-run summary: when, and how it went. */
function fmtRun(r: ScheduleRun | null | undefined): string {
  if (!r) return '<span style="color:var(--text-muted)">-</span>';
  return '<span style="color:var(--text-muted)">' + esc(fmtTs(r.ran_at, false)) + '</span> ' + outcomePill(r.outcome);
}

/** A run's outcome as a pill, coloured the way Connectivity colours a state. */
function outcomePill(outcome: string): string {
  const kind = outcome === 'sent' ? 'pill-ok' : outcome === 'failed' ? 'pill-err' : 'pill-muted';
  return '<span class="pill ' + kind + ' pill-dot">' + esc(outcome) + '</span>';
}

// SORTABLE, as every other Reports table is. The sort keys are the words the
// cells show, so a column sorts the way it reads.
interface SchedView extends ScheduleRow { freqText: string; sectionsText: string; channelText: string; lastRanAt: number | null }

const SCHED_COLS: SortCol[] = [
  { key: 'name', label: () => t('common.name'), style: '' },
  { key: 'freqText', label: () => t('pages.reports.frequency'), style: '' },
  { key: 'sectionsText', label: () => t('pages.reports.sections'), style: '' },
  { key: 'channelText', label: () => t('pages.reports.channel'), style: '' },
  { key: 'lastRanAt', label: () => t('pages.reports.lastRun'), style: '' },
  { label: () => t('pages.reports.actions'), style: 'text-align:right' },
];
const schedSort: SortState = { col: 'name', dir: 'asc' };

export function renderSchedules(): void {
  const body = el('rptSchedTbody');
  const actions = el('rptSchedActions');
  if (!body) return;

  // Said at creation time rather than in a run row a month later.
  const notice = el('rptSchedNotice');
  if (notice) {
    notice.style.display = state.smtpReady ? 'none' : '';
    const nt = el('rptSchedNoticeText');
    if (nt) {
      nt.textContent = t('pages.reports.smtpNotConfigured');
    }
  }

  if (actions) {
    actions.innerHTML = state.permitted
      ? '<button class="sbtn sbtn-primary" id="rptSchedNew">' + esc(t('pages.reports.newScheduled')) + '</button>' : '';
  }

  if (!state.rows.length) {
    // THE EMPTY TEXT DIFFERS BY PERMISSION, which is not a flourish: "yet"
    // implies the reader could add one, and saying that to somebody who cannot is
    // an invitation to hunt for a button that is not there.
    schedPager.set([]); // hides the pager; the body is the message below
    body.innerHTML = '<tr><td colspan="6" class="tbl-empty">' +
      esc(state.permitted ? t('pages.reports.noSchedulesYet') : t('pages.reports.noSchedules')) + '</td></tr>';
    renderSortHeader('rptSchedThead', SCHED_COLS, schedSort, renderSchedules);
    return;
  }

  const view: SchedView[] = state.rows.map((r) => ({
    ...r,
    freqText: t('pages.reports.frequencyAt', { frequency: frequencyName(r.frequency), time: String(r.sendHour).padStart(2, '0') + ':00' }),
    sectionsText: r.sections.map(sectionName).join(', '),
    channelText: channelName(r.channelId),
    lastRanAt: r.lastRun ? r.lastRun.ran_at : null,
  }));
  schedPager.set(sortRows(view, schedSort.col, schedSort.dir));
  renderSortHeader('rptSchedThead', SCHED_COLS, schedSort, renderSchedules);
}

const schedPager = new ReportPager<SchedView>('Sched', (slice) => {
  const body = el('rptSchedTbody');
  if (!body) return;
  body.innerHTML = slice.map((r) => {
    const acts: string[] = [];
    if (state.permitted) {
      acts.push('<button class="sbtn sbtn-ghost is-sm" data-rs-edit="' + esc(r.id) + '">' + esc(t('common.edit')) + '</button>');
      acts.push('<button class="sbtn sbtn-ghost is-sm" data-rs-run="' + esc(r.id) + '">' + esc(t('pages.reports.sendNow')) + '</button>');
      acts.push('<button class="sbtn sbtn-ghost is-sm" data-rs-del="' + esc(r.id) + '">' + esc(t('pages.reports.remove')) + '</button>');
    }
    acts.push('<button class="sbtn sbtn-ghost is-sm" data-rs-runs="' + esc(r.id) + '">' + esc(t('pages.reports.history')) + '</button>');
    const why = r.disabledReason
      ? '<div class="bw-mac">' + esc(r.disabledReason) + '</div>' : '';
    return '<tr>' +
      '<td>' + esc(r.name) +
      (r.enabled ? '' : ' <span class="pill pill-muted">' + esc(t('pages.reports.off')) + '</span>') + why + '</td>' +
      '<td>' + esc(r.freqText) + '</td>' +
      '<td>' + esc(r.sectionsText) +
      (r.iface ? '<div class="bw-mac">' + esc(r.iface) + '</div>' : '') + '</td>' +
      // THE CHANNEL'S NAME, where a count of addresses used to be. The count
      // answered "how many" and never "who", which is the question an operator
      // actually has - and the channel is a thing they can open and read.
      //
      // A channel that has been DELETED leaves an id naming nothing, and the row
      // says so rather than rendering an empty cell: the schedule will skip
      // every period until it is pointed somewhere, and a blank column is how
      // that goes unnoticed.
      '<td>' + esc(r.channelText) + '</td>' +
      '<td>' + fmtRun(r.lastRun) + '</td>' +
      '<td style="text-align:right">' + acts.join(' ') + '</td>' +
      '</tr>';
  }).join('');
});

/** Fetch the list for the current router and draw it. */
export function loadSchedules(): void {
  const router = el<HTMLSelectElement>('rptRouter');
  if (!router?.value) return;
  fetch(API + '?routerId=' + encodeURIComponent(router.value), { credentials: 'same-origin' })
    .then((r) => r.json() as Promise<SchedulePayload>)
    .then((d) => {
      if (!d || !d.ok) return;
      state.rows = d.schedules || [];
      state.permitted = !!d.permitted;
      // `!== false` rather than truthiness: a server that omits the field should
      // not have its schedules declared undeliverable.
      state.smtpReady = d.smtpReady !== false;
      state.sections = d.sections || [];
      state.needsInterface = d.needsInterface || [];
      schedulesLoaded = true;
      renderSchedules();
    })
    .catch(() => { /* the rest of the page is unaffected */ });
  loadMailChannels();
}

/**
 * The mail channels a schedule may be sent through.
 *
 * FILTERED HERE AS THE SERVER FILTERS IT at write time - install-owned, SMTP -
 * so the picker cannot offer something the save would refuse. The two rules
 * agreeing is worth more than the filter being in one place, because the failure
 * when they disagree is a form that rejects the only option it showed.
 *
 * A failure leaves the list EMPTY rather than stale, and the picker says so. A
 * stale list offers channels that may have been deleted, which is how a schedule
 * ends up pointing at nothing.
 */
function loadMailChannels(): void {
  fetch('/api/notify-channels', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then((d: { channels?: Array<{ id: string; name: string; kind: string;
      owner: string; enabled: boolean }> }) => {
      state.channels = (d?.channels || [])
        .filter((c) => c.kind === 'smtp' && c.owner === '_install')
        .map((c) => ({ id: c.id, name: c.name, enabled: !!c.enabled }));
      renderSchedules();
    })
    .catch(() => { state.channels = []; });
}

/**
 * A channel's name for the table, by id.
 *
 * AN ID THAT NAMES NOTHING IS SAID OUT LOUD. The channel was deleted, the
 * schedule will skip every period until it is pointed somewhere, and an empty
 * cell is how that goes unnoticed for a month.
 */
function channelName(id: string): string {
  if (!id) return t('pages.reports.noChannel');
  const c = state.channels.find((x) => x.id === id);
  if (!c) return t('pages.reports.channelDeleted');
  return c.enabled ? c.name : t('pages.reports.nameOff', { name: c.name });
}

/**
 * Fill the dialog's channel picker, selecting `chosen`.
 *
 * A DELETED CHANNEL IS KEPT AS AN OPTION, labelled, rather than silently
 * replaced by whatever happens to be first. Dropping it would make an unrelated
 * edit - changing the send hour, say - quietly re-route the report, which is the
 * one thing this whole change exists to stop.
 */
function renderChannelPicker(chosen: string): void {
  const sel = el<HTMLSelectElement>('rs_channel');
  if (!sel) return;
  const opts = state.channels.map((c) =>
    '<option value="' + esc(c.id) + '">' + esc(c.enabled ? c.name : t('pages.reports.nameOff', { name: c.name }))
    + '</option>');
  if (chosen && !state.channels.some((c) => c.id === chosen)) {
    opts.unshift('<option value="' + esc(chosen) + '">' + esc(t('pages.reports.channelGone')) + '</option>');
  }
  if (opts.length === 0) {
    // NOT AN EMPTY SELECT. An empty control reads as "still loading"; this says
    // what is missing and where to fix it, and the save refuses it anyway.
    opts.push('<option value="">' + esc(t('pages.reports.noMailChannel')) + '</option>');
  }
  sel.innerHTML = opts.join('');
  // ── A NEW SCHEDULE TAKES THE FIRST CHANNEL, NOT NOTHING ───────────────
  //
  // `sel.value = ''` matches no option, so the select shows an empty box and
  // `selectedIndex` is -1. Saving then fails validation with "a schedule needs a
  // channel to send through" - a refusal the operator did nothing to earn, on a
  // form offering exactly one answer. Found by opening it; every test passed.
  //
  // Only when nothing is stored. An EDIT keeps what it had, including a channel
  // that has since been deleted, because silently moving it is the one thing
  // this change exists to stop.
  //
  // WRITTEN OUT RATHER THAN LEFT TO THE BROWSER. A real `<select>` selects its
  // first option on its own, so `sel.value = first` looks redundant - but that
  // is an implicit behaviour nothing here states, and the value is read back
  // when the form is saved. Saying it makes the saved body follow from this
  // function rather than from the DOM's defaults.
  const first = state.channels.find((c) => c.enabled) || state.channels[0];
  sel.value = chosen || (first ? first.id : '');
}

/**
 * Wire the History and Remove buttons.
 *
 * DELEGATED, because renderSchedules replaces the whole tbody. Edit and Send now
 * are deliberately left unbound - see the file header for which endpoint each is
 * waiting on.
 */
export function wireScheduleActions(): void {
  schedPager.wire();
  el('rptSchedTbody')?.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement | null;

    // Remove, checked first because it is the destructive one and must not fall
    // through to anything else.
    const del = target?.closest?.('[data-rs-del]') as HTMLElement | null;
    if (del) {
      const id = del.getAttribute('data-rs-del') || '';
      // The NAME comes from the row this page already holds, not from the
      // button, so the confirmation says what the operator is looking at rather
      // than an opaque id.
      const row = state.rows.find((r) => r.id === id);
      const router = el<HTMLSelectElement>('rptRouter');
      // ONE STATED DIFFERENCE. With no router selected the live app confirms and
      // then sends `?routerId=`, which the endpoint answers 400. This returns
      // first. Unreachable either way - the button is drawn from a list that
      // cannot load without a router - and pinned as a difference in
      // a Node-era check (since deleted) rather than quietly diverging.
      if (!row || !router?.value) return;
      const routerId = router.value;
      if (!(await confirmAction({ title: t('pages.reports.removeTitle'), message: t('pages.reports.removeMessage'),
        subject: row.name, confirmLabel: t('pages.reports.remove'), danger: true }))) return;
      void fetch(API + '/' + encodeURIComponent(id) + '?routerId=' +
        encodeURIComponent(routerId), { method: 'DELETE', credentials: 'same-origin' })
        // RELOADS ONLY ON SUCCESS, which is the live app's shape. An earlier
        // version of this reloaded on failure too and claimed that matched the
        // original - it does not. The live app does that for SEND NOW; its
        // Remove branch has no `.catch` at all.
        //
        // Not reloading is also the right answer on reflection: a DELETE that
        // failed leaves the schedule in place, and the row already on screen is
        // exactly what the server still holds. The empty catch is there only so
        // a network failure does not surface as an unhandled rejection, which
        // changes nothing an operator can see.
        .then(() => { loadSchedules(); })
        .catch(() => { /* the row on screen already reflects the server */ });
      return;
    }

    // ── SEND NOW ────────────────────────────────────────────────────────
    //
    // Drawn since Part 24 and bound only now: the endpoint it needs
    // (`POST schedules/{id}/run`) built a report and mailed it, and neither
    // half was ported. Both are - `internal/server/reports_run.go` with the
    // fpdf renderer and the mailer behind it - so the button is no longer a
    // dead control.
    const run = target?.closest?.('[data-rs-run]') as HTMLButtonElement | null;
    if (run) {
      // DISABLED AND RELABELLED BEFORE THE REQUEST, as the live handler does.
      // Not decoration: a send builds a document and talks to an SMTP server,
      // so it is the slowest button on the page, and without this an impatient
      // operator sends the same report three times.
      run.disabled = true;
      run.textContent = t('pages.reports.sending');
      // THE ID IS NOT GUARDED, and the neighbouring Remove branch's guard is
      // not a precedent for one here. There, an id nothing matches means no row
      // to name in the confirmation, so BOTH sides return; here the live app
      // sends `POST …//run` and lets the endpoint answer. An empty id is
      // unreachable - the attribute is drawn from the row this page rendered -
      // but a silent return where the original makes a request is a divergence
      // with nothing to buy it, and the sched-run check compares the
      // empty-id case for exactly that reason.
      const id = run.getAttribute('data-rs-run') ?? '';
      const router = el<HTMLSelectElement>('rptRouter');
      // The ROUTER guard stays, and it is the same stated difference the Remove
      // branch records: with no router the live app sends `routerId=` and the
      // endpoint answers 400. Pinned as a difference rather than quietly
      // diverging.
      if (!router?.value) return;
      // RELOADS ON BOTH OUTCOMES, and here that IS the live shape - unlike the
      // Remove branch above, which has no catch at all. The reason is in the
      // endpoint: a run that did not send answers 200 with `ok:false` and a
      // reason, and the reason reaches the operator through the run HISTORY
      // rather than through this response. So the reload is how the answer is
      // displayed, and it has to happen whether or not the send worked.
      //
      // The reload also restores the button: it is redrawn from the row, which
      // is why nothing here re-enables it by hand.
      void fetch(API + '/' + encodeURIComponent(id) + '/run?routerId=' +
        encodeURIComponent(router.value), { method: 'POST', credentials: 'same-origin' })
        .then(() => { loadSchedules(); })
        .catch(() => { loadSchedules(); });
      return;
    }

    const btn = target?.closest?.('[data-rs-runs]') as HTMLElement | null;
    if (!btn) return;
    const id = btn.getAttribute('data-rs-runs');
    const router = el<HTMLSelectElement>('rptRouter');
    if (!id || !router?.value) return;
    fetch(API + '/' + encodeURIComponent(id) + '/runs?routerId=' +
      encodeURIComponent(router.value), { credentials: 'same-origin' })
      .then((r) => r.json() as Promise<{ ok?: boolean; runs?: ScheduleRun[] }>)
      .then((d) => {
        const box = el('rptSchedRuns');
        if (!d || !d.ok || !box) return;
        runsShown = d.runs || [];
        drawRuns();
      })
      .catch(() => { /* leave whatever history is already shown */ });
  });
}

/** The run history under the table: drawn again on a language change. */
function drawRuns(): void {
  const box = el('rptSchedRuns');
  const runs = runsShown;
  if (!box || !runs) return;
  box.innerHTML = '<div class="bw-table-wrap"><table class="bw-table">' +
    '<thead><tr><th>' + esc(t('pages.reports.when')) + '</th><th>' + esc(t('pages.reports.result')) + '</th><th>' + esc(t('pages.reports.recipients')) + '</th><th>' + esc(t('pages.reports.size')) + '</th>' +
    '<th>' + esc(t('pages.reports.detail')) + '</th></tr></thead><tbody>' +
    (runs.length
      ? runs.map((r) =>
        '<tr><td style="color:var(--text-muted)">' + esc(fmtTs(r.ran_at, false)) + '</td>' +
        '<td>' + outcomePill(r.outcome) + '</td>' +
        '<td>' + esc(String(r.recipients_n ?? 0)) + '</td>' +
        // A zero size shows a dash rather than "0 B": a run that sent
        // nothing and one with no size recorded read the same to anybody
        // looking, and an absence says that better than a number.
        '<td>' + esc(r.bytes ? fmtBytes(r.bytes) : '-') + '</td>' +
        '<td class="bw-mac">' + esc(r.error || '') + '</td></tr>').join('')
      : '<tr><td colspan="5" class="tbl-empty">' + esc(t('pages.reports.noRuns')) + '</td></tr>') +
    '</tbody></table></div>';
}

/** Draws the schedules table and the history again, after a language change. */
export function relabelSchedules(): void {
  if (!schedulesLoaded) return;
  renderSchedules();
  drawRuns();
}

// ── The schedule form ───────────────────────────────────────────────────────
//
// New and Edit share it: the only difference is whether `editing` holds a row,
// which decides the title, the initial values and whether the save is a POST or
// a PUT.
//
// ── THE BODY DOES NOT CARRY routerId, AND THAT IS NOT AN OVERSIGHT ──────────
//
// The live payload puts `routerId` in the body. This port's endpoints take it
// from the QUERY and decode the body with `DisallowUnknownFields`, so sending it
// there would be rejected outright as a malformed request - the server's comment
// says why it refuses unknown fields: "a field the port does not know is a field
// the operator thinks they set".
//
// So the shape differs from the original's by exactly one key, in the direction
// the server requires. Everything else is the original's, field for field.

/** Which section toggles are ticked, in the order the form drew them. */
function chosenSections(): string[] {
  // `Array.from`, not spread: this project's tsconfig does not enable
  // downlevelIteration, so a NodeList is not spreadable here. Same result.
  return Array.from(document.querySelectorAll<HTMLInputElement>('[data-rs-sec]'))
    .filter((i) => i.checked)
    .map((i) => i.getAttribute('data-rs-sec') || '');
}

/**
 * The interface picker is only relevant to some sections.
 *
 * Which ones comes from the server's `needsInterface`, not from a list here -
 * the same reasoning as the section vocabulary itself.
 */
function syncIfaceVisibility(): void {
  const need = chosenSections().some((sec) => state.needsInterface.indexOf(sec) !== -1);
  const wrap = el('rs_ifaceWrap');
  if (wrap) wrap.style.display = need ? '' : 'none';
}

export function openSchedModal(row: ScheduleRow | null): void {
  editing = row;
  const title = el('rptSchedTitle');
  if (title) title.textContent = row ? t('pages.reports.editScheduledReport') : t('pages.reports.newScheduledReport');

  const name = el<HTMLInputElement>('rs_name');
  if (name) name.value = row ? row.name : '';
  const freq = el<HTMLSelectElement>('rs_frequency');
  if (freq) freq.value = row ? row.frequency : 'daily';
  const iface = el<HTMLInputElement>('rs_iface');
  if (iface) iface.value = row ? (row.iface || '') : '';
  renderChannelPicker(row ? row.channelId : '');
  const enabled = el<HTMLInputElement>('rs_enabled');
  // A NEW schedule defaults to enabled, matching the server's own default for an
  // absent `enabled` - see the pointer field in reports.ScheduleInput.
  if (enabled) enabled.checked = row ? !!row.enabled : true;
  const err = el('rs_error');
  if (err) err.style.display = 'none';

  // The hours are rebuilt on every open rather than once, because the original
  // does: it is twenty-four options and rebuilding costs nothing next to
  // remembering whether they are already there.
  const hour = el<HTMLSelectElement>('rs_hour');
  if (hour) {
    hour.innerHTML = '';
    for (let h = 0; h < 24; h++) {
      hour.insertAdjacentHTML('beforeend',
        '<option value="' + h + '">' + String(h).padStart(2, '0') + ':00</option>');
    }
    hour.value = String(row ? row.sendHour : 7);
  }

  const chosen = row ? row.sections : ['ping'];
  const secs = el('rs_sections');
  if (secs) {
    // A set chosen together: one `.ff-multi` box of checkboxes, the field's
    // control (app.css, FORM FIELDS).
    secs.innerHTML = state.sections.map((sec) =>
      '<label><input type="checkbox" data-rs-sec="' + esc(sec) + '"' +
      (chosen.indexOf(sec) !== -1 ? ' checked' : '') + '>' + esc(sectionName(sec)) + '</label>').join('');
  }
  syncIfaceVisibility();
  el('rptSchedModal')?.classList.add('open');
}

function schedError(message: string): void {
  const box = el('rs_error');
  if (!box) return;
  box.textContent = message;
  box.style.display = '';
}

function saveSchedule(): void {
  const router = el<HTMLSelectElement>('rptRouter');
  if (!router?.value) return;
  const body = {
    name: el<HTMLInputElement>('rs_name')?.value ?? '',
    frequency: el<HTMLSelectElement>('rs_frequency')?.value ?? '',
    sendHour: Number(el<HTMLSelectElement>('rs_hour')?.value ?? '0'),
    sections: chosenSections(),
    iface: el<HTMLInputElement>('rs_iface')?.value ?? '',
    // AN EMPTY VALUE IS SENT, not suppressed. The validator refuses it with a
    // message an operator can read ("a schedule needs a channel to send
    // through"), and pre-filtering here would move that refusal away from the
    // one place that owns it - which is the same reason the recipient list this
    // replaced was sent unfiltered.
    channelId: el<HTMLSelectElement>('rs_channel')?.value ?? '',
    enabled: !!el<HTMLInputElement>('rs_enabled')?.checked,
  };
  const q = '?routerId=' + encodeURIComponent(router.value);
  const url = editing ? API + '/' + encodeURIComponent(editing.id) + q : API + q;
  void fetch(url, {
    method: editing ? 'PUT' : 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
    .then((r) => r.json())
    .then((d) => {
      if (d && d.ok) {
        el('rptSchedModal')?.classList.remove('open');
        loadSchedules();
        return;
      }
      // The server's message where there is one: the validator writes for an
      // operator to read, and replacing it with a generic line would throw away
      // the only thing that says which field is wrong.
      schedError((d && d.error) || t('pages.reports.saveFailed'));
    })
    .catch(() => { schedError(t('pages.reports.saveFailed')); });
}

/** New, Edit, Save, and the section toggles that reveal the interface picker. */
export function wireScheduleForm(): void {
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest) return;
    if (target.closest('#rptSchedNew')) { openSchedModal(null); return; }
    if (target.closest('#rs_save')) { saveSchedule(); return; }
    const edit = target.closest('[data-rs-edit]') as HTMLElement | null;
    if (edit) {
      const id = edit.getAttribute('data-rs-edit') || '';
      const row = state.rows.find((r) => r.id === id);
      if (row) openSchedModal(row);
    }
  });

  // DELEGATED on `change`, because the toggles are rebuilt every time the form
  // opens and a listener bound to them would be lost with the markup.
  document.addEventListener('change', (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.hasAttribute?.('data-rs-sec')) syncIfaceVisibility();
  });
}
