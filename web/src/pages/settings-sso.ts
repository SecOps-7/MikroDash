/**
 * The SSO / OIDC tab of Access Management, and the dialog that edits a provider.
 *
 * ── WHERE THIS SITS, AND WHY IT IS NOT ON THE AUTHENTICATION CARD ──────────
 *
 * A provider decides WHO MAY SIGN IN and WITH WHAT ROLE, which is the question
 * Users, Groups and Roles answer. The Authentication card is about how THIS
 * app's own sign-in behaves. The server draws the same line: the API is behind
 * `principalsGuard`, not `maySaveSettings`.
 *
 * ── THE SECRET NEVER COMES BACK ────────────────────────────────────────────
 *
 * `providerView` has no field for it, only `hasSecret`. That has a visible
 * consequence this file has to handle honestly: editing a provider shows an
 * empty secret box, and leaving it empty KEEPS what is stored. The note under
 * the field says so, because a box that looks empty and silently keeps a value
 * is how an operator deletes their own configuration - the same rule the
 * notification channel dialog follows for webhook URLs.
 *
 * An absent `clientSecret` is what the server reads as "keep it". This file
 * therefore OMITS THE KEY rather than sending an empty string, which clears it.
 */

import { el, esc, modalTabs, pill } from '../dom';
import { confirmAction } from '../confirm';
import { t, onLangChange } from '../i18n';
import type { RoleView } from './settings';

interface ProviderView {
  id: string;
  name: string;
  enabled: boolean;
  issuer: string;
  clientId: string;
  scopes: string;
  claimUsername: string;
  claimEmail: string;
  claimName: string;
  claimRoles: string;
  mfaClaims?: string;
  iconVersion: number;
  hasSecret: boolean;
  icon: string;
  redirectUri: string;
  roleMap: { claimValue: string; roleId: string }[];
}

let providers: ProviderView[] = [];
let roles: RoleView[] = [];
/** The provider being edited, or null for a new one. */
let editing: ProviderView | null = null;
/** An icon chosen but not yet uploaded. It cannot be sent until the provider
 *  has an id, so a new provider's icon goes up after the first save. */
let pendingIcon: File | null = null;
let selectTab: (which: string) => void = () => {};
/** The redirect URI as the SERVER builds it, for the read-only box. Held
 *  separately from the rows because the FIRST provider has no row to read it
 *  from, and a blank box there reads as "no base URL is set" on an install
 *  where one is. */
let redirectUri = '';

async function getJSON(path: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await fetch(path, { credentials: 'same-origin' });
    const j = await r.json();
    return r.ok && j ? j : null;
  } catch {
    return null;
  }
}

function value(id: string): string {
  return el<HTMLInputElement>(id)?.value.trim() || '';
}

// ── THE TABLE ───────────────────────────────────────────────────────────────

/**
 * A provider's row.
 *
 * The status is a PILL, not a word, because that is this app's rule for a state
 * column - see "A new page's furniture" in CLAUDE.md. The role-mapping count is
 * a pill too, and a provider with none gets the warning colour: no mapping means
 * nobody can sign in through it, which reads as broken unless it is said.
 */
function rowHtml(p: ProviderView): string {
  const status = p.enabled
    ? pill(t('pages.settings.sso.enabled'), 'ok')
    : pill(t('pages.settings.sso.disabled'), 'muted');
  const n = p.roleMap.length;
  const maps = n
    ? pill(t('pages.settings.sso.rules', { count: n }), 'ok')
    : '<span class="pill pill-warn" title="' + esc(t('pages.settings.sso.noneTitle'))
      + '">' + esc(t('pages.settings.sso.none')) + '</span>';
  return '<tr style="border-bottom:1px solid var(--border)">'
    + '<td>' + esc(p.name) + '</td>'
    + '<td style="color:var(--text-muted);word-break:break-all">' + esc(p.issuer) + '</td>'
    + '<td>' + status + '</td>'
    + '<td>' + maps + '</td>'
    + '<td style="text-align:right;white-space:nowrap">'
    + '<button class="sbtn sbtn-outline" data-sso-edit="' + esc(p.id)
    + '">' + esc(t('common.edit')) + '</button> '
    + '<button class="sbtn sbtn-danger" data-sso-del="' + esc(p.id)
    + '">' + esc(t('common.delete')) + '</button>'
    + '</td></tr>';
}

