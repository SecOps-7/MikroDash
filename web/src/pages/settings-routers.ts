/**
 * Settings → the routers table, and the way into the router modal.
 *
 * ── THIS IS THE MODAL'S ONLY OPENER, WHICH IS WHY IT MATTERS ────────────────
 *
 * `router-modal.ts` and `router-form.ts` have been fully ported and completely
 * unreachable: the Devices page has no edit affordance of its own, so wiring the
 * modal from there put a dialog on a page with no way to open it. The Edit
 * button in these rows is the live app's opener, and this module is what makes
 * two already-tested files reachable.
 *
 * ── THE ROW IS A STRING, AND THE BUTTONS CARRY THEIR OWN ARGUMENTS ──────────
 *
 * `data-rtr-id`, `data-rtr-action` and `data-rtr-label` - one delegated listener
 * on the tbody rather than a handler per row, so a re-render does not leak
 * listeners. `data-rtr-label` exists ONLY for the delete confirmation, which
 * names the router being destroyed; reading the label out of the row's DOM
 * instead would break the moment the first cell's markup changed.
 *
 * ── THE ACTIVE ROUTER CANNOT BE DISABLED ────────────────────────────────────
 *
 * Its toggle is rendered `disabled` with a title saying why. That is a UI
 * courtesy, not the enforcement - the server decides - but it is the difference
 * between a button that explains itself and one that fails.
 */

import { el, esc } from '../dom';
import { t, onLangChange } from '../i18n';
import { confirmAction, notice } from '../confirm';
import { onZtpState, ztpDeviceForRouter } from '../ztp-state';
import { initDeviceImport } from './device-import';
import { chooseDeviceType, initSwitchForm, openSwitchForm, type SwitchFormRow } from './switch-form';

export interface RouterRow {
  id: string;
  label?: string;
  name?: string;
  host?: string;
  model?: string;
  serial?: string;
  osVersion?: string;
  tls?: boolean;
  tlsInsecure?: boolean;
  disabled?: boolean;
  siteId?: string | null;
  siteIds?: string[];
  // A SwOS switch's record (#142): `kind` is "swos", the rest is its form's.
  kind?: string;
  scheme?: string;
  port?: number | string;
  username?: string;
  alertsEnabled?: boolean;
  reportingEnabled?: boolean;
}

/** Whether a row is a SwOS switch rather than a RouterOS router. */
export function isSwitchRow(r: RouterRow): boolean {
  return r.kind === 'swos';
}

export interface SiteName { name?: string }

/** The eight-column colspan of the empty state. Kept beside the row it must match. */
// TEN: the order column, then Site as its own column between Name and Status.
// The empty-state colspan reads this and the header in page-settings.html must
// agree.
// ELEVEN since the Type column (#142), between Name and Site.
export const ROUTER_TABLE_COLUMNS = 11;

/**
 * One row.
 *
 * `connState` is THREE-VALUED and the third value is not an error: `undefined`
 * means no status has arrived for this router yet, and it renders as an em dash
 * rather than as "Offline". A router nobody has heard from is not the same as
 * one known to be down, and showing the second for the first is how a healthy
 * fleet looks broken on first paint.
 */
