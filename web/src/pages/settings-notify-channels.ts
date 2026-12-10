/**
 * The notification channels card, and the dialog that edits one.
 *
 * ── WHAT REPLACED WHAT ──────────────────────────────────────────────────────
 *
 * Four hand-written transport boxes, each with its own credentials, its own
 * toggle and its own Send Test button. Adding a provider meant writing another
 * box and another set of settings keys. A channel is a record instead, so the
 * page is a list and the providers are a URL scheme.
 *
 * ── THE CREDENTIALS NEVER COME BACK ────────────────────────────────────────
 *
 * A webhook URL carries its token in the path, so the server sends a COUNT and
 * never the URLs. That has a visible consequence this file has to handle
 * honestly: editing a channel shows an empty URL box, and leaving it empty keeps
 * what is stored. The placeholder says so, because a box that looks empty and
 * silently keeps a value is how an operator deletes their own configuration.
 */

import { el, esc, modalTabs } from '../dom';
import { confirmAction } from '../confirm';
import { fieldHtml, toggleHtml } from '../form';
import { mountPicker, type Picker } from '../device-picker';
import { t, tGo, onLangChange, currentLanguage } from '../i18n';

interface ChannelView {
  id: string;
  owner: string;
  name: string;
  kind: string;
  enabled: boolean;
  events: string[];
  routers: string[];
  urlCount: number;
  smtpHost?: string;
  smtpFrom?: string;
  ifaceTypes?: string[];
  tuning?: { cpu: number; pingLoss: number; cooldownSec: number };
  smtpTo?: string;
  smtpCc?: string;
  smtpBcc?: string;
  hasSecret: boolean;
  mine: boolean;
}

interface EventRow {
  key: string;
  label: string;
  desc: string;
  backup: boolean;
}

let channels: ChannelView[] = [];
let events: EventRow[] = [];
let schemes: string[] = [];
let defaults: string[] = [];
let routers: Array<{ id: string; label: string; host?: string; model?: string; siteIds?: string[] }> = [];
/** Site names for the scope picker's site shortcut. */
let siteList: Array<{ id: string; name: string }> = [];
/** The channel's device scope (`device-picker.ts`). */
let scopePicker: Picker | null = null;
/** The language the picker was mounted in. */
let scopeLang = '';
/** The channel being edited, or null for a new one. */
let editing: ChannelView | null = null;
/** Whether this viewer may own install-wide channels. Told by the server; a
 *  non-administrator makes channels for themselves instead. */
let canManageInstall = false;

/**
 * The stored URLs, once the detail read has returned them.
 *
 * `null` means "not loaded" - the read failed or was refused - and in that case
 * an empty box still means "keep what is stored", as it always did. Once they
 * ARE loaded the box is authoritative: what you see is what gets saved, and
 * clearing it is refused rather than silently ignored.
 */
let loadedURLs: string[] | null = null;

const INSTALL = '_install';

/** The dimmed examples a new channel shows, one per line.
 *  A placeholder rather than prefilled text: it must not be saved by accident. */
const URL_EXAMPLES = [
  'tgram://bot_token/chat_id',
  'discord://webhook_id/webhook_token',
  'slack://token_a/token_b/token_c',
  'ntfy://ntfy.sh/my-topic',
  'ntfys://host/topic?token=tk_abc',
  'gotify://host/app-token',
  'pover://user_key/api_token',
  'pbul://access_token',
  'jsons://hooks.example.com/path',
  'apprise://host/config-key',
].join('\n');

function show(open: boolean): void {
  const m = el('notifChanModal');
  if (m) m.classList.toggle('open', open);
}

