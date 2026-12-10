// The account modal's Two-Factor Sign-In card (#175).
//
// ── EVERY CHANGE ASKS FOR THE PASSWORD FIRST ────────────────────────────────
//
// Set up, remove, new recovery codes, and adding or removing a passkey all go
// through one password prompt, because the server asks for it on all of them.
// An account made by single sign-on has no password; the server accepts a
// fresh session instead, so for it the password field is not shown.
//
// ── THE SECRET AND THE CODES ARE SHOWN ONCE, AND THEN TAKEN OFF THE PAGE ────
//
// The QR code and key come back in one response and are cleared when the panel
// closes. The recovery codes are cleared when "Done" is pressed, so they do not
// sit in the DOM of a dashboard left open.
//
// ── A PASSKEY IS FOR ONE HOST NAME ──────────────────────────────────────────
//
// The server says which host this page is on (`passkeyHost`) or why passkeys
// cannot work here (`passkeyWhyNot`): a plain-http address or an IP. The Add
// button appears only where one can be made, and the list says which host
// each existing passkey belongs to.

import { copyText, el, esc } from './dom.js';
import { fmtDate } from './timefmt';
import { attestationJSON, creationOptions, passkeyFailure, passkeysPossible } from './webauthn';
import { t } from './i18n';

export interface PasskeyRow {
  id: string;
  name: string;
  rpId: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface TrustedRow {
  id: string;
  label: string;
  ip: string;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  current: boolean;
}

export interface TwoFactorStatus {
  totp: boolean;
  recoveryLeft: number;
  hasPassword: boolean;
  passkeys?: PasskeyRow[];
  passkeyHost?: string;
  passkeyWhyNot?: string;
  trusted?: TrustedRow[];
}

type Action = 'setup' | 'remove' | 'recovery' | 'passkeyAdd' | 'passkeyRemove';

let action: Action | null = null;
let enrolId = '';
let hasPassword = true;
let removeId = '';

/** A QR image is only ever a PNG data URI the server drew. */
const QR_SHAPE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

const URLS: Record<Action, string> = {
  setup: '/api/account/2fa/totp/begin',
  remove: '/api/account/2fa/totp/remove',
  recovery: '/api/account/2fa/recovery',
  passkeyAdd: '/api/account/2fa/passkey/begin',
  passkeyRemove: '/api/account/2fa/passkey/remove',
};

function show(id: string, on: boolean): void {
  const n = el(id);
  if (n) n.style.display = on ? '' : 'none';
}

function say(ok: boolean, msg: string): void {
  const out = el('acct_tfResult');
  if (!out) return;
  out.textContent = msg;
  out.style.color = ok ? 'var(--accent-ok)' : 'var(--accent-err)';
}

function post(url: string, body: unknown): Promise<Record<string, unknown>> {
  return fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());
}

function day(ms: number | null): string {
  return ms ? fmtDate(ms) : t('dialog.account.tfNever');
}

/** What to say when the browser's passkey prompt fails. */
function passkeyText(e: unknown): string {
  const f = passkeyFailure(e);
  if (f.kind === 'cancelled') return t('dialog.account.passkeyCancelled');
  if (f.kind === 'exists') return t('dialog.account.passkeyExists');
  return t('dialog.account.passkeyFailed', { detail: f.detail });
}

/** A result line that may end with how many other sessions the change signed out. */
function withSignedOut(what: string, n: number): string {
  return n ? t('dialog.account.tfSignedOut', { what, count: n }) : what;
}