export function renderRouterRow(
  r: RouterRow,
  activeId: string,
  status: Record<string, boolean | undefined>,
  sitesById: Record<string, SiteName>,
  primaryId = '',
  pos: { index: number; total: number } = { index: 0, total: 1 },
): string {
  const isSwitch = isSwitchRow(r);
  const isActive = !isSwitch && r.id === activeId;
  // ── ACTIVE AND PRIMARY ARE DIFFERENT FACTS ────────────────────────────
  //
  // ACTIVE is what THIS browser is looking at right now: client-side, changes
  // with the picker, and different in another tab. PRIMARY is the install's
  // choice of which router a fresh session opens on: server-side, the same for
  // everyone. They coincide most of the time, which is exactly why they were
  // one badge and why the one badge was wrong.
  const isPrimary = !isSwitch && !!primaryId && r.id === primaryId;
  const activeBadge = isActive ? '<span class="pill pill-rx">' + esc(t('pages.settings.routers.active')) + '</span>' : '';
  const primaryBadge = isPrimary ? '<span class="pill pill-warn" style="margin-right:.25rem" title="' + esc(t('pages.settings.routers.primaryTitle')) + '">' + esc(t('pages.settings.routers.primary')) + '</span>' : '';
  // ── MOVE ARROWS, NOT SORTING ──────────────────────────────────────────
  //
  // This table is ordered by the operator, so it does not sort: the rule the
  // Queues page already follows. The arrows are always DRAWN and the one at
  // each end is disabled rather than hidden, so the column keeps its width and
  // rows do not shift sideways as they move.
  const arrow = (dir: 'up' | 'down', glyph: string, off: boolean) =>
    '<button class="sbtn sbtn-ghost is-sm rtr-move" data-rtr-id="' + esc(r.id) + '"'
    + ' data-rtr-action="move" data-rtr-dir="' + dir + '"'
    + (off ? ' disabled' : '') + ' title="' + esc(dir === 'up' ? t('common.moveUp') : t('common.moveDown')) + '">' + glyph + '</button>';
  // A switch has no place in the router selector, so no order to move.
  const orderCell = isSwitch ? '<td class="rtr-order"></td>' : '<td class="rtr-order">'
    + arrow('up', '&#9650;', pos.index === 0)
    + arrow('down', '&#9660;', pos.index >= pos.total - 1)
    + '</td>';
  const typeCell = isSwitch
    ? '<span class="pill pill-alt" title="' + esc(t('pages.settings.routers.swosTitle')) + '">SwOS</span>'
    : '<span class="pill pill-rx">RouterOS</span>';
  // A router that came in by zero-touch provisioning says so, and how.
  const ztp = ztpDeviceForRouter(r.id);
  const ztpBadge = ztp ? '<span class="pill pill-alt" style="margin-left:.3rem" title="' +
    esc(ztp.mode === 'local' ? t('pages.settings.routers.ztpTitleLocal') : t('pages.settings.routers.ztpTitleTunnel')) + '">ZTP</span>' : '';
  const delBtn = '<button class="sbtn sbtn-danger is-sm" data-rtr-id="' + esc(r.id) + '" data-rtr-label="' + esc(r.label) + '" data-rtr-action="delete" title="' + esc(t('common.delete')) + '">&#128465;</button>';
  const toggleBtn = '<button class="sbtn sbtn-ghost is-sm"'
    + (isActive ? ' disabled title="' + esc(t('pages.settings.routers.cannotDisableActive')) + '"' : '')
    + ' data-rtr-id="' + esc(r.id) + '" data-rtr-action="toggle">'
    + esc(r.disabled ? t('pages.settings.routers.enable') : t('pages.settings.routers.disable')) + '</button>';
  const tlsBadge = isSwitch ? '<span style="color:var(--text-muted)">-</span>' : r.tls
    ? '<span class="pill pill-tx">TLS</span>'
    : '<span class="pill pill-warn">' + esc(t('pages.settings.routers.unencrypted')) + '</span>';
  const certNote = !isSwitch && r.tlsInsecure ? ' <span style="font-size:.6rem;color:var(--text-muted)">' + esc(t('pages.settings.routers.selfSigned')) + '</span>' : '';
  const connState = status[r.id];
  const badgeCls = connState === true ? 'pill-ok' : connState === false ? 'pill-err' : 'pill-muted';
  const badgeTxt = connState === true ? t('common.online') : connState === false ? t('common.offline') : '-';
  const statusCell = r.disabled
    ? '<span class="pill pill-warn" data-rtr-conn="' + esc(r.id) + '">' + esc(t('pages.settings.routers.disabledPill')) + '</span>'
    : '<span class="pill pill-dot ' + badgeCls + '" data-rtr-conn="' + esc(r.id) + '">' + esc(badgeTxt) + '</span>';
  // Identity is persisted on the router entry rather than read from the live
  // stats feed, so these stay populated while a router is offline or disabled.
  const unknown = '<span style="color:var(--text-muted)">-</span>';
  // Site membership goes UNDER the label rather than in its own column, so the
  // table keeps its eight columns and the empty-state colspan above stays right.
  // A site-less router renders nothing - an explicit "no site" chip on every row
  // would be noise for the installs that never create one.
  const siteNames = (Array.isArray(r.siteIds) ? r.siteIds : (r.siteId ? [r.siteId] : []))
    .map((id) => (sitesById && sitesById[id] ? sitesById[id].name : null))
    .filter(Boolean) as string[];
  // ── SITES ARE THEIR OWN COLUMN ────────────────────────────────────────
  //
  // They used to sit under the label inside the Name cell, which kept the table
  // at eight columns and made that cell carry three things at once: the name,
  // the ZTP badge, and now Primary and Active as well. A device in two sites
  // pushed its row taller than every other. A column of its own is what the
  // rest of this table already does with one fact per cell.
  const siteCell = siteNames.length
    ? '<div class="rtr-site-cell">' + siteNames.map((n) =>
        '<span class="pill pill-muted">' + esc(n) + '</span>').join('') + '</div>'
    : unknown;
  const modelCell = r.model ? esc(r.model) : unknown;
  const serialCell = r.serial ? '<span class="rtr-host">' + esc(r.serial) + '</span>' : unknown;
  const versionCell = r.osVersion ? '<span class="pill pill-alt">' + esc(r.osVersion) + '</span>' : unknown;
  return '<tr' + (r.disabled ? ' style="opacity:.55"' : '') + '>' +
    orderCell +
    '<td><div style="font-weight:600;font-size:.76rem">' + esc(r.label) + ztpBadge + '</div>' + primaryBadge + activeBadge + '</td>' +
    '<td>' + typeCell + '</td>' +
    '<td>' + siteCell + '</td>' +
    '<td>' + statusCell + '</td>' +
    '<td><span class="rtr-host">' + esc(r.host) + '</span></td>' +
    '<td>' + modelCell + '</td>' +
    '<td>' + serialCell + '</td>' +
    '<td>' + versionCell + '</td>' +
    '<td>' + tlsBadge + certNote + '</td>' +
    '<td style="text-align:right;white-space:nowrap">' +
      '<div style="display:flex;gap:.3rem;justify-content:flex-end">' +
        toggleBtn +
        '<button class="sbtn sbtn-ghost" data-rtr-id="' + esc(r.id) + '" data-rtr-action="edit">' + esc(t('common.edit')) + '</button>' +
        delBtn +
      '</div>' +
    '</td>' +
    '</tr>';
}

