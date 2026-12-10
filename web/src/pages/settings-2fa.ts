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
import { t } from '../i18n';

let wired = false;

function setToggle(on: boolean): void {
  const box = el<HTMLInputElement>('tfRequireToggle');
  if (box) box.checked = on;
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
      void notice(t('pages.settings.auth.notChanged'), (j && j.error) || t('pages.settings.auth.settingNotSaved'));
      return;
    }
    setTrustDays(Number(j.trustDays) || 0);
  } catch {
    trustDaysNow = before;
    setTrustDays(before);
    void notice(t('pages.settings.auth.notChanged'), t('pages.settings.auth.requestFailed'));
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
      void notice(t('pages.settings.auth.notChanged'), (j && j.error) || t('pages.settings.auth.switchNotSaved'));
      return;
    }
    setToggle(!!j.require);
  } catch {
    setToggle(!require);
    void notice(t('pages.settings.auth.notChanged'), t('pages.settings.auth.requestFailed'));
  }
}

/** Read the switch, and wire it the first time. */
export async function loadTwoFactorPolicy(): Promise<void> {
  const req = el<HTMLInputElement>('tfRequireToggle');
  if (!req) return;
  if (!wired) {
    wired = true;
    const sel = el<HTMLSelectElement>('tfTrustDays');
    sel?.addEventListener('change', () => {
      const before = trustDaysNow;
      trustDaysNow = Number(sel.value) || 0;
      void putTrustDays(trustDaysNow, before);
    });
    req.addEventListener('change', () => {
      const on = req.checked;
      if (!on) {
        void putPolicy(false);
        return;
      }
      void confirmAction({
        title: t('pages.settings.auth.requireTitle'),
        message: t('pages.settings.auth.requireMessage'),
        confirmLabel: t('pages.settings.auth.requireIt'),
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
    title: t('pages.settings.auth.resetTitle'),
    message: t('pages.settings.auth.resetMessage', { name: user.username }),
    confirmLabel: t('pages.settings.auth.reset'), danger: true,
  }))) return;
  try {
    const r = await fetch('/api/users/' + encodeURIComponent(user.id) + '/2fa/reset',
      { method: 'POST', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) void notice(t('pages.settings.auth.resetRefused'), (j && j.error) || t('pages.settings.auth.resetFailedFallback'));
  } catch {
    void notice(t('pages.settings.auth.resetFailedFallback'), t('pages.settings.auth.requestFailed'));
  }
  await reload();
}