/** The status line, the passkey list and which buttons apply. */
export function renderTwoFactor(st: TwoFactorStatus): void {
  hasPassword = st.hasPassword !== false;
  const keys = st.passkeys || [];
  const any = st.totp || keys.length > 0;
  const status = el('acct_tfStatus');
  if (status) {
    if (any) {
      const app = t('dialog.account.tfWhatApp');
      const pks = t('dialog.account.tfWhatPasskeys', { count: keys.length });
      const what = st.totp && keys.length ? t('dialog.account.tfWhatBoth', { app, passkeys: pks }) : st.totp ? app : pks;
      let line = t('dialog.account.tfOn', { what }) + ' ' + t('dialog.account.tfCodesLeft', { count: st.recoveryLeft });
      if (st.recoveryLeft < 3) line += ' ' + t('dialog.account.tfMakeNew');
      status.textContent = line;
      status.style.color = st.recoveryLeft < 3 ? 'var(--accent-warn)' : 'var(--accent-ok)';
    } else {
      status.textContent = t('dialog.account.tfOff');
      status.style.color = 'var(--text-muted)';
    }
  }
  const setup = el('acct_tfSetupBtn');
  if (setup) setup.textContent = st.totp ? t('dialog.account.replaceAuthenticatorApp') : t('dialog.account.setUpAuthenticatorApp');
  const rec = el('acct_tfRecoveryBtn');
  if (rec) rec.hidden = !any;
  const rem = el('acct_tfRemoveBtn');
  if (rem) rem.hidden = !st.totp;

  const list = el('acct_tfPkList');
  if (list) {
    list.innerHTML = keys.length
      ? keys.map((k) => '<div style="display:flex;align-items:center;gap:.5rem;padding:.2rem 0">' +
        '<span style="flex:1"><strong>' + esc(k.name) + '</strong> <span style="color:var(--text-muted)">' +
        esc(t('dialog.account.tfPasskeyMeta', { host: k.rpId, added: day(k.createdAt), used: day(k.lastUsedAt) })) +
        '</span></span><button class="sbtn sbtn-ghost" type="button" data-pk-remove="' + esc(k.id) +
        '">' + esc(t('dialog.account.remove')) + '</button></div>').join('')
      : '<span style="color:var(--text-muted)">' + esc(t('dialog.account.tfNoneYet')) + '</span>';
  }
  const trusted = st.trusted || [];
  show('acct_tfTrustBlock', trusted.length > 0);
  const tl = el('acct_tfTrustList');
  if (tl) {
    tl.innerHTML = trusted.map((d) => '<div style="display:flex;align-items:center;gap:.5rem;padding:.2rem 0">' +
      '<span style="flex:1"><strong>' + esc(d.label) + '</strong>' +
      (d.current ? ' <span class="pill pill-sm pill-ok">' + esc(t('dialog.account.tfThisBrowser')) + '</span>' : '') +
      ' <span style="color:var(--text-muted)">' + esc(t('dialog.account.tfTrustedMeta', { ip: d.ip, created: day(d.createdAt), used: day(d.lastUsedAt), until: day(d.expiresAt) })) +
      '</span></span><button class="sbtn sbtn-ghost" type="button" data-trust-revoke="' + esc(d.id) +
      '">' + esc(t('dialog.account.revoke')) + '</button></div>').join('');
  }

  const here = !!st.passkeyHost && passkeysPossible();
  const add = el('acct_tfPkAddBtn');
  if (add) add.hidden = !here;
  const why = el('acct_tfPkWhy');
  if (why) {
    // passkeyWhyNot is the server's own sentence and stays as it sent it.
    why.textContent = here ? t('dialog.account.tfPasskeyHere', { host: st.passkeyHost ?? '' })
      : (st.passkeyWhyNot || t('dialog.account.tfNoPasskeys'));
  }
}

export function loadTwoFactor(): void {
  void fetch('/api/account/2fa').then((r) => r.json())
    .then((d) => { if (d && d.ok) renderTwoFactor(d as TwoFactorStatus); })
    .catch(() => {});
}

/** Close every panel and clear what they held. */
export function closeTwoFactor(): void {
  action = null;
  enrolId = '';
  removeId = '';
  show('acct_tfPwRow', false);
  show('acct_tfSetup', false);
  show('acct_tfCodes', false);
  for (const id of ['acct_tfPassword', 'acct_tfCode', 'acct_tfPkName']) {
    const f = el<HTMLInputElement>(id);
    if (f) f.value = '';
  }
  const img = el<HTMLImageElement>('acct_tfQr');
  if (img) img.removeAttribute('src');
  const key = el('acct_tfKey');
  if (key) key.textContent = '';
  const list = el('acct_tfCodeList');
  if (list) list.textContent = '';
}