/** The whole tbody, including the empty state that tells a new install what to do. */
export function renderRouterTable(
  routers: RouterRow[],
  activeId: string,
  status: Record<string, boolean | undefined>,
  sitesById: Record<string, SiteName>,
  primaryId = '',
  switches: RouterRow[] = [],
): string {
  if (!routers.length && !switches.length) {
    return '<tr><td class="tbl-empty" colspan="' + ROUTER_TABLE_COLUMNS + '">' + esc(t('pages.settings.routers.noRouters')) + '</td></tr>';
  }
  // The position is passed IN rather than worked out per row, because the ends
  // of the list are what decide which arrow is disabled and only the caller
  // knows how long the list is.
  //
  // ONE TABLE FOR BOTH KINDS (#142): the routers in their order, then the SwOS
  // switches, each row saying which it is in the Type column.
  return routers.map((r, i) =>
    renderRouterRow(r, activeId, status, sitesById, primaryId, { index: i, total: routers.length }))
    .join('') + switches.map((r) => renderRouterRow(r, activeId, status, sitesById, primaryId)).join('');
}

/** The delete confirmation, which names what is about to be destroyed. */
export function deleteSwitchPrompt(label: string): string {
  return t('pages.settings.routers.deleteSwitchPrompt', { label });
}

export function deleteRouterPrompt(label: string): string {
  return t('pages.settings.routers.deleteRouterPrompt', { label });
}

