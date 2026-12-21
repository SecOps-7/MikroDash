// The Add/Edit Router dialog's wiring.
//
// ── PLUMBING ONLY ───────────────────────────────────────────────────────────
//
// Every decision this dialog makes lives in a pinned pure function:
// `routerFormValues`, `collectRouterForm`, `seedGeoPicker`,
// `splitBw`/`joinBw`, `TestGate`, `testResultMessage` and
// `labelAfterTest` in router-form.ts, and the town picker - now mounted from
// the SHARED `mountCityPicker` in city-picker.ts, as the live app mounts it for
// this dialog and the site form alike. What is left here is
// elements, listeners and two fetches.
//
// ── WHY THE PICKER HAD TO COME FIRST ────────────────────────────────────────
//
// The save sends `geo: { place: picker.get() }`, and the store reads a null
// `place` as "clear the override". `CityPickerState.get()` returns null while
// the box is only PREVIEWING the automatic location - so an operator editing a
// label does not convert that location into a manual override. Wiring this
// dialog before that guard existed would have wiped a hand-set location on every
// unrelated edit, with nothing on screen to say so.

import { el, esc } from '../dom';
import { t } from '../i18n';
import {
  // `cityListHtml`, `shouldSearchCity`, `formatPlace` and `CITY_DEBOUNCE_MS` were
  // imported here while this file had its own picker wiring. They moved with it
  // into `mountCityPicker` on 2026-08-26. `CityPickerState` stays for the
  // fallback below, when the dialog's markup is absent.
  CityPickerState, mountCityPicker,
} from './city-picker';
import {
  TestGate, collectRouterForm, labelAfterTest, routerFormValues,
  seedGeoPicker, testResultMessage,
  storedSiteIds,
  type StoredRouter, type SiteRow,
} from './router-form';

/**
 * The stored record for whatever the modal currently has open, or undefined.
 *
 * Read at SAVE time rather than captured when the modal opened: membership is
 * edited in Access Management now, so another tab can change it underneath this
 * one, and a snapshot would write back a list that is already stale.
 *
 * `undefined` for a device this browser does not know is load-bearing -
 * `siteIdsForSave` turns that into an ABSENT `siteIds`, and the server reads
 * absent as "leave membership alone" where an empty array means "remove every
 * site".
 */
function storedRecord(routers: () => StoredRouter[]): StoredRouter | undefined {
  const id = el<HTMLInputElement>('rtrModalId')?.value.trim() || '';
  return id ? routers().find((r) => r.id === id) : undefined;
}