/** The card for one channel. */
function card(c: ChannelView): string {
  const where = c.owner === INSTALL ? t('pages.settings.notifications.owner_install') : t('pages.settings.notifications.owner_mine');
  // THE CARD SUMMARISES WHOEVER IT REACHES, To, Cc or Bcc. A channel that only
  // Bcc's - which is what every carried report channel does - showed
  // "not configured" while working perfectly.
  const mailTo = c.smtpTo || c.smtpCc || c.smtpBcc;
  const dest = c.kind === 'smtp'
    ? esc(t('pages.settings.notifications.smtpDest', { to: mailTo || c.smtpHost || t('pages.settings.notifications.smtpNotConfigured') }))
    : esc(t('pages.settings.notifications.webhookDest', { count: c.urlCount }));
  const evs = c.events.length === 0
    ? t('pages.settings.notifications.noEvents')
    : t('pages.settings.notifications.events', { count: c.events.length });
  const scope = c.routers.length === 0
    ? t('pages.settings.notifications.allRouters')
    : t('pages.settings.notifications.routers', { count: c.routers.length });
  // No `data-nchan-card`: the actions carry `data-nchan` and the delegated
  // handler reads that. An id on the card too would be an attribute nothing
  // queries, which `TestRenderedAttributesAreRead` exists to catch.
  return '<div class="apps-card' + (c.enabled ? ' st-running' : '') + '">'
    + '<div class="apps-card-head"><div class="apps-card-titles">'
    + '<strong>' + esc(c.name) + '</strong>'
    + '<span class="apps-card-sub">' + esc(where) + ' &middot; ' + esc(c.kind) + '</span>'
    + '</div>'
    + '<span class="pill pill-' + (c.enabled ? 'ok' : 'err') + '">'
    + esc(c.enabled ? t('pages.settings.notifications.on') : t('pages.settings.notifications.off')) + '</span></div>'
    + '<div class="apps-card-desc">' + dest + '</div>'
    + '<div class="apps-card-meta">' + esc(evs) + ' &middot; ' + esc(scope) + '</div>'
    + '<div class="apps-card-actions">'
    + '<button class="sbtn sbtn-outline is-sm" data-nchan-act="test" data-nchan="' + esc(c.id) + '">' + esc(t('dialog.notifChannel.test')) + '</button>'
    + '<button class="sbtn sbtn-outline is-sm" data-nchan-act="edit" data-nchan="' + esc(c.id) + '">' + esc(t('common.edit')) + '</button>'
    + '<button class="sbtn sbtn-danger is-sm" data-nchan-act="delete" data-nchan="'
    + esc(c.id) + '">' + esc(t('common.delete')) + '</button>'
    + '</div></div>';
}

function render(): void {
  const grid = el('nchanGrid');
  if (grid) {
    grid.innerHTML = channels.length
      ? channels.map(card).join('')
      : '<p class="nchan-help">' + esc(t('pages.settings.notifications.noChannels')) + '</p>';
  }
}

async function load(): Promise<void> {
  try {
    const r = await fetch('/api/notify-channels', { credentials: 'same-origin' });
    const j = await r.json();
    channels = (j && j.channels) || [];
    canManageInstall = !!(j && j.canManageInstall);
  } catch { channels = []; }
  render();
}

/** Read one channel's stored configuration, which the list deliberately omits. */
async function loadDetail(id: string): Promise<void> {
  loadedURLs = null;
  try {
    const r = await fetch('/api/notify-channels/' + encodeURIComponent(id),
      { credentials: 'same-origin' });
    if (!r.ok) return;
    const j = await r.json();
    if (j && Array.isArray(j.urls)) loadedURLs = j.urls;
    if (j && j.smtp) {
      setValue('nchanSmtpHost', String(j.smtp.host || ''));
      setValue('nchanSmtpPort', String(j.smtp.port || ''));
      setChecked('nchanSmtpSecure', j.smtp.secure === true);
      setValue('nchanSmtpUser', String(j.smtp.user || ''));
      setValue('nchanSmtpPass', String(j.smtp.pass || ''));
      setValue('nchanSmtpFrom', String(j.smtp.from || ''));
      setValue('nchanSmtpTo', String(j.smtp.to || ''));
      setValue('nchanSmtpCc', String(j.smtp.cc || ''));
      setValue('nchanSmtpBcc', String(j.smtp.bcc || ''));
    }
  } catch { /* the box stays empty and keep-on-blank still applies */ }
  if (loadedURLs) setValue('nchanUrls', loadedURLs.join('\n'));
}