/**
 * Repaint ONE badge in place, on `router:status`.
 *
 * ── WHY IN PLACE AND NOT A RE-RENDER ────────────────────────────────────────
 *
 * A status event arrives per router and can arrive often. Re-rendering the whole
 * tbody would rebuild every row and, more to the point, would throw away any
 * text selection or focus inside the table. The live app updates the one badge;
 * `data-rtr-conn` carries the router id for exactly this lookup, and porting the
 * attribute without this reader is what left the port rendering it and reading
 * nothing - the attr audit is what said so.
 *
 * ── IT DOES NOT PAINT A DISABLED ROW ───────────────────────────────────────
 *
 * The disabled badge carries `data-rtr-conn` too, so an unguarded selector
 * matched it and replaced "Disabled" with "Offline" - or worse, "Online" -
 * leaving a dimmed row with an Enable button and an Online badge until the next
 * full render put it back. A disabled router still has its session torn down and
 * re-established around a switch, and `router:status` is emitted per router
 * rather than only for enabled ones, so it fires in ordinary use.
 *
 * This was reproduced deliberately for two days and reported in
 * ../MikroDash/ToDo.md rather than quietly fixed, because a port that differed
 * from the app it replaces is the worse failure. Upstream fixed it in `d7529e0`
 * and this follows.
 *
 * RECORDING AND PAINTING ARE SEPARATE, which is the point. `main.ts` writes
 * `routerStatus[id]` before calling this, so re-enabling the router re-renders
 * from that map and shows the state it actually had rather than a dash.
 *
 * AN UNKNOWN ROUTER IS NOT PAINTED EITHER, matching the live expression
 * `(_r && !_r.disabled)`: a `find` that misses yields undefined, and the guard
 * is falsy, so nothing is written.
 */
export function updateRouterStatusBadge(routerId: string, connected: boolean): void {
  const row = deps?.routers().find((r) => r.id === routerId);
  if (!row || row.disabled) return;
  const badge = document.querySelector('[data-rtr-conn="' + routerId + '"]');
  if (!badge) return;
  badge.className = 'pill pill-dot ' + (connected ? 'pill-ok' : 'pill-err');
  badge.textContent = connected ? t('common.online') : t('common.offline');
}

export interface RouterTableDeps {
  routers: () => RouterRow[];
  activeId: () => string;
  // The install's choice of which router a fresh session opens on. A THUNK like
  // the rest: it changes when another admin ticks Primary elsewhere, and the
  // table must read it at paint time rather than capture it at mount.
  primaryId: () => string;
  status: () => Record<string, boolean | undefined>;
  sitesById: () => Record<string, SiteName>;
  openModal: (r: RouterRow | null) => void;
  // The SwOS switches (#142), listed after the routers. Optional, so a caller
  // with no switch list renders the routers alone.
  switches?: () => RouterRow[];
}

let deps: RouterTableDeps | null = null;

/** Repaint. Called on `routers:update` and on `router:active`, as the live app does. */
export function renderRoutersInto(): void {
  const tbody = el('rtrTbody');
  if (!tbody || !deps) return;
  tbody.innerHTML = renderRouterTable(deps.routers(), deps.activeId(), deps.status(),
    deps.sitesById(), deps.primaryId(), deps.switches?.() ?? []);
}