/** Show a fresh set of recovery codes, once. */
export function showRecoveryCodes(codes: string[]): void {
  const list = el('acct_tfCodeList');
  if (list) list.textContent = codes.join('\n');
  const saved = el<HTMLInputElement>('acct_tfSaved');
  if (saved) saved.checked = false;
  const done = el<HTMLButtonElement>('acct_tfCodesDone');
  if (done) done.disabled = true;
  show('acct_tfCodes', true);
}

function ask(a: Action, target = ''): void {
  closeTwoFactor();
  say(true, '');
  action = a;
  removeId = target;
  // A passkey wants a name, so its prompt is shown even to an account with no
  // password; for anything else such an account goes straight through.
  if (!hasPassword && a !== 'passkeyAdd') {
    run('');
    return;
  }
  show('acct_tfPkNameRow', a === 'passkeyAdd');
  show('acct_tfPwField', hasPassword);
  show('acct_tfPwRow', true);
  el<HTMLInputElement>(a === 'passkeyAdd' ? 'acct_tfPkName' : 'acct_tfPassword')?.focus();
}

/** After a factor is added: the result line, and the codes if a set was made. */
function added(d: Record<string, unknown>, what: string): void {
  const codes = (d.recoveryCodes as string[]) || [];
  closeTwoFactor();
  const n = Number(d.revokedOtherSessions) || 0;
  say(true, withSignedOut(what, n));
  if (codes.length) showRecoveryCodes(codes);
  loadTwoFactor();
}

/** Make the passkey in the browser, then hand it to the server. */
function finishPasskey(d: Record<string, unknown>, name: string): void {
  const pk = d.publicKey as Record<string, unknown> | undefined;
  if (!pk) {
    say(false, t('dialog.account.tfPasskeyNoStart'));
    return;
  }
  const ceremony = String(d.ceremony || '');
  void navigator.credentials.create({ publicKey: creationOptions(pk) })
    .then((cred) => post('/api/account/2fa/passkey/finish',
      { ceremony, name, credential: attestationJSON(cred as PublicKeyCredential) }))
    .then((f) => {
      if (!f.ok) {
        say(false, String(f.error || t('dialog.account.tfFailed')));
        return;
      }
      added(f, t('dialog.account.tfPasskeyAdded'));
    }, (e) => say(false, passkeyText(e)));
}

function run(password: string): void {
  const a = action;
  if (!a) return;
  const name = el<HTMLInputElement>('acct_tfPkName')?.value.trim() || '';
  const body: Record<string, unknown> = { password };
  if (a === 'passkeyRemove') body.id = removeId;
  void post(URLS[a], body)
    .then((d) => {
      if (!d.ok) {
        say(false, String(d.error || t('dialog.account.tfFailed')));
        return;
      }
      show('acct_tfPwRow', false);
      const pw = el<HTMLInputElement>('acct_tfPassword');
      if (pw) pw.value = '';
      if (a === 'setup') {
        enrolId = String(d.enrolId || '');
        const img = el<HTMLImageElement>('acct_tfQr');
        const qr = String(d.qr || '');
        if (img && QR_SHAPE.test(qr)) img.src = qr;
        const key = el('acct_tfKey');
        if (key) key.textContent = String(d.key || '');
        show('acct_tfSetup', true);
        el<HTMLInputElement>('acct_tfCode')?.focus();
      } else if (a === 'passkeyAdd') {
        action = null;
        finishPasskey(d, name);
      } else if (a === 'remove' || a === 'passkeyRemove') {
        action = null;
        const n = Number(d.revokedOtherSessions) || 0;
        say(true, withSignedOut(a === 'remove' ? t('dialog.account.tfAppRemoved') : t('dialog.account.tfPasskeyRemoved'), n));
        loadTwoFactor();
      } else {
        action = null;
        showRecoveryCodes((d.recoveryCodes as string[]) || []);
        loadTwoFactor();
      }
    })
    .catch((e) => say(false, String(e)));
}