async function loadEvents(): Promise<void> {
  try {
    const r = await fetch('/api/notify-channels/events', { credentials: 'same-origin' });
    const j = await r.json();
    events = (j && j.events) || [];
    schemes = (j && j.schemes) || [];
    defaults = (j && j.defaults) || [];
  } catch { /* the modal renders an empty list and says so */ }
  try {
    const r = await fetch('/api/routers', { credentials: 'same-origin' });
    const j = await r.json();
    routers = ((j && j.routers) || []).map((x: { id: string; label: string; host?: string; model?: string;
      siteIds?: string[] }) => ({ id: x.id, label: x.label || x.host || x.id, host: x.host, model: x.model,
      siteIds: x.siteIds ?? [] }));
  } catch { routers = []; }
  try {
    const r = await fetch('/api/sites', { credentials: 'same-origin' });
    siteList = ((await r.json()) as { sites?: Array<{ id: string; name: string }> }).sites ?? [];
  } catch { siteList = []; }
}

/**
 * One event toggle.
 *
 * NO "not raised install-wide" ANY MORE. The endpoint carried a `raised` flag
 * saying whether the install raised this event at all, and the row appended that
 * phrase when it was false. The install-wide gates are gone - every alert is
 * recorded and this toggle is the only thing deciding delivery - so the flag
 * went with them. Reading a field that no longer exists made EVERY event read
 * "not raised install-wide", which is exactly backwards; found by opening the
 * tab, not by a test.
 */
/**
 * The interface categories `alert.IfaceType` sorts every interface into.
 *
 * FIVE, AND THEY ARE THE SERVER'S. `IfaceType` in internal/alert/format.go
 * classifies a RouterOS interface into exactly these, so a sixth here would be a
 * filter that matches nothing and a missing one would be a kind of interface an
 * operator cannot ask about.
 */
const IFACE_TYPES: Array<[string, () => string]> = [
  ['ether', () => t('pages.settings.notifications.ifaceEthernet')],
  ['wlan', () => t('pages.settings.notifications.ifaceWireless')],
  ['bridge', () => t('pages.settings.notifications.ifaceBridge')],
  ['vlan', () => 'VLAN'],
  ['other', () => t('common.other')],
];

/**
 * The interface types the channel being edited covers.
 *
 * EMPTY IS ALL, matching the server: a channel nobody has narrowed covers every
 * kind, which is what every channel did before this filter existed. Held in the
 * module rather than read off checkboxes, because the picker is a second dialog
 * that is only in the DOM while it is open.
 */
let ifaceTypes: string[] = [];

/**
 * Draw the picker's checkboxes from the current selection.
 *
 * AN EMPTY SELECTION DRAWS EVERY BOX TICKED, because empty means "all types" on
 * the server and a dialog showing five empty boxes for a channel that covers
 * everything would be a lie an operator would then "fix".
 */
function renderIfacePicker(): void {
  const wrap = el('nchanIfaceList');
  if (!wrap) return;
  const all = ifaceTypes.length === 0;
  // A SET CHOSEN TOGETHER, so the field's control is one `.ff-multi` box of
  // checkboxes (app.css, FORM FIELDS) rather than a toggle per type.
  wrap.innerHTML = IFACE_TYPES.map(([key, label]) =>
    '<label><input type="checkbox" data-nchan-iface="' + esc(key) + '"'
    + (all || ifaceTypes.indexOf(key) !== -1 ? ' checked' : '') + '>'
    + esc(label()) + '</label>').join('');
}

/**
 * Read the picker back into the module.
 *
 * ── EVERY BOX TICKED IS STORED AS EMPTY ───────────────────────────────────
 *
 * "all five" and "none chosen" mean the same thing to the server, and storing
 * the explicit five would freeze today's list: add a sixth interface category
 * later and every channel that had meant "everything" would silently stop
 * covering the new one. Empty keeps meaning everything.
 *
 * NONE ticked is also stored as empty, and that is the honest reading of an
 * impossible state: a channel subscribed to Interface Up/Down that covers no
 * kind of interface would never deliver, which nobody means to configure.
 */