export async function loadSSOProviders(): Promise<void> {
  const j = await getJSON('/api/sso/providers');
  providers = j ? ((j.providers as ProviderView[]) || []) : [];
  redirectUri = j && typeof j.redirectUri === 'string' ? j.redirectUri : '';
  const tb = el('ssoTbody');
  if (!tb) return;
  tb.innerHTML = providers.length
    ? providers.map(rowHtml).join('')
    : '<tr><td class="tbl-empty" colspan="5">'
      + esc(t('pages.settings.sso.noProviders')) + '</td></tr>';
}

// ── THE ROLE MAPPING ROWS ───────────────────────────────────────────────────

/**
 * One mapping row: a claim value and the role it confers.
 *
 * THE ROLE IS A SELECT, NEVER A TEXT BOX. A custom role's id is an opaque
 * random string, so a typed one would be wrong every time and the mapping would
 * silently match nothing - which presents as "SSO does not work" rather than as
 * a typo.
 */
function mapRowHtml(claimValue: string, roleId: string): string {
  const opts = roles.map((r) =>
    '<option value="' + esc(r.id) + '"' + (r.id === roleId ? ' selected' : '') + '>'
    + esc(r.name) + '</option>').join('');
  // A ROW, NOT AN .ff-grid: a mapping is a pair read together, repeated, and a
  // label and a help line on every repetition would be noise. Its two controls
  // are bare .sform-input, so they stand at the shared control height.
  return '<div class="ff-row" data-sso-map>'
    + '<input class="sform-input" data-sso-claim type="text" aria-label="' + esc(t('pages.settings.sso.ariaClaim')) + '" '
    + 'autocomplete="off" spellcheck="false" placeholder="' + esc(t('pages.settings.sso.claimExample')) + '" value="' + esc(claimValue)
    + '">'
    + '<select class="sform-input" data-sso-role aria-label="' + esc(t('pages.settings.sso.ariaRole')) + '">'
    + '<option value="">' + esc(t('pages.settings.sso.chooseRole')) + '</option>' + opts + '</select>'
    + '<button type="button" class="sbtn sbtn-outline" data-sso-map-del>'
    + esc(t('dialog.account.remove')) + '</button>'
    + '</div>';
}

function renderMapRows(rows: { claimValue: string; roleId: string }[]): void {
  const host = el('so_mapRows');
  if (!host) return;
  host.innerHTML = rows.length
    ? rows.map((m) => mapRowHtml(m.claimValue, m.roleId)).join('')
    : mapRowHtml('', '');
}

function readMapRows(): { claimValue: string; roleId: string }[] {
  const out: { claimValue: string; roleId: string }[] = [];
  document.querySelectorAll('#so_mapRows [data-sso-map]').forEach((row) => {
    const claimValue =
      (row.querySelector('[data-sso-claim]') as HTMLInputElement | null)?.value.trim() || '';
    const roleId =
      (row.querySelector('[data-sso-role]') as HTMLSelectElement | null)?.value || '';
    // A wholly empty row is the one the form starts with; it is not an error.
    if (claimValue || roleId) out.push({ claimValue, roleId });
  });
  return out;
}

// ── THE DIALOG ──────────────────────────────────────────────────────────────

function setText(id: string, s: string): void {
  const e = el(id);
  if (e) e.textContent = s;
}

function showIcon(p: ProviderView | null): void {
  const img = el<HTMLImageElement>('so_iconPreview');
  const clear = el('so_iconClear');
  const has = !!(p && p.icon);
  if (img) {
    img.style.display = has ? '' : 'none';
    if (has && p) img.src = p.icon;
  }
  if (clear) clear.style.display = has ? '' : 'none';
  setText('so_iconNote', has ? '' : t('pages.settings.sso.noIcon'));
}