function confirmSetup(): void {
  const code = el<HTMLInputElement>('acct_tfCode')?.value.trim() || '';
  if (!code) {
    say(false, t('dialog.account.tfEnterCode'));
    return;
  }
  void post('/api/account/2fa/totp/confirm', { enrolId, code })
    .then((d) => {
      if (!d.ok) {
        say(false, String(d.error || t('dialog.account.tfFailed')));
        return;
      }
      added(d, t('dialog.account.tfOnNow'));
    })
    .catch((e) => say(false, String(e)));
}

function downloadCodes(): void {
  const text = el('acct_tfCodeList')?.textContent || '';
  if (!text) return;
  const blob = new Blob([t('dialog.account.tfRecoveryFile') + '\n\n' + text + '\n'],
    { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mikrodash-recovery-codes.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Forget one trusted device, or all of them. Taking access away needs no password. */
function revokeTrust(body: { id?: string; all?: boolean }): void {
  void post('/api/account/2fa/trusted/revoke', body)
    .then((d) => {
      if (!d.ok) {
        say(false, String(d.error || t('dialog.account.tfFailed')));
        return;
      }
      const n = Number(d.revoked) || 0;
      say(true, t('dialog.account.tfDeviceRevoked', { count: n }));
      loadTwoFactor();
    })
    .catch((e) => say(false, String(e)));
}

export function wireTwoFactor(): void {
  el('acct_tfTrustAllBtn')?.addEventListener('click', () => revokeTrust({ all: true }));
  el('acct_tfTrustList')?.addEventListener('click', (e) => {
    const t = (e as Event).target as HTMLElement | null;
    const id = t?.getAttribute?.('data-trust-revoke');
    if (id) revokeTrust({ id });
  });
  el('acct_tfSetupBtn')?.addEventListener('click', () => ask('setup'));
  el('acct_tfRemoveBtn')?.addEventListener('click', () => ask('remove'));
  el('acct_tfRecoveryBtn')?.addEventListener('click', () => ask('recovery'));
  el('acct_tfPkAddBtn')?.addEventListener('click', () => ask('passkeyAdd'));
  el('acct_tfPkList')?.addEventListener('click', (e) => {
    const t = (e as Event).target as HTMLElement | null;
    const id = t?.getAttribute?.('data-pk-remove');
    if (id) ask('passkeyRemove', id);
  });
  el('acct_tfPwGo')?.addEventListener('click', () => {
    run(el<HTMLInputElement>('acct_tfPassword')?.value || '');
  });
  el('acct_tfPassword')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') run(el<HTMLInputElement>('acct_tfPassword')?.value || '');
  });
  el('acct_tfPwCancel')?.addEventListener('click', () => { closeTwoFactor(); });
  el('acct_tfSetupCancel')?.addEventListener('click', () => { closeTwoFactor(); });
  el('acct_tfConfirmBtn')?.addEventListener('click', confirmSetup);
  el('acct_tfCode')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') confirmSetup();
  });
  el('acct_tfCopyBtn')?.addEventListener('click', () => {
    const text = el('acct_tfCodeList')?.textContent || '';
    copyText(text, (ok) => say(ok, ok ? t('common.copied') : t('dialog.account.tfCopyFailed')));
  });
  el('acct_tfDownloadBtn')?.addEventListener('click', downloadCodes);
  el('acct_tfSaved')?.addEventListener('change', () => {
    const done = el<HTMLButtonElement>('acct_tfCodesDone');
    if (done) done.disabled = !el<HTMLInputElement>('acct_tfSaved')?.checked;
  });
  el('acct_tfCodesDone')?.addEventListener('click', () => {
    closeTwoFactor();
    say(true, '');
  });
}