function readIfacePicker(): void {
  const boxes = [...document.querySelectorAll('[data-nchan-iface]')] as HTMLInputElement[];
  if (boxes.length === 0) return;
  const picked = boxes.filter((b) => b.checked)
    .map((b) => b.getAttribute('data-nchan-iface') || '');
  ifaceTypes = (picked.length === 0 || picked.length === IFACE_TYPES.length) ? [] : picked;
  // The gear's label is inside markup `render()` does not rebuild while the
  // dialog is open, so it is updated in place.
  const sum = document.querySelector('[data-nchan-ifacesum]');
  if (sum) sum.textContent = ifaceSummary();
}

/**
 * This channel's own thresholds and cooldown.
 *
 * The server fills a zero from `notify.DefaultTuning`, so a channel that has
 * never been tuned reads back 90/100/60 rather than zeroes - which is why the
 * dialog can show the numbers without knowing whether they were ever set.
 */
let tuning = { cpu: 0, pingLoss: 0, cooldownSec: 0 };

/**
 * The gear, drawn once.
 *
 * TWO CALLERS SHARE IT - the interface filter and the two thresholds - and a
 * second copy of 600 characters of path data is a thing that can drift into
 * being a subtly different icon for the same idea.
 */
const GEAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true">'
  + '<circle cx="12" cy="12" r="3"/>'
  + '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

/** The floor below which nothing is recorded, so nothing can be asked for. */
const FLOOR = { high_cpu: 70, ping_loss: 30 } as Record<string, number>;

/**
 * This channel's threshold for one event, falling back to the old install
 * default so the box is never blank.
 */
function thresholdValue(key: string): number {
  const v = key === 'high_cpu' ? tuning.cpu : tuning.pingLoss;
  return v || (key === 'high_cpu' ? 90 : 100);
}

/**
 * Read one threshold box back into the module.
 *
 * AN EMPTY OR UNDER-FLOOR BOX IS LEFT ALONE rather than written as zero. A
 * number input is empty for a moment while it is being retyped, and storing that
 * as 0 would silently mean "use the default" - the operator's half-typed "9" on
 * the way to "95" would reset their threshold.
 */
function readThreshold(box: HTMLInputElement): void {
  const key = box.getAttribute('data-nchan-thr') || '';
  const v = Number(box.value);
  if (!Number.isFinite(v) || v < (FLOOR[key] || 1) || v > 100) return;
  if (key === 'high_cpu') tuning.cpu = v; else tuning.pingLoss = v;
}

/** Mirror the cooldown slider into its readout. */
function showCooldown(): void {
  const range = el<HTMLInputElement>('nchanCooldown');
  if (!range) return;
  tuning.cooldownSec = Number(range.value);
  const out = el('nchanCooldownVal');
  if (out) out.textContent = tuning.cooldownSec + ' s';
}

/** The event the interface filter narrows. Nothing else has an interface. */
const IFACE_EVENT = 'interface_down';

/** What the gear's label says the filter is currently doing. */
function ifaceSummary(): string {
  if (ifaceTypes.length === 0 || ifaceTypes.length === IFACE_TYPES.length) return t('pages.settings.notifications.allTypes');
  return t('pages.settings.notifications.typesOf', { n: ifaceTypes.length, total: IFACE_TYPES.length });
}

