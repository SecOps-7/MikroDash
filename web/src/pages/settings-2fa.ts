// Two-factor sign-in, the administrator's controls (#175, phase 3): the
// "Require Two-Factor Sign-In" switch on the Authentication card, and Reset
// 2FA on a Users row.
//
// ── THE SWITCH SAVES AT ONCE ────────────────────────────────────────────────
//
// It is not in the settings store, so the card's Save button does not carry
// it: a change is sent when it is made, read back from the answer, and put
// back if the server refused it. Turning it on asks first, because everyone
// without a factor meets a set-up screen at their next sign-in.

import { el } from '../dom';
import { confirmAction, notice } from '../confirm';

let wired = false;

function setToggle(on: boolean): void {
  const t = el<HTMLInputElement>('tfRequireToggle');
  if (t) t.checked = on;
}

function setTrustDays(n: number): void {
  const sel = el<HTMLSelectElement>('tfTrustDays');
  if (sel) sel.value = String(n);
}

async function putTrustDays(n: number, before: number): Promise<void> {
  try {
    const r = await fetch('/api/twofactor/policy', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trustDays: n }),
    });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) {
      trustDaysNow = before;
      setTrustDays(before);
      void notice('Not changed', (j && j.error) || 'The setting could not be saved');
      return;
    }
    setTrustDays(Number(j.trustDays) || 0);
  } catch {
    trustDaysNow = before;
    setTrustDays(before);
    void notice('Not changed', 'Request failed');
  }
}

let trustDaysNow = 30;

async function putPolicy(require: boolean): Promise<void> {
  try {
    const r = await fetch('/api/twofactor/policy', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ require }),
    });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) {
      setToggle(!require);
      void notice('Not changed', (j && j.error) || 'The switch could not be saved');
      return;
    }
    setToggle(!!j.require);
  } catch {
    setToggle(!require);
    void notice('Not changed', 'Request failed');
  }
}

/** Read the switch, and wire it the first time. */
export async function loadTwoFactorPolicy(): Promise<void> {
  const t = el<HTMLInputElement>('tfRequireToggle');
  if (!t) return;
  if (!wired) {
    wired = true;
    const sel = el<HTMLSelectElement>('tfTrustDays');
    sel?.addEventListener('change', () => {
      const before = trustDaysNow;
      trustDaysNow = Number(sel.value) || 0;
      void putTrustDays(trustDaysNow, before);
    });
    t.addEventListener('change', () => {
      const on = t.checked;
      if (!on) {
        void putPolicy(false);
        return;
      }
      void confirmAction({
        title: 'Require two-factor sign-in?',
        message: 'Everyone without an authenticator app or a passkey, you included, sets one up at their next sign-in. Nobody is exempt.',
        confirmLabel: 'Require It',
      }).then((ok) => {
        if (ok) void putPolicy(true);
        else setToggle(false);
      });
    });
  }
  try {
    const r = await fetch('/api/twofactor/policy', { credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    if (j && j.ok) {
      setToggle(!!j.require);
      trustDaysNow = Number(j.trustDays) || 0;
      setTrustDays(trustDaysNow);
    }
  } catch {
    // The switch keeps its last value; the Users table says more if the
    // server is unreachable.
  }
}

/** Reset one person's second factors, after asking. */
export async function resetTwoFactor(user: { id: string; username: string },
  reload: () => Promise<void>): Promise<void> {
  if (!(await confirmAction({
    title: 'Reset two-factor sign-in?',
    message: user.username + ' loses every authenticator app, passkey and recovery code, and is signed out everywhere. '
      + 'They sign in with the password alone until they set one up again, or set one up at once if it is required.',
    confirmLabel: 'Reset', danger: true,
  }))) return;
  try {
    const r = await fetch('/api/users/' + encodeURIComponent(user.id) + '/2fa/reset',
      { method: 'POST', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) void notice('Reset refused', (j && j.error) || 'Reset failed');
  } catch {
    void notice('Reset failed', 'Request failed');
  }
  await reload();
}