function fillModal(p: ProviderView | null): void {
  editing = p;
  pendingIcon = null;
  const set = (id: string, v: string): void => {
    const e = el<HTMLInputElement>(id);
    if (e) e.value = v;
  };
  setText('so_title', p ? t('pages.settings.sso.editTitle') : t('pages.settings.sso.addTitle'));
  setText('so_save', p ? t('pages.settings.sso.saveProvider') : t('pages.settings.sso.addProvider'));
  set('so_id', p?.id || '');
  set('so_name', p?.name || '');
  set('so_issuer', p?.issuer || '');
  set('so_clientId', p?.clientId || '');
  set('so_clientSecret', '');
  set('so_scopes', p?.scopes || 'openid profile email');
  set('so_claimUsername', p?.claimUsername || 'preferred_username');
  set('so_claimEmail', p?.claimEmail || 'email');
  set('so_claimName', p?.claimName || 'name');
  set('so_claimRoles', p?.claimRoles || 'groups');
  set('so_mfaClaims', p?.mfaClaims || '');
  // The redirect URI comes from the SERVER's view of the Base URL setting, not
  // from location.origin: it must be the string the server will actually send,
  // or the operator registers one URI and the flow uses another.
  set('so_redirectUri', p?.redirectUri || redirectUri
    || t('pages.settings.sso.redirectNeedsBase'));
  const en = el<HTMLInputElement>('so_enabled');
  if (en) en.checked = !!p?.enabled;
  setText('so_secretNote', p && p.hasSecret
    ? t('pages.settings.sso.secretStored')
    : '');
  showIcon(p);
  renderMapRows(p?.roleMap || []);
  const err = el('so_error');
  if (err) err.style.display = 'none';
  selectTab('general');
  el('ssoFormWrap')?.classList.add('open');
}

function showError(msg: string): void {
  const e = el('so_error');
  if (!e) return;
  e.textContent = msg;
  e.style.display = '';
}

async function uploadIcon(id: string, file: File): Promise<boolean> {
  const r = await fetch('/api/sso/providers/' + encodeURIComponent(id) + '/icon', {
    method: 'POST', credentials: 'same-origin', body: file,
  });
  if (r.ok) return true;
  const j = await r.json().catch(() => null);
  showError((j && (j.error as string)) || t('pages.settings.sso.iconFailed'));
  return false;
}