function eventRow(e: EventRow, on: boolean): string {
  // ── THE GEAR SITS ON ONE EVENT, AND ONLY ONE ──────────────────────────
  //
  // A CPU alert has no interface. Drawing the filter beside every event would
  // suggest it narrows them all, and an operator who set it would reasonably
  // expect their CPU alerts to stop too.
  // ── A NUMBER, NOT A DIALOG ────────────────────────────────────────────
  //
  // The two thresholds are one percentage each. A gear opening a dialog with a
  // slider was three interactions and a second window to read one number that
  // fits in the row it belongs to - the interface filter earns a dialog because
  // it is five independent choices, and these are not.
  //
  // MIN IS THE RECORDING FLOOR. Nothing below it is recorded, so a channel set
  // under it would look configured and stay silent; the server refuses one, and
  // the control will not produce one.
  // The event's name and description are Go constants: `alert.<key>.label|desc`.
  const label = tGo('alert.' + e.key + '.label', e.label);
  const desc = e.desc ? tGo('alert.' + e.key + '.desc', e.desc) : e.desc;
  const thr = e.key === 'high_cpu' || e.key === 'ping_loss'
    ? '<span class="nchan-thr"><input class="sform-input" type="number" data-nchan-thr="' + esc(e.key) + '"'
      + ' min="' + (FLOOR[e.key] || 1) + '" max="100" step="1"'
      + ' value="' + esc(String(thresholdValue(e.key))) + '"'
      + ' aria-label="' + esc(t('pages.settings.notifications.thresholdAria', { label })) + '"'
      + ' title="' + esc(t('pages.settings.notifications.thresholdTitle')) + '">%</span>'
    : '';
  const gear = e.key === IFACE_EVENT
    ? '<button type="button" class="nchan-gear" data-nchan-ifacebtn'
      + ' title="' + esc(t('pages.settings.notifications.gearTitle')) + '">'
      + GEAR_SVG + '<span data-nchan-ifacesum>' + esc(ifaceSummary()) + '</span></button>'
    : '';
  // ── AN EVENT IS A FIELD ───────────────────────────────────────────────
  //
  // Its name is the label, its description the help line, and the control is
  // the toggle with the gear and the threshold beside it - a bespoke control in
  // the field's middle slot (app.css, FORM FIELDS). The gear and the number sit
  // OUTSIDE the toggle's label, so clicking either does not flip the switch;
  // that is also why the gear is a button rather than a span.
  const id = 'nchanEv-' + e.key;
  return fieldHtml({ id, label, help: desc },
    '<div class="nchan-event-row ff-row">'
    + toggleHtml(id, on, 'data-nchan-event="' + esc(e.key) + '"')
    + gear + thr
    + '</div>');
}