export function initRouterModal(opts: {
  sites: () => Record<string, SiteRow>;
  // The fleet as the page currently knows it, read at SAVE time rather than
  // captured when the modal opened. `siteIdsToSave` reorders the STORED
  // membership, and the store is what another tab's Access Management edit would
  // have changed underneath this one - a snapshot taken at open would then write
  // back a list that is already out of date.
  routers: () => StoredRouter[];
  // The install's primary device: the one a fresh session opens on. A thunk,
  // because another admin can change it while this modal is open.
  primaryId: () => string;
  onSaved: () => void;
}): { open: (router: StoredRouter | null) => void } {
  const gate = new TestGate();

  const v = <T extends HTMLElement = HTMLInputElement>(id: string): T | null => el<T>(id);
  const input = (id: string): HTMLInputElement | null => el<HTMLInputElement>(id);

  // ── the town picker ───────────────────────────────────────────────────────
  //
  // MOUNTED FROM THE SHARED FUNCTION, as the live app does - `_mountCityPicker`
  // (app.js:11225) serves this dialog and the site form alike. This file carried
  // its own copy for as long as it was the only caller; the site form made a
  // second one, and two implementations of one thing drift.
  //
  // The migration waited for the router-modal-picker check, which was
  // written and passing against the INLINE version first - six mutations killed
  // - so this change had something to be checked against rather than being an
  // unverifiable refactor of working code.
  //
  // ── NO `onChange`, AND THAT IS A CORRECTION ───────────────────────────────
  //
  // This file used to call `gate.invalidate()` when a town was picked, so
  // Test → pick a town → Save re-tested instead of writing. **The live app does
  // not do that**: `_geoPickerEnsure` mounts with `{ clearEl }` only
  // (app.js:8266), and so does the site form (app.js:5461) - nothing in the
  // original passes `onChange` at all. The location is not part of what
  // `/api/routers/test` checks, so there is nothing for a changed town to
  // invalidate.
  //
  // Found by a mutation that SURVIVED: deleting the `onChange` call from the
  // shared mount broke no gate, which sent me to the live source to ask what
  // should have been asserting it. The answer was that nothing should - the code
  // was the addition, not the test the gap. The option stays on
  // `mountCityPicker` because the live `_mountCityPicker` declares it too.
  const geoInput = el<HTMLInputElement>('rtrModalGeo');
  const geoList = el('rtrModalGeoList');
  const place = geoInput && geoList
    ? mountCityPicker(geoInput, geoList, { clearEl: el('rtrModalGeoClear') })
    : new CityPickerState();

  function paintBox(): void {
    const box = input('rtrModalGeo');
    if (box) box.value = place.text();
  }

  // ── mode ──────────────────────────────────────────────────────────────────
  function setMode(mode: string): void {
    const hidden = input('rtrModalMode');
    if (hidden) hidden.value = mode === 'poll' ? 'poll' : 'stream';
    el('rtrModalModeWrap')?.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-mode') === hidden?.value);
    });
  }
  el('rtrModalModeWrap')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest?.('[data-mode]') as HTMLElement | null;
    if (!b) return;
    e.preventDefault();
    setMode(b.getAttribute('data-mode') || 'stream');
  });

  // ── bandwidth units ───────────────────────────────────────────────────────
  //
  // ── THE PAIR OF TOGGLES WAS DRAWN AND BOUND TO NOTHING ────────────────────
  //
  // `.bw-unit-btn`, `.bw-unit-toggle`, `data-unit-for` and `data-val` appeared
  // in `shell.html` and in NO TypeScript file at all, so clicking Gbps or Mbps
  // did nothing: the hidden input kept whatever it had and the highlight never
  // moved. Reported on issue #124.
  //
  // TWO FAILURES, and the second is the quieter one. Clicking did nothing, which
  // is visible. But `open()` also writes the seeded unit into the hidden input
  // WITHOUT moving the highlight - so editing a router stored as 1500 Mbps drew
  // "Gbps" highlighted over a field that meant Mbps. The control disagreed with
  // the value it was displaying, and saving without touching it was correct
  // while the screen said otherwise. `setBwUnit` is therefore called from
  // `open()` as well as from the click, so one function owns both.
  //
  // Modelled on `setMode` directly below-ish: same delegated-click shape, same
  // `active` class, same hidden input carrying the value the collector reads.
  function setBwUnit(hiddenId: string, unit: string): void {
    // ANYTHING THAT IS NOT `mbps` IS `gbps`, matching `joinBw`, which multiplies
    // by 1000 only on an exact "gbps". A third value would otherwise highlight
    // nothing and save as Mbps.
    const val = unit === 'mbps' ? 'mbps' : 'gbps';
    const hidden = input(hiddenId);
    if (hidden) hidden.value = val;
    const wrap = document.querySelector<HTMLElement>(
      '.bw-unit-toggle[data-unit-for="' + hiddenId + '"]');
    wrap?.querySelectorAll<HTMLElement>('[data-val]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-val') === val);
    });
  }
  document.querySelectorAll<HTMLElement>('.bw-unit-toggle').forEach((wrap) => {
    wrap.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest?.('[data-val]') as HTMLElement | null;
      // `closest` climbs past this wrapper, so a click in one toggle could match
      // a `[data-val]` ancestor elsewhere. `contains` keeps each toggle to its own
      // buttons.
      if (!b || !wrap.contains(b)) return;
      e.preventDefault();
      setBwUnit(wrap.getAttribute('data-unit-for') || '', b.getAttribute('data-val') || 'gbps');
    });
  });

  // ── the router's identity ─────────────────────────────────────────────────
  //
  // RouterOS's System Identity, read from and written to the router itself (#97).
  // NOT the Display Name, which is MikroDash's label and lives in routers.json.
  // It is loaded when an existing device opens and written only after the device
  // save succeeds, so a refused name never loses the rest of the dialog's edits.
  let identityLoaded = '';

  // resetIdentity empties the field and forgets the name it was loaded with, so
  // nothing from the last device opened carries into the next. Adding a device
  // hides the field without reading anything, and it used to keep the previous
  // router's name, enabled, behind the hidden wrapper.
  function resetIdentity(hintText: string): void {
    identityLoaded = '';
    const box = input('rtrModalIdentity');
    if (box) {
      box.value = '';
      box.disabled = true;
    }
    const hint = el('rtrModalIdentityHint');
    if (hint) hint.textContent = hintText;
  }

  async function loadIdentity(id: string): Promise<void> {
    const box = input('rtrModalIdentity');
    const hint = el('rtrModalIdentityHint');
    resetIdentity(t('dialog.router.readingFromRouter'));
    if (!box) return;
    try {
      const r = await fetch('/api/routers/' + encodeURIComponent(id) + '/identity', { credentials: 'same-origin' });
      const j = r.ok ? await r.json() as { available?: boolean; name?: string } : null;
      // The dialog may have moved on to another device while this was in flight.
      if ((input('rtrModalId')?.value || '') !== id) return;
      if (j && j.available) {
        box.value = j.name || '';
        identityLoaded = j.name || '';
        box.disabled = false;
        if (hint) hint.textContent = t('dialog.router.identityHint');
      } else if (hint) {
        hint.textContent = r.status === 403
          ? t('dialog.router.notAllowed')
          : t('dialog.router.identityUnreachable');
      }
    } catch {
      if (hint) hint.textContent = t('dialog.router.identityUnread');
    }
  }

  function identityMessage(status: number, j: { code?: string; error?: string }): string {
    const codes: Record<string, string> = {
      'rate-limited': t('dialog.router.idRateLimited'),
      'outcome-unknown': t('dialog.router.idOutcomeUnknown'),
      unreachable: t('dialog.router.idUnreachable'),
      'read-failed': t('dialog.router.idReadFailed'),
      'router-denied': t('dialog.router.idRouterDenied'),
      'write-failed': t('dialog.router.idWriteFailed'),
    };
    // j.error is the server's own sentence and stays as it sent it.
    if (j.error) return t('dialog.router.savedIdentityError', { error: j.error });
    return t('dialog.router.savedIdentityMessage', { message: codes[j.code || ''] ||
      (status === 403 ? t('dialog.router.notAllowed') : t('dialog.router.identityNotChanged')) });
  }

  // ── open ──────────────────────────────────────────────────────────────────
  // TICKING ACTS AT ONCE, not on Save.
  //
  // Primary is its own endpoint - `POST /routers/{id}/activate`, which existed
  // long before this checkbox - and routing it through the modal's Save would
  // mean one control writing through two paths, with the tick silently lost if
  // the operator cancelled. Acting here also means the confirmation is the row
  // repainting behind the dialog.
  input('rtrModalPrimaryDevice')?.addEventListener('change', () => {
    const box = input('rtrModalPrimaryDevice');
    const id = input('rtrModalId')?.value || '';
    if (!box || !box.checked || !id) return;
    // Disabled straight away: there is no "no primary", so once this is ticked
    // the only way out is to tick another device.
    box.disabled = true;
    void fetch('/api/routers/' + encodeURIComponent(id) + '/activate',
      { method: 'POST', credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) { box.checked = false; box.disabled = false; return; }
        opts.onSaved();
      })
      .catch(() => { box.checked = false; box.disabled = false; });
  });

  function open(router: StoredRouter | null): void {
    const f = routerFormValues(router, opts.sites());
    const set = (id: string, val: string): void => { const n = input(id); if (n) n.value = val; };
    const check = (id: string, on: boolean): void => { const n = input(id); if (n) n.checked = on; };
    const title = el('rtrModalTitle');
    if (title) title.textContent = f.title;
    set('rtrModalId', f.id); set('rtrModalLabel', f.label);
    const identityWrap = el('rtrModalIdentityWrap');
    if (identityWrap) identityWrap.style.display = f.id ? '' : 'none';
    // ── PRIMARY ───────────────────────────────────────────────────────────
    //
    // EDITING ONLY. A device being added does not exist yet, so there is
    // nothing to make primary and no id to send; it can be ticked the moment
    // the Save lands and the row appears.
    //
    // It hides with the ROW, not with the identity field beside it: identity is
    // shown only for a device MikroDash can reach, and an unreachable device is
    // still one an operator may want opened at sign-in.
    const identityRow = el('rtrModalIdentityRow');
    if (identityRow) identityRow.style.display = f.id ? '' : 'none';
    const primaryBox = input('rtrModalPrimaryDevice');
    if (primaryBox) {
      const isPrimary = !!f.id && f.id === opts.primaryId();
      primaryBox.checked = isPrimary;
      // DISABLED WHEN TICKED, because there is no such state as "no primary":
      // clearing it would leave a fresh session with nowhere to open. Another
      // device is made primary by ticking THAT one, which moves the tick.
      primaryBox.disabled = isPrimary;
    }
    if (f.id) void loadIdentity(f.id);
    else resetIdentity('');
    // THE PRIMARY PICKER OFFERS ONLY THE SITES THIS DEVICE IS ALREADY IN, so it
    // cannot name one it does not belong to and no control here can add or
    // remove a membership by accident.
    //
    // A site deleted since the device was filed has no name to show and is left
    // OUT of the picker - but it is not dropped from the device: see
    // `siteIdsToSave`, which reorders the stored list rather than rebuilding it
    // from these options.
    const primary = el<HTMLSelectElement>('rtrModalPrimarySite');
    if (primary) {
      const all = opts.sites();
      primary.innerHTML = '<option value="">' + esc(t('dialog.router.noSiteOption')) + '</option>';
      (f.siteIds || []).filter((id) => all[id]).forEach((id) => {
        const o = document.createElement('option');
        o.value = id;
        o.textContent = all[id]!.name || id;
        primary.appendChild(o);
      });
      // The primary is the FIRST entry, which is the order the store keeps.
      primary.value = f.primarySite || (f.siteIds && f.siteIds[0]) || '';
    }
    set('rtrModalHost', f.host); set('rtrModalPort', f.port); set('rtrModalUser', f.username);
    set('rtrModalPass', '');
    const pass = input('rtrModalPass');
    if (pass) pass.placeholder = f.passPlaceholder;
    // A DEVICE ON A LOGIN PROFILE has no login of its own to edit: the profile
    // supplies it, and the server ignores these two fields for it. The note
    // says where the login is changed instead.
    const credRow = el('rtrModalCredRow');
    if (credRow) credRow.style.display = f.usesLoginProfile ? 'none' : '';
    const loginNote = el('rtrModalLoginNote');
    if (loginNote) loginNote.hidden = !f.usesLoginProfile;
    set('rtrModalIf', f.defaultIf); set('rtrModalPing', f.pingTarget);
    check('rtrModalTls', f.tls); check('rtrModalTlsInsecure', f.tlsInsecure);
    // ── THE API-SSL BUTTON ────────────────────────────────────────────────
    //
    // Only for a SAVED device - a new one has no id to act on and no
    // credentials stored to reach it with - and only when it is not already
    // there, because the one thing it could do for such a device is generate
    // two more RSA keys on it for nothing.
    const sslWrap = el('rtrApiSslWrap');
    if (sslWrap) {
      const already = f.tls && String(f.port) === '8729';
      sslWrap.style.display = f.id && !already ? '' : 'none';
    }
    check('rtrModalAlertsEnabled', f.alertsEnabled);
    check('rtrModalReportingEnabled', f.reportingEnabled);
    check('rtrModalAppClientsEnabled', f.appClientsEnabled);
    set('rtrModalDownThresh', String(f.downThreshold));
    // THROUGH `setBwUnit`, not `set`: the hidden input and the highlighted button
    // must move together, and writing the hidden one alone is the bug above.
    set('rtrModalBwDown', String(f.bwDown.value));
    setBwUnit('rtrModalBwDownUnit', f.bwDown.unit);
    set('rtrModalBwUp', String(f.bwUp.value));
    setBwUnit('rtrModalBwUpUnit', f.bwUp.unit);
    setMode(f.mode);

    const site = (router && router.siteId) ? (opts.sites()[router.siteId] || null) : null;
    const seed = seedGeoPicker(router?.geo as never, site);
    if (seed.mode === 'set') place.set(seed.value);
    else if (seed.mode === 'preview') place.preview(seed.value);
    else place.clear();
    paintBox();
    const hint = el('rtrModalGeoHint');
    if (hint) hint.innerHTML = seed.hint;


    void seedDashLayout(router);

    hideTestResult();
    // An EDIT starts ready - its stored credentials already worked. An ADD must
    // test first.
    if (router) gate.pass();
    el('rtrModalBg')?.classList.add('open');
    input('rtrModalHost')?.focus();
  }

  // ── THE DASHBOARD LAYOUT (#181) ──────────────────────────────────────────
  //
  // Filled from the library each time the dialog opens, and marked loaded
  // only once it is: `body()` sends the field only then, so a list that
  // failed to load cannot clear an assignment on save. A layout that has
  // been deleted is not offered and shows as None, which is how the server
  // reads it too.
  async function seedDashLayout(router: StoredRouter | null): Promise<void> {
    const row = el('rtrModalDashLayoutRow');
    const sel = el<HTMLSelectElement>('rtrModalDashLayout');
    if (!row || !sel) return;
    sel.dataset.loaded = '';
    row.style.display = 'none';
    if (!router || !router.id) return;
    try {
      const r = await fetch('/api/dashboard-layouts', { credentials: 'same-origin' });
      if (!r.ok) return;
      const d = await r.json() as { layouts?: { id: number; name: string }[] };
      sel.innerHTML = '<option value="0">' + esc(t('dashLayout.none')) + '</option>';
      for (const l of d.layouts || []) {
        const o = document.createElement('option');
        o.value = String(l.id);
        o.textContent = l.name;
        sel.appendChild(o);
      }
      const want = String(router.dashboardLayout || 0);
      sel.value = Array.from(sel.options).some((o) => o.value === want) ? want : '0';
      sel.dataset.loaded = '1';
      row.style.display = '';
    } catch { /* left hidden, and not sent */ }
  }

  // ── test and save ─────────────────────────────────────────────────────────
  function showTestResult(ok: boolean, msg: string): void {
    const box = el('rtrTestResult');
    if (!box) return;
    box.style.display = '';
    // `className` is REPLACED, not toggled, and the failure class is `err`.
    // I wrote `classList.toggle('ok'/'bad')` - wrong on both counts, and
    // `class-hook-audit` caught it because nothing styles `bad`. Replacing is
    // what the original does and it also clears whatever the previous result
    // left behind, which a toggle pair does not.
    box.className = 'rtr-test-result ' + (ok ? 'ok' : 'err');
    box.textContent = msg;
  }
  function hideTestResult(): void {
    const box = el('rtrTestResult');
    if (box) box.style.display = 'none';
  }

  function body(): Record<string, unknown> {
    const out = collectRouterForm({
      id: input('rtrModalId')?.value || '',
      label: input('rtrModalLabel')?.value || '',
      // The device's STORED membership, straight from the record this browser
      // holds - `collectRouterForm` reorders it and leaves it ABSENT when there
      // is no record. See `siteIdsForSave`.
      siteIds: storedSiteIds(storedRecord(opts.routers)),
      primarySite: el<HTMLSelectElement>('rtrModalPrimarySite')?.value || '',
      geoPlace: place.get(),
      host: input('rtrModalHost')?.value || '',
      port: input('rtrModalPort')?.value || '',
      username: input('rtrModalUser')?.value || '',
      password: input('rtrModalPass')?.value || '',
      defaultIf: input('rtrModalIf')?.value || '',
      pingTarget: input('rtrModalPing')?.value || '',
      tls: !!input('rtrModalTls')?.checked,
      tlsInsecure: !!input('rtrModalTlsInsecure')?.checked,
      bwDownRaw: input('rtrModalBwDown')?.value || '',
      bwDownUnit: input('rtrModalBwDownUnit')?.value || 'mbps',
      bwUpRaw: input('rtrModalBwUp')?.value || '',
      bwUpUnit: input('rtrModalBwUpUnit')?.value || 'mbps',
      alertsEnabled: !!input('rtrModalAlertsEnabled')?.checked,
      reportingEnabled: !!input('rtrModalReportingEnabled')?.checked,
      appClientsEnabled: !!input('rtrModalAppClientsEnabled')?.checked,
      downThresholdRaw: input('rtrModalDownThresh')?.value || '',
      mode: input('rtrModalMode')?.value || 'stream',
    });
    const lay = el<HTMLSelectElement>('rtrModalDashLayout');
    if (lay && lay.dataset.loaded === '1') out.dashboardLayout = Number(lay.value) || 0;
    return out;
  }

  async function runTest(data: Record<string, unknown>): Promise<boolean> {
    const r = await fetch('/api/routers/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin', body: JSON.stringify(data),
    });
    const j = await r.json() as { ok?: boolean; boardName?: string; error?: string };
    showTestResult(!!j.ok, testResultMessage(!!j.ok, j.boardName, j.error));
    if (j.ok) {
      gate.pass();
      const lbl = input('rtrModalLabel');
      if (lbl) lbl.value = labelAfterTest(lbl.value, j.boardName);
      return true;
    }
    return false;
  }

  v<HTMLButtonElement>('rtrModalTestBtn')?.addEventListener('click', async () => {
    const btn = v<HTMLButtonElement>('rtrModalTestBtn');
    const data = body();
    if (!data.host) { showTestResult(false, t('dialog.router.hostRequired')); return; }
    if (btn) { btn.disabled = true; btn.textContent = t('dialog.router.testing'); }
    hideTestResult();
    try { await runTest(data); } catch (e) { showTestResult(false, t('dialog.router.requestFailed', { error: String(e) })); }
    if (btn) { btn.disabled = false; btn.textContent = t('common.testConnection'); }
  });

  v<HTMLButtonElement>('rtrModalSaveBtn')?.addEventListener('click', async () => {
    const btn = v<HTMLButtonElement>('rtrModalSaveBtn');
    const data = body();
    if (!data.host) { showTestResult(false, t('dialog.router.hostRequired')); return; }
    if (btn) { btn.disabled = true; btn.textContent = gate.maySaveDirectly() ? t('dialog.router.saving') : t('dialog.router.testing'); }
    try {
      // SAVE ONLY AFTER A PASSING TEST. Credentials that were never tried
      // against the router they now name must not reach the store.
      if (!gate.maySaveDirectly() && !(await runTest(data))) return;
      const id = String(data.id || '');
      const r = await fetch(id ? '/api/routers/' + encodeURIComponent(id) : '/api/routers', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify(data),
      });
      if (!r.ok) { showTestResult(false, t('dialog.router.saveFailed')); return; }
      // THE IDENTITY GOES SECOND, and only when it changed and could be read.
      // A refusal keeps the dialog open with the device already saved.
      const identityBox = input('rtrModalIdentity');
      const wanted = (identityBox?.value || '').trim();
      if (id && identityBox && !identityBox.disabled && wanted && wanted !== identityLoaded) {
        const ir = await fetch('/api/routers/' + encodeURIComponent(id) + '/identity', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin', body: JSON.stringify({ name: wanted }),
        });
        const ij = await ir.json().catch(() => ({})) as { ok?: boolean; code?: string; error?: string };
        if (!ir.ok || !ij.ok) {
          showTestResult(false, identityMessage(ir.status, ij));
          opts.onSaved();
          return;
        }
        identityLoaded = wanted;
      }
      el('rtrModalBg')?.classList.remove('open');
      opts.onSaved();
    } catch (e) {
      showTestResult(false, t('dialog.router.requestFailed', { error: String(e) }));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = t('common.save'); }
    }
  });

  // ── AUTO SWITCH TO API-SSL ──────────────────────────────────────────────
  //
  // ITS OWN DIALOG, not `window.confirm`. This writes to the device - two RSA
  // keys, minutes of work on small hardware - and the browser prompt could say
  // what it was about to do but then vanished, leaving a button that looked
  // idle while the router ground away. So the dialog CONFIRMS, then STAYS OPEN
  // as the progress report, then becomes the result.
  //
  // It is not in the closable-modal list: while the device is generating keys
  // there is nothing to cancel, so Escape and a backdrop click must not take
  // it. Its own two buttons are the only way out and both are disabled for the
  // duration.
  {
    const dlg = () => el('apiSslModal');
    const show = (id: string, on: boolean): void => {
      const n = el(id);
      if (n) n.style.display = on ? (id === 'apiSslBusy' ? 'flex' : '') : 'none';
    };
    const busyText = (text: string): void => {
      const n = el('apiSslBusyText');
      if (n) n.textContent = text;
    };
    const enable = (on: boolean): void => {
      const go = el<HTMLButtonElement>('apiSslGo');
      const cancel = el<HTMLButtonElement>('apiSslCancel');
      if (go) go.disabled = !on;
      if (cancel) cancel.disabled = !on;
    };
    const result = (ok: boolean, msg: string): void => {
      const n = el('apiSslResult');
      if (!n) return;
      n.style.display = '';
      n.style.color = ok ? 'var(--accent-ok)' : 'var(--accent-err)';
      n.textContent = (ok ? '\u2713 ' : '\u2715 ') + msg;
    };

    el('rtrApiSslBtn')?.addEventListener('click', () => {
      const id = input('rtrModalId')?.value || '';
      if (!id) return;
      const name = el('apiSslDevice');
      if (name) name.textContent = input('rtrModalLabel')?.value || t('dialog.apiSsl.thisDevice');
      show('apiSslBusy', false);
      show('apiSslResult', false);
      show('apiSslWhat', true);
      enable(true);
      const go = el<HTMLButtonElement>('apiSslGo');
      const cancel = el<HTMLButtonElement>('apiSslCancel');
      // RESTORED, not assumed: a previous success HID this button and renamed
      // Cancel, so reopening without resetting both leaves a dialog whose only
      // action is gone.
      if (go) { go.textContent = t('dialog.apiSsl.switchToApiSsl'); go.style.display = ''; }
      if (cancel) cancel.textContent = t('common.cancel');
      dlg()?.classList.add('open');
    });

    el('apiSslCancel')?.addEventListener('click', () => {
      dlg()?.classList.remove('open');
    });

    el('apiSslGo')?.addEventListener('click', () => {
      const id = input('rtrModalId')?.value || '';
      if (!id) return;
      const go = el<HTMLButtonElement>('apiSslGo');
      // ── IN PROGRESS ────────────────────────────────────────────────────
      enable(false);
      show('apiSslResult', false);
      show('apiSslBusy', true);
      busyText(t('dialog.router.apiSslBusy'));

      void fetch('/api/routers/' + encodeURIComponent(id) + '/api-ssl',
        { method: 'POST', credentials: 'same-origin' })
        .then((r) => r.json().then((d: { ok?: boolean; error?: string; message?: string }) =>
          ({ ok: r.ok, d })))
        .then(({ ok, d }) => {
          show('apiSslBusy', false);
          enable(true);
          if (ok && d.ok) {
            show('apiSslWhat', false);
            result(true, d.message || t('dialog.router.apiSslDone'));
            // The dialog stays open on the RESULT. Cancel becomes Close, and
            // the device dialog behind it is refreshed from the record the
            // server just moved rather than patched here.
            if (go) go.style.display = 'none';
            const cancel = el<HTMLButtonElement>('apiSslCancel');
            if (cancel) cancel.textContent = t('common.close');
            opts.onSaved();
            el('rtrModalBg')?.classList.remove('open');
            return;
          }
          result(false, d.error || t('dialog.router.apiSslFailed'));
          // RETRYABLE: the enrolment picks up whatever it already finished, so
          // a second press is cheap rather than two more keys.
          if (go) go.textContent = t('dialog.router.tryAgain');
        })
        .catch((e) => {
          show('apiSslBusy', false);
          enable(true);
          result(false, t('dialog.router.apiSslRequestFailed', { error: String(e) }));
          if (go) go.textContent = t('dialog.router.tryAgain');
        });
    });
  }

  // Any edit invalidates a passing test - see TestGate.
  for (const id of ['rtrModalHost', 'rtrModalPort', 'rtrModalUser', 'rtrModalPass', 'rtrModalGeo']) {
    input(id)?.addEventListener('input', () => { if (gate.invalidate()) hideTestResult(); });
  }
  for (const id of ['rtrModalTls', 'rtrModalTlsInsecure']) {
    input(id)?.addEventListener('change', () => { if (gate.invalidate()) hideTestResult(); });
  }

  // ── THE PORT FOLLOWS THE TLS SWITCH, WHEN IT IS STILL A DEFAULT ───────────
  //
  // `api` listens on 8728 and `api-ssl` on 8729. Turning TLS on and leaving the
  // port at 8728 speaks TLS to the plain service, which fails with "first
  // record does not look like a TLS handshake" - and nothing ever reaches 8729.
  //
  // That is issue #137: a device created on plain API could not be switched to
  // TLS by editing it, while deleting and re-creating it worked. Re-creating
  // works because a blank port falls back to 8729; editing kept the 8728 the
  // record already had. Reproduced on a test router, where the session did
  // reconnect promptly - to the old port.
  //
  // ONLY A DEFAULT IS MOVED. A port somebody typed is theirs: an operator
  // running api-ssl on 8443 must not have it rewritten because they ticked a
  // box, so anything that is not the other protocol's default is left alone.
  input('rtrModalTls')?.addEventListener('change', () => {
    const port = input('rtrModalPort');
    const tls = input('rtrModalTls');
    if (!port || !tls) return;
    const cur = port.value.trim();
    if (tls.checked && cur === '8728') port.value = '8729';
    else if (!tls.checked && cur === '8729') port.value = '8728';
  });

  for (const id of ['rtrModalCancelBtn', 'rtrModalCloseBtn']) {
    el(id)?.addEventListener('click', () => { el('rtrModalBg')?.classList.remove('open'); });
  }

  return { open };
}
