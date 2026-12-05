// The account modal's Two-Factor Sign-In card (#175).
//
// ── EVERY CHANGE ASKS FOR THE PASSWORD FIRST ────────────────────────────────
//
// Set up, remove and new recovery codes all go through one password prompt,
// because the server asks for it on all three. An account made by single
// sign-on has no password; the server accepts a fresh session instead, so for
// it the prompt is skipped and the request goes straight through.
//
// ── THE SECRET AND THE CODES ARE SHOWN ONCE, AND THEN TAKEN OFF THE PAGE ────
//
// The QR code and key come back in one response and are cleared when the panel
// closes. The recovery codes are cleared when "Done" is pressed, so they do not
// sit in the DOM of a dashboard left open.

import { copyText, el } from './dom.js';

export interface TwoFactorStatus {
  totp: boolean;
  recoveryLeft: number;
  hasPassword: boolean;
}

type Action = 'setup' | 'remove' | 'recovery';

let action: Action | null = null;
let enrolId = '';
let hasPassword = true;

/** A QR image is only ever a PNG data URI the server drew. */
const QR_SHAPE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

const URLS: Record<Action, string> = {
  setup: '/api/account/2fa/totp/begin',
  remove: '/api/account/2fa/totp/remove',
  recovery: '/api/account/2fa/recovery',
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

/** The status line and which buttons apply. */
export function renderTwoFactor(st: TwoFactorStatus): void {
  hasPassword = st.hasPassword !== false;
  const status = el('acct_tfStatus');
  if (status) {
    if (st.totp) {
      let line = 'On: an authenticator app is set up. ' + st.recoveryLeft +
        ' recovery code' + (st.recoveryLeft === 1 ? '' : 's') + ' left.';
      if (st.recoveryLeft < 3) line += ' Make new ones soon.';
      status.textContent = line;
      status.style.color = st.recoveryLeft < 3 ? 'var(--accent-warn)' : 'var(--accent-ok)';
    } else {
      status.textContent = 'Off. Add an authenticator app so a password alone cannot sign in to your account.';
      status.style.color = 'var(--text-muted)';
    }
  }
  const setup = el('acct_tfSetupBtn');
  if (setup) setup.textContent = st.totp ? 'Replace Authenticator App' : 'Set Up Authenticator App';
  const rec = el('acct_tfRecoveryBtn');
  if (rec) rec.hidden = !st.totp;
  const rem = el('acct_tfRemoveBtn');
  if (rem) rem.hidden = !st.totp;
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
  show('acct_tfPwRow', false);
  show('acct_tfSetup', false);
  show('acct_tfCodes', false);
  for (const id of ['acct_tfPassword', 'acct_tfCode']) {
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

function ask(a: Action): void {
  closeTwoFactor();
  say(true, '');
  action = a;
  if (!hasPassword) {
    run('');
    return;
  }
  show('acct_tfPwRow', true);
  el<HTMLInputElement>('acct_tfPassword')?.focus();
}

function run(password: string): void {
  const a = action;
  if (!a) return;
  void post(URLS[a], { password })
    .then((d) => {
      if (!d.ok) {
        say(false, String(d.error || 'Failed'));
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
      } else if (a === 'remove') {
        action = null;
        const n = Number(d.revokedOtherSessions) || 0;
        say(true, 'Authenticator app removed' +
          (n ? ' - signed out of ' + n + ' other session(s)' : ''));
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
    say(false, 'Enter the code your app shows');
    return;
  }
  void post('/api/account/2fa/totp/confirm', { enrolId, code })
    .then((d) => {
      if (!d.ok) {
        say(false, String(d.error || 'Failed'));
        return;
      }
      const codes = (d.recoveryCodes as string[]) || [];
      closeTwoFactor();
      const n = Number(d.revokedOtherSessions) || 0;
      say(true, 'Two-factor sign-in is on' +
        (n ? ' - signed out of ' + n + ' other session(s)' : ''));
      if (codes.length) showRecoveryCodes(codes);
      loadTwoFactor();
    })
    .catch((e) => say(false, String(e)));
}

function downloadCodes(): void {
  const text = el('acct_tfCodeList')?.textContent || '';
  if (!text) return;
  const blob = new Blob(['MikroDash recovery codes. Each one signs you in once.\n\n' + text + '\n'],
    { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mikrodash-recovery-codes.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function wireTwoFactor(): void {
  el('acct_tfSetupBtn')?.addEventListener('click', () => ask('setup'));
  el('acct_tfRemoveBtn')?.addEventListener('click', () => ask('remove'));
  el('acct_tfRecoveryBtn')?.addEventListener('click', () => ask('recovery'));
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
    copyText(text, (ok) => say(ok, ok ? 'Copied' : 'Could not copy: select the codes and copy them by hand'));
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