function fillModal(c: ChannelView | null): void {
  editing = c;
  loadedURLs = null;
  const title = el('nchanTitle');
  if (title) title.textContent = c ? t('pages.settings.notifications.editChannel') : t('dialog.notifChannel.addNotificationChannel');

  setValue('nchanName', c ? c.name : '');
  setValue('nchanKind', c ? c.kind : 'webhook');
  setChecked('nchanEnabled', c ? c.enabled : true);
  setValue('nchanUrls', '');
  const urls = el<HTMLTextAreaElement>('nchanUrls');
  if (urls) {
    // THE PLACEHOLDER CARRIES THE PROMISE. An empty box that silently keeps the
    // stored URLs is how an operator deletes their own configuration.
    // Only reached before the detail read returns, or when it could not.
    urls.placeholder = c && c.urlCount > 0
      ? t('pages.settings.notifications.keepStored', { count: c.urlCount })
      : URL_EXAMPLES;
  }
  setValue('nchanSmtpHost', (c && c.smtpHost) || '');
  setValue('nchanSmtpPort', '');
  setChecked('nchanSmtpSecure', false);
  setValue('nchanSmtpUser', '');
  setValue('nchanSmtpPass', '');
  setValue('nchanSmtpFrom', (c && c.smtpFrom) || '');
  ifaceTypes = (c && c.ifaceTypes) ? c.ifaceTypes.slice() : [];
  // The server fills a zero from its own defaults, so an untuned channel arrives
  // with 90/100/60 rather than zeroes and the dialog needs no second copy of
  // them.
  tuning = (c && c.tuning) ? { ...c.tuning } : { cpu: 90, pingLoss: 100, cooldownSec: 60 };
  const cool = el<HTMLInputElement>('nchanCooldown');
  if (cool) {
    // ── A STORED VALUE ABOVE THE SLIDER'S TOP WIDENS IT ─────────────────
    //
    // The slider tops out at 600 seconds, and the install setting this replaced
    // allowed 3600 - so a carried channel can hold more than the control can
    // show. A range input CLAMPS a value past its max, and the readout would
    // then be written back on the next save, silently lowering a cooldown the
    // operator chose. Widening for that one channel keeps their number and still
    // stops at 600 for everyone else.
    const secs = tuning.cooldownSec || 60;
    cool.max = String(Math.max(600, secs));
    cool.value = String(secs);
  }
  showCooldown();
  setValue('nchanSmtpTo', (c && c.smtpTo) || '');
  setValue('nchanSmtpCc', (c && c.smtpCc) || '');
  setValue('nchanSmtpBcc', (c && c.smtpBcc) || '');

  const schemeHelp = el('nchanSchemes');
  if (schemeHelp) schemeHelp.textContent = schemes.length ? t('pages.settings.notifications.schemes', { list: schemes.join(', ') }) : '';

  const chosen = new Set(c ? c.events : defaults);
  const evHost = el('nchanEvents');
  if (evHost) {
    evHost.innerHTML = events.length
      ? '<div class="ff-grid">' + events.map((e) => eventRow(e, chosen.has(e.key))).join('') + '</div>'
      : '<p class="nchan-help">' + esc(t('pages.settings.notifications.eventsNotLoaded')) + '</p>';
  }
  const note = el('nchanEventNote');
  if (note) {
    note.textContent = t('pages.settings.notifications.chooseAlerts');
  }

  // THE SHARED PICKER. Nothing picked means every router, now and in future,
  // and its empty text says so rather than reading as "none".
  let rHost = el('nchanRouters');
  // The picker takes its two sentences when it is mounted, so one made in another language is made again.
  if (rHost && scopePicker && scopeLang !== currentLanguage()) {
    const fresh = rHost.cloneNode(false) as HTMLElement;
    rHost.replaceWith(fresh);
    rHost = fresh;
    scopePicker = null;
  }
  if (rHost && !scopePicker) {
    scopeLang = currentLanguage();
    scopePicker = mountPicker(rHost, {
      items: () => routers,
      sites: () => siteList,
      siteMode: 'shortcut',
      placeholder: () => t('pages.settings.notifications.searchRoutersOrSites'),
      emptyText: () => t('pages.settings.notifications.noRoutersPicked'),
    });
  }
  scopePicker?.set({ items: c ? c.routers : [] });

  applyKind();
  selectTab('channel');
  setError('');
  setTestResult('');
}

function applyKind(): void {
  const kind = getValue('nchanKind');
  const wh = el('nchanWebhookBody');
  const smtp = el('nchanSmtpBody');
  if (wh) wh.hidden = kind !== 'webhook';
  if (smtp) smtp.hidden = kind !== 'smtp';
}

// selectTab is set by wireTabs() on first init. It is a variable rather than a
// function because the shared helper owns the wiring, and this dialog's own code
// still needs to force the Channel tab when it opens.
let selectTab: (which: string) => void = () => {};

function getValue(id: string): string {
  const e = el<HTMLInputElement>(id);
  return e ? e.value : '';
}

function setValue(id: string, v: string): void {
  const e = el<HTMLInputElement>(id);
  if (e) e.value = v;
}

function isChecked(id: string): boolean {
  const e = el<HTMLInputElement>(id);
  return !!e && e.checked;
}

function setChecked(id: string, on: boolean): void {
  const e = el<HTMLInputElement>(id);
  if (e) e.checked = on;
}

function setError(msg: string): void {
  const e = el('nchanError');
  if (!e) return;
  e.textContent = msg;
  e.style.display = msg ? 'block' : 'none';
}

function setTestResult(msg: string, bad?: boolean): void {
  const e = el('nchanTestResult');
  if (!e) return;
  e.textContent = msg;
  e.style.display = msg ? 'inline' : 'none';
  e.style.color = bad ? 'var(--accent-err)' : 'var(--accent-tx)';
}

function checkedValues(attr: string): string[] {
  const out: string[] = [];
  document.querySelectorAll('[' + attr + ']').forEach((b) => {
    const box = b as HTMLInputElement;
    if (box.checked) out.push(box.getAttribute(attr) || '');
  });
  return out.filter((v) => v !== '');
}