async function save(): Promise<void> {
  const body: Record<string, unknown> = {
    name: value('so_name'),
    enabled: !!el<HTMLInputElement>('so_enabled')?.checked,
    issuer: value('so_issuer'),
    clientId: value('so_clientId'),
    scopes: value('so_scopes'),
    claimUsername: value('so_claimUsername'),
    claimEmail: value('so_claimEmail'),
    claimName: value('so_claimName'),
    claimRoles: value('so_claimRoles'),
    mfaClaims: value('so_mfaClaims'),
    roleMap: readMapRows(),
  };
  // ── ABSENT, NOT EMPTY ──────────────────────────────────────────────────
  //
  // The server reads an absent `clientSecret` as "keep what is stored" and an
  // empty string as "clear it". Sending '' here would blank the secret every
  // time somebody saved the form without retyping it.
  const secret = value('so_clientSecret');
  if (secret) body.clientSecret = secret;

  const id = value('so_id');
  const r = await fetch('/api/sso/providers' + (id ? '/' + encodeURIComponent(id) : ''), {
    method: id ? 'PUT' : 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    showError((j && (j.error as string)) || t('pages.settings.sso.providerFailed'));
    return;
  }
  // The icon goes up second, because a new provider has no id until now.
  const savedId = (j && (j.id as string)) || id;
  if (pendingIcon && savedId && !(await uploadIcon(savedId, pendingIcon))) {
    await loadSSOProviders();
    return;
  }
  el('ssoFormWrap')?.classList.remove('open');
  await loadSSOProviders();
}

async function remove(id: string): Promise<void> {
  const p = providers.find((x) => x.id === id);
  // DELETING A PROVIDER DOES NOT DELETE THE ACCOUNTS IT CREATED, and the prompt
  // says so: they stay with their grants and simply have no way to sign in. An
  // operator expecting a cascade would otherwise leave accounts behind without
  // knowing it.
  if (!(await confirmAction({
    title: t('pages.settings.sso.deleteTitle'),
    message: t('pages.settings.sso.deleteMessage'),
    subject: p?.name || id, confirmLabel: t('common.delete'), danger: true,
  }))) return;
  const r = await fetch('/api/sso/providers/' + encodeURIComponent(id),
    { method: 'DELETE', credentials: 'same-origin' });
  if (r.ok) await loadSSOProviders();
}

export function initSSOCard(rolesOf: () => RoleView[]): void {
  // The rows are words built from the providers already held: draw them again.
  onLangChange(() => {
    const tb = el('ssoTbody');
    if (tb && providers.length) tb.innerHTML = providers.map(rowHtml).join('');
  });
  selectTab = modalTabs('ssoFormWrap', 'general');

  el('addSsoBtn')?.addEventListener('click', () => {
    roles = rolesOf();
    fillModal(null);
  });
  el('so_cancel')?.addEventListener('click', () =>
    el('ssoFormWrap')?.classList.remove('open'));
  el('so_save')?.addEventListener('click', () => void save());
  el('so_addMap')?.addEventListener('click', () => {
    const host = el('so_mapRows');
    if (host) host.insertAdjacentHTML('beforeend', mapRowHtml('', ''));
  });

  // The icon picker, the same hidden-input gesture branding-settings.ts uses.
  const file = el<HTMLInputElement>('so_iconFile');
  el('so_iconPick')?.addEventListener('click', () => file?.click());
  file?.addEventListener('change', () => {
    const chosen = file.files && file.files[0];
    if (!chosen) return;
    pendingIcon = chosen;
    setText('so_iconNote', t('pages.settings.sso.iconChosen', { name: chosen.name }));
    const img = el<HTMLImageElement>('so_iconPreview');
    if (img) {
      // ── THE PREVIEW IS RELEASED ONCE IT HAS BEEN DRAWN ──────────────────
      //
      // `createObjectURL` pins the file in memory until it is revoked, and
      // choosing an icon is something an operator does repeatedly while
      // deciding. Every other `createObjectURL` in this app revokes; this one
      // did not. Both outcomes are covered, because a file the browser cannot
      // decode raises `error` and never `load` - and the handlers are cleared
      // with the URL, so the next `showIcon` does not fire them.
      //
      // What reaches `src` is therefore always a `blob:` URL this line minted,
      // never a string the operator supplied.
      const url = URL.createObjectURL(chosen);
      const release = (): void => {
        img.onload = null;
        img.onerror = null;
        URL.revokeObjectURL(url);
      };
      img.onload = release;
      img.onerror = release;
      img.src = url;
      img.style.display = '';
    }
    el('so_iconClear')!.style.display = '';
  });
  el('so_iconClear')?.addEventListener('click', () => {
    void (async () => {
      pendingIcon = null;
      if (file) file.value = '';
      if (editing?.id) {
        await fetch('/api/sso/providers/' + encodeURIComponent(editing.id) + '/icon',
          { method: 'DELETE', credentials: 'same-origin' });
        editing.icon = '';
      }
      showIcon(editing);
      await loadSSOProviders();
    })();
  });

  // ONE DELEGATED LISTENER for the table and the mapping rows, because both
  // are rebuilt from HTML and a listener bound to a row does not survive that.
  document.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    const edit = target?.closest?.('[data-sso-edit]');
    if (edit) {
      roles = rolesOf();
      const p = providers.find((x) => x.id === edit.getAttribute('data-sso-edit'));
      if (p) fillModal(p);
      return;
    }
    const del = target?.closest?.('[data-sso-del]');
    if (del) {
      void remove(del.getAttribute('data-sso-del') || '');
      return;
    }
    if (target?.closest?.('[data-sso-map-del]')) {
      target.closest('[data-sso-map]')?.remove();
    }
  });
}