export function initSettingsRoutersTable(d: RouterTableDeps): void {
  deps = d;
  // The ZTP badge is drawn from provisioning's state, which can arrive after
  // the table.
  onZtpState(() => renderRoutersInto());
  // Every cell holds words, so a language change draws the rows again.
  onLangChange(renderRoutersInto);

  // ── THE ADD BUTTON, WHICH WAS BOUND NOWHERE AT ALL ────────────────────────
  //
  // `#rtrAddBtn` is rendered by `page-settings.html` and SHOWN by `caps.ts`
  // (`addRtr.style.display = cur.createRouters ? '' : 'none'`), so it sat on the
  // Devices tab enabled and inviting with no listener on it. Clicking it did
  // nothing and logged nothing.
  //
  // That made a NEW INSTALL A DEAD END. The setup overlay is the only other way
  // into the router modal, so an operator who dismissed it, or who reached
  // Settings before it appeared, had no route to adding their first router at
  // all. Reported on issue #124: "the button DOESNT work. cannot add any
  // device!!" - from someone who had just got the container running and created
  // an account.
  //
  // It was not a deliberate omission either, and nothing recorded it as one. The
  // audit that would have caught it computed its answer by reading the old
  // implementation directly, and was retired with that source on 2026-09-01.
  //
  // BOUND BEFORE THE `rtrTbody` GUARD BELOW, deliberately: Add does not need the
  // table, and the early return would otherwise take the button with it on any
  // markup where the tbody is absent.
  initSwitchForm();
  el('rtrAddBtn')?.addEventListener('click', () => {
    // A TYPE CHOICE FIRST (#142): a RouterOS router goes on to the router
    // modal, a SwOS switch to the switch form.
    //
    // NULL IS THE ADD FORM. `router-modal.ts` branches on exactly this: an edit
    // calls `gate.pass()` because its stored credentials already worked, while
    // an add must pass Test before Save is allowed.
    chooseDeviceType(() => d.openModal(null));
  });
  // Bulk import from a CSV (#150), the button beside Add.
  initDeviceImport();

  const tbody = el('rtrTbody');
  if (!tbody) return;

  // ONE delegated listener, registered once. The rows are replaced wholesale on
  // every repaint, so a listener per button would be re-attached to new nodes
  // each time and the old ones would go with their rows - which works, and
  // quietly costs a handler per row per repaint until it does not.
  tbody.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('[data-rtr-action]') as HTMLElement | null;
    if (!btn) return;
    const action = btn.dataset.rtrAction;
    const id = btn.dataset.rtrId || '';

    // ── MOVE ──────────────────────────────────────────────────────────
    //
    // Fire and forget: the server broadcasts `routers:update` when something
    // moved, and that is what repaints this table. Re-rendering from the reply
    // as well would paint the same rows twice, and painting from a LOCAL guess
    // at the new order would disagree with the file the moment two admins
    // clicked at once.
    if (action === 'move') {
      const dir = btn.dataset.rtrDir === 'up' ? 'up' : 'down';
      void fetch('/api/routers/' + encodeURIComponent(id) + '/move?dir=' + dir,
        { method: 'POST', credentials: 'same-origin' });
      return;
    }

    const sw = (d.switches?.() ?? []).find((x) => x.id === id);
    if (action === 'edit' && sw) {
      openSwitchForm(sw as SwitchFormRow);
      return;
    }
    if (action === 'edit') {
      const r = d.routers().find((x) => x.id === id);
      // NO FALLBACK to opening an empty modal. `openModal(null)` is the ADD
      // form, and a stale id silently offering to create a router is worse than
      // a button that does nothing.
      if (r) d.openModal(r);
      return;
    }

    if (action === 'toggle') {
      const rr = d.routers().find((x) => x.id === id) ?? sw;
      if (!rr) return;
      // The CURRENT value is read here, not carried in the markup: the row could
      // have been repainted by a `routers:update` between render and click.
      fetch('/api/routers/' + encodeURIComponent(id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ disabled: !rr.disabled }),
      })
        .then((res) => res.json())
        .then((j) => { if (!j.ok) void notice(t('pages.settings.routers.toggleFailed'), j.error || t('pages.settings.routers.toggleFailed')); })
        .catch(() => void notice(t('pages.settings.routers.toggleFailed'), t('pages.settings.routers.networkError')));
      return;
    }

    if (action === 'delete') {
      const label = btn.dataset.rtrLabel || id;
      void confirmAction({
        title: sw ? t('pages.settings.routers.deleteSwitchTitle') : t('pages.settings.routers.deleteRouterTitle'),
        message: (sw ? deleteSwitchPrompt(label) : deleteRouterPrompt(label)).replace(/\s*\n+\s*/g, ' '),
        confirmLabel: t('common.delete'), danger: true,
      }).then((yes) => {
        if (!yes) return;
        fetch('/api/routers/' + encodeURIComponent(id), {
          method: 'DELETE',
          credentials: 'same-origin',
        })
          .then((r) => r.json())
          .then((r) => { if (!r.ok) void notice(t('pages.settings.routers.deleteFailed'), t('pages.settings.routers.deleteFailedWhy', { reason: r.error || t('pages.settings.routers.unknownError') })); })
          .catch((e) => void notice(t('pages.settings.routers.deleteFailed'), t('pages.settings.routers.requestFailedWhy', { reason: String(e) })));
      });
    }
  });

  renderRoutersInto();
}