/**
 * The request body. `config` is omitted when nothing secret was typed, which is
 * what makes "leave blank to keep" true on the server as well as in the text.
 */
function bodyFor(): Record<string, unknown> {
  const kind = getValue('nchanKind');
  const body: Record<string, unknown> = {
    name: getValue('nchanName').trim(),
    kind,
    enabled: isChecked('nchanEnabled'),
    events: checkedValues('data-nchan-event'),
    ifaceTypes,
    tuning,
    routers: scopePicker ? scopePicker.get().items : [],
  };
  // OWNERSHIP IS ASKED FOR, NOT ASSUMED. Sending "install" unconditionally is
  // what made Add Channel answer 403 for everybody who is not an administrator.
  // The server still decides - this only says which of the two to ask for.
  if (!editing) body.owner = canManageInstall ? 'install' : 'mine';

  if (kind === 'webhook') {
    const raw = getValue('nchanUrls').split('\n').map((s) => s.trim()).filter((s) => s !== '');
    // ONCE THE STORED URLS ARE ON SCREEN, THE BOX IS THE TRUTH. Sending nothing
    // would make clearing it a silent no-op, and an operator who deleted a URL
    // would be told it saved while the old one kept delivering. Before the read
    // returns - or if it was refused - blank still means "keep".
    if (loadedURLs !== null || raw.length > 0) body.config = { urls: raw };
  } else {
    const host = getValue('nchanSmtpHost').trim();
    const pass = getValue('nchanSmtpPass');
    // ANY RECIPIENT FIELD COUNTS as "the operator filled this in", not just To.
    // A channel configured to Bcc only would otherwise send no `config` at all,
    // and the save would read as "keep what is stored" - silently discarding
    // everything just typed.
    const anyTo = getValue('nchanSmtpTo').trim() !== ''
      || getValue('nchanSmtpCc').trim() !== ''
      || getValue('nchanSmtpBcc').trim() !== '';
    if (host !== '' || pass !== '' || anyTo) {
      body.config = {
        host,
        port: Number(getValue('nchanSmtpPort')) || 0,
        secure: isChecked('nchanSmtpSecure'),
        user: getValue('nchanSmtpUser'),
        pass,
        from: getValue('nchanSmtpFrom').trim(),
        to: getValue('nchanSmtpTo').trim(),
        cc: getValue('nchanSmtpCc').trim(),
        bcc: getValue('nchanSmtpBcc').trim(),
      };
    }
  }
  return body;
}

async function save(): Promise<void> {
  const btn = el<HTMLButtonElement>('nchanSaveBtn');
  if (btn) btn.disabled = true;
  setError('');
  try {
    const url = editing ? '/api/notify-channels/' + encodeURIComponent(editing.id)
      : '/api/notify-channels';
    const r = await fetch(url, {
      method: editing ? 'PUT' : 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyFor()),
    });
    const j = await r.json();
    if (!r.ok || !j || j.ok === false) {
      setError((j && (j.error || j.message)) || t('pages.settings.notifications.saveFailed'));
      return;
    }
    show(false);
    await load();
  } catch {
    setError(t('pages.settings.notifications.saveFailed'));
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function test(id: string, btn?: HTMLButtonElement): Promise<void> {
  if (btn) btn.disabled = true;
  setTestResult(t('pages.settings.notifications.sending'));
  try {
    const r = await fetch('/api/notify-channels/' + encodeURIComponent(id) + '/test',
      { method: 'POST', credentials: 'same-origin' });
    const j = await r.json();
    if (!r.ok || !j || j.ok === false) {
      setTestResult((j && (j.error || j.message)) || t('pages.settings.notifications.testFailed'), true);
      return;
    }
    setTestResult(t('pages.settings.notifications.sent'));
  } catch {
    setTestResult(t('pages.settings.notifications.testFailed'), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function remove(c: ChannelView): Promise<void> {
  if (!(await confirmAction({ title: t('pages.settings.notifications.deleteTitle'), message: t('pages.settings.notifications.deleteMessage'),
    subject: c.name, confirmLabel: t('common.delete'), danger: true }))) return;
  try {
    await fetch('/api/notify-channels/' + encodeURIComponent(c.id),
      { method: 'DELETE', credentials: 'same-origin' });
  } catch { /* the reload below shows whether it went */ }
  await load();
}

function byID(id: string): ChannelView | null {
  return channels.find((c) => c.id === id) || null;
}

export function initNotifyChannels(): void {
  const add = el('nchanAdd');
  if (add) {
    add.addEventListener('click', () => {
      void (async () => {
        await loadEvents();
        fillModal(null);
        show(true);
      })();
    });
  }

  const grid = el('nchanGrid');
  if (grid) {
    grid.addEventListener('click', (ev) => {
      const t = (ev.target as HTMLElement).closest('[data-nchan-act]') as HTMLElement | null;
      if (!t) return;
      const c = byID(t.getAttribute('data-nchan') || '');
      if (!c) return;
      const act = t.getAttribute('data-nchan-act');
      void (async () => {
        if (act === 'edit') {
          await loadEvents();
          fillModal(c);
          show(true);
          await loadDetail(c.id);
        } else if (act === 'delete') {
          await remove(c);
        } else if (act === 'test') {
          await test(c.id, t as HTMLButtonElement);
        }
      })();
    });

  }

  // ── THE GEAR AND ITS PICKER ───────────────────────────────────────────
  //
  // DELEGATED ON THE DOCUMENT, because the events list is rebuilt by
  // `renderEvents` every time the dialog opens and the picker's own checkboxes
  // are rebuilt every time it does - anything bound to either is thrown away
  // with the markup and silently stops working after the first open.
  document.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement | null;
    if (!t?.closest) return;
    if (t.closest('[data-nchan-ifacebtn]')) {
      renderIfacePicker();
      el('nchanIfaceModal')?.classList.add('open');
      return;
    }

  });
  // READ BACK ON EVERY TICK, not on Done. The dialog closes by Escape, by the
  // backdrop and by its button, and only one of those three is a place to hang
  // a read - so a choice made and dismissed with Escape would be lost.
  document.addEventListener('change', (ev) => {
    const t = ev.target as HTMLElement | null;
    if (t?.hasAttribute?.('data-nchan-iface')) readIfacePicker();
  });
  // ── THE TWO SLIDERS, ON `input` RATHER THAN `change` ──────────────────
  //
  // `change` fires only when the drag ENDS, so the readout would sit at the old
  // number for the whole gesture - the one moment it is being looked at.
  document.addEventListener('input', (ev) => {
    const t = ev.target as HTMLElement | null;
    if (t?.hasAttribute?.('data-nchan-thr')) readThreshold(t as HTMLInputElement);
    if (t?.id === 'nchanCooldown') showCooldown();
  });

  // SCOPED TO THIS DIALOG. The previous version queried the whole document,
  // which was correct only while this was the app's only tabbed modal - see
  // modalTabs() in dom.ts.
  selectTab = modalTabs('notifChanModal', 'channel');

  const kind = el('nchanKind');
  if (kind) kind.addEventListener('change', applyKind);

  const saveBtn = el('nchanSaveBtn');
  if (saveBtn) saveBtn.addEventListener('click', () => { void save(); });

  const testBtn = el<HTMLButtonElement>('nchanTestBtn');
  if (testBtn) {
    testBtn.addEventListener('click', () => {
      // A CHANNEL IS TESTED AS STORED, so an unsaved one has nothing to test.
      if (!editing) {
        setTestResult(t('pages.settings.notifications.saveFirst'), true);
        return;
      }
      void test(editing.id, testBtn);
    });
  }

  document.addEventListener('mikrodash:pagechange', (e) => {
    if ((e as CustomEvent).detail === 'settings') void load();
  });
  // The cards are words built here; the dialog is drawn afresh each time it opens.
  onLangChange(render);
  void load();
}
