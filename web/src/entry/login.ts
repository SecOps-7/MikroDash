/**
 * The login page's script.
 *
 * ── IT WAS THE LIVE REPO'S FILE UNTIL 2026-08-28 ────────────────────────────
 *
 * `web/public/login.js` was a byte-for-byte copy of `../MikroDash/public/login.js`.
 * The operator: "the port should stand on its own without any lingering JS from
 * the live repo." the login-page check drives this module and the live
 * file from one harness against the same DOM and compares what each does, so the
 * copy could be deleted rather than trusted.
 *
 * ── IT IS NOT PART OF `app.js` ──────────────────────────────────────────────
 *
 * `login.html` is served to somebody who has NO SESSION. Bundling this into the
 * app would ship the whole dashboard to an unauthenticated browser, and the app
 * bundle would fail on the first thing it did - there is no socket to open and
 * no `/api/*` that would answer. Separate entry point, separate document.
 *
 * ── THE THREE VIEWS ─────────────────────────────────────────────────────────
 *
 * `loadingView` is what the document ships showing, so a slow `/api/auth/status`
 * does not flash a sign-in form at somebody who is about to be sent to first-run
 * setup. Which of the other two replaces it is the SERVER's answer, and a failed
 * fetch falls back to the login form: a server that cannot answer is far more
 * likely to be busy than to be a fresh install, and offering "create the first
 * administrator" to somebody whose install already has one is the worse mistake.
 */

import { loadBranding } from '../branding';
import { applyI18n, initI18n, t } from '../i18n';
import publicEn from '../../locales/public/en.json';
import { assertionJSON, passkeyFailure, passkeysPossible, requestOptions } from '../webauthn';

const byId = (id: string): HTMLElement | null => document.getElementById(id);

function showError(elId: string, msg: string): void {
  const el = byId(elId);
  if (!el) return;
  // textContent, not innerHTML. `d.error` comes from the server and is shown
  // verbatim; the live file does the same, and this is the reason.
  el.textContent = msg;
  el.classList.add('visible');
}

function clearError(elId: string): void {
  const el = byId(elId);
  if (!el) return;
  el.textContent = '';
  el.classList.remove('visible');
}

/** The sentence for a failed passkey prompt, in the page's language. */
function passkeyText(e: unknown): string {
  const f = passkeyFailure(e);
  if (f.kind === 'cancelled') return t('login.passkeyCancelled');
  if (f.kind === 'exists') return t('login.passkeyExists');
  return t('login.passkeyFailed', { detail: f.detail });
}

/**
 * Where to go after a successful sign-in.
 *
 * ── AN OPEN REDIRECT IS THE WHOLE POINT OF THIS FUNCTION ────────────────────
 *
 * `?next=` is attacker-controlled: anybody can send a link. Four separate checks,
 * and each one is load-bearing:
 *
 *  1. CONTROL CHARACTERS are rejected outright. A newline in a Location header
 *     is a response-splitting primitive.
 *  2. The URL is PARSED and its ORIGIN compared, rather than the string being
 *     inspected. `//evil.example` and a backslash-smuggled authority both parse
 *     to a foreign origin, and neither looks foreign to a substring test.
 *  3. Only `pathname + search + hash` is returned - never the parsed URL - so
 *     even a same-origin absolute URL cannot smuggle credentials or a port.
 *  4. `//` and `/\` at the START are rejected even after all of that, because a
 *     browser reads both as protocol-relative and would leave the origin.
 *
 * Anything that fails is `/`, which is the app. There is no error path: a bad
 * `next` is not worth a message, and saying "that redirect looked hostile" tells
 * whoever sent the link that the check exists.
 */
function safeNext(): string {
  try {
    const raw = new URLSearchParams(window.location.search).get('next');
    // Written as \u escapes: the live file spells it `[\x00-\x1f]`, and a
    // literal control character in a source file is invisible to review.
    if (!raw || /[\u0000-\u001f]/.test(raw)) return '/';
    const u = new URL(raw, window.location.origin);
    if (u.origin !== window.location.origin) return '/';
    const p = u.pathname + u.search + u.hash;
    if (p.charAt(0) !== '/' || p.charAt(1) === '/' || p.charAt(1) === '\\') return '/';
    return p;
  } catch {
    // Fall through to the default.
  }
  return '/';
}

/**
 * The handoff into the app, after a session exists.
 *
 * ── ONE COPY, BECAUSE THERE ARE NOW TWO WAYS IN ────────────────────────────
 *
 * `preflight.ts` reads `justLoggedIn` on the next document and hides it, and
 * `main.ts` fades it back in once the app has rendered. All three have to agree
 * or THE APP RENDERS INVISIBLY - which it did, for one afternoon, when the port
 * had the first two and not the third. internal/verify pins the three.
 *
 * Single sign-in arrives back here by redirect and never runs the password
 * form, so it calls this rather than repeating it. A second copy of a
 * three-way handshake is a second thing to keep in step.
 */
function enterApp(): void {
  sessionStorage.setItem('justLoggedIn', '1');
  document.body.style.transition = 'opacity 1s ease';
  document.body.style.opacity = '0';
  // `replace`, not `assign`: the back button must not return to a login form
  // for a session that now exists.
  //
  // The 1000ms matches the transition exactly, so the navigation happens as the
  // fade completes rather than partway through it.
  setTimeout(() => { window.location.replace(safeNext()); }, 1000);
}

/**
 * The icon URL a provider button may load.
 *
 * ALLOW-LISTED BY SHAPE, exactly as branding.ts does its own. The URL comes
 * from the server, but this page draws it into an `src`, and a check by shape
 * costs nothing while making the list of things that can appear there finite.
 */
const SSO_ICON = /^\/brand\/sso\/[0-9a-f]{8,64}\.png\?v=\d+$/;

interface SSOButton { id: string; name: string; icon: string }

/**
 * Draw a button per enabled provider.
 *
 * NOTHING IS DRAWN when there are none, when the fetch fails, or when the
 * answer is not the shape expected. The password form is unaffected in every
 * one of those cases, which is the break-glass guarantee as this page sees it.
 */
function renderSSO(): void {
  const host = byId('ssoButtons');
  if (!host) return;
  void fetch('/api/auth/sso/providers', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then((d: { providers?: SSOButton[] }) => {
      const list = Array.isArray(d.providers) ? d.providers : [];
      if (!list.length) return;
      const next = new URLSearchParams(window.location.search).get('next') || '';
      // createElement and textContent: a translation is community text and
      // never markup.
      const sep = document.createElement('div');
      sep.className = 'sso-sep';
      sep.textContent = t('login.or');
      host.textContent = '';
      host.appendChild(sep);
      list.forEach((p) => {
        if (!p || typeof p.id !== 'string' || typeof p.name !== 'string') return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-sso';
        if (typeof p.icon === 'string' && SSO_ICON.test(p.icon)) {
          const img = document.createElement('img');
          img.src = p.icon;
          img.alt = '';
          btn.appendChild(img);
        }
        // textContent, never innerHTML: the name is operator-supplied and this
        // page renders it before anybody has signed in.
        const label = document.createElement('span');
        label.textContent = t('login.ssoSignIn', { name: p.name });
        btn.appendChild(label);
        btn.addEventListener('click', () => {
          window.location.href = '/api/auth/sso/' + encodeURIComponent(p.id)
            + '/start' + (next ? '?next=' + encodeURIComponent(next) : '');
        });
        host.appendChild(btn);
      });
    })
    .catch(() => {
      // Silent. A provider list that cannot be fetched means no SSO buttons,
      // never a broken login page.
    });
}

/**
 * The refusal a failed sign-in comes back with.
 *
 * The server sends a SHORT CODE and a reference, because it will not tell a
 * stranger which check failed. The reference is what joins this message to the
 * log line that explains it - without it the operator has a generic message
 * about a remote system they cannot see into.
 */
function showSSOError(): void {
  const q = new URLSearchParams(window.location.search);
  const code = q.get('err');
  if (!code) return;
  const said: Record<string, string> = {
    denied: t('login.ssoDenied'),
    expired: t('login.ssoExpired'),
    config: t('login.ssoConfig'),
    provider: t('login.ssoProvider'),
    token: t('login.ssoToken'),
  };
  const ref = q.get('ref');
  showError('loginError', (said[code] || t('login.signInFailed'))
    + (ref ? t('login.ssoRef', { ref }) : ''));
}

// ── THE SECOND STEP (#175) ──────────────────────────────────────────────────
//
// The server holds the sign-in as PENDING behind an HttpOnly cookie this page
// never sees; all this page sends is the code. A `restart` answer means the
// pending sign-in is gone (expired, too many wrong codes, locked), so the
// password form comes back with the message.

/** The "Trust this device" box: shown when the install allows it. */
function showTrust(days: number): void {
  const row = byId('tfTrustRow');
  if (row) row.style.display = days > 0 ? 'flex' : 'none';
  const box = byId('tfTrust') as HTMLInputElement | null;
  if (box) box.checked = false;
  const text = byId('tfTrustText');
  if (text) text.textContent = t('login.trustDeviceDays', { days });
}

function trustAsked(): boolean {
  const row = byId('tfTrustRow');
  return !!(byId('tfTrust') as HTMLInputElement | null)?.checked && row?.style.display !== 'none';
}

/** Show the second-step panel in place of the password form. */
function showSecond(methods: string[], trustDays = 0): void {
  showTrust(trustDays);
  const lv = byId('loginView');
  const sv = byId('secondView');
  if (lv) lv.style.display = 'none';
  if (sv) sv.style.display = '';
  clearError('tfError');
  // The passkey button only where it can work; the code field always, because
  // a recovery code is typed there whatever else the account has.
  const passkey = methods.includes('passkey') && passkeysPossible();
  const pkBtn = byId('tfPasskeyBtn');
  if (pkBtn) pkBtn.style.display = passkey ? '' : 'none';
  const prompt = byId('tfPrompt');
  if (prompt) {
    prompt.textContent = methods.includes('totp')
      ? t('login.promptTotp')
      : passkey ? t('login.promptPasskey')
        : t('login.promptRecovery');
  }
  const code = byId('tfCode') as HTMLInputElement | null;
  if (code) {
    code.value = '';
    code.focus();
  }
}

/** Back to the password form, with a message when there is one. */
function backToPassword(msg?: string): void {
  const lv = byId('loginView');
  const sv = byId('secondView');
  const tv = byId('setupTfView');
  if (tv) tv.style.display = 'none';
  if (sv) sv.style.display = 'none';
  if (lv) lv.style.display = '';
  if (msg) showError('loginError', msg);
  byId('loginPass')?.focus();
}

function verifySecond(): void {
  clearError('tfError');
  const input = byId('tfCode') as HTMLInputElement | null;
  const code = input?.value.trim() || '';
  if (!code) {
    showError('tfError', t('login.enterAppCode'));
    return;
  }
  const btn = byId('tfBtn') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = t('login.verifying');
  }
  const done = (): void => {
    if (btn) {
      btn.disabled = false;
      btn.textContent = t('login.verify');
    }
  };
  void fetch('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, trust: trustAsked() }),
  })
    .then((r) => r.json())
    .then((d: { ok?: boolean; error?: string; restart?: boolean }) => {
      done();
      if (d.ok) {
        enterApp();
        return;
      }
      if (d.restart) {
        backToPassword(d.error || t('login.pleaseSignInAgain'));
        return;
      }
      if (input) input.value = '';
      showError('tfError', d.error || t('login.wrongCode'));
      input?.focus();
    })
    .catch(() => {
      done();
      showError('tfError', t('login.networkError'));
    });
}

/** Answer the second step with a passkey. */
function usePasskey(): void {
  clearError('tfError');
  const btn = byId('tfPasskeyBtn') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  const done = (): void => { if (btn) btn.disabled = false; };
  const post = (url: string, body?: unknown): Promise<{ ok?: boolean; error?: string; restart?: boolean; publicKey?: Record<string, unknown> }> =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  void post('/api/auth/2fa/passkey/begin')
    .then((d) => {
      if (!d.ok || !d.publicKey) {
        done();
        if (d.restart) backToPassword(d.error || t('login.pleaseSignInAgain'));
        else showError('tfError', d.error || t('login.passkeyStartFailed'));
        return undefined;
      }
      return navigator.credentials.get({ publicKey: requestOptions(d.publicKey) })
        .then((cred) => post('/api/auth/2fa/passkey/finish',
          { credential: assertionJSON(cred as PublicKeyCredential), trust: trustAsked() }))
        .then((f) => {
          done();
          if (f.ok) {
            enterApp();
            return;
          }
          if (f.restart) backToPassword(f.error || t('login.pleaseSignInAgain'));
          else showError('tfError', f.error || t('login.passkeyRefused'));
        }, (e) => {
          done();
          showError('tfError', passkeyText(e));
        });
    })
    .catch(() => {
      done();
      showError('tfError', t('login.networkError'));
    });
}

// ── SET-UP AT SIGN-IN, WHEN TWO-FACTOR SIGN-IN IS REQUIRED ─────────────────
//
// The account has no second factor and the install requires one, so the
// sign-in is held until an authenticator app is set up. The session exists
// once the code verifies; the recovery codes are shown before entering the
// app, because this is the only time they are.

/** A QR image is only ever a PNG data URI the server drew. */
const QR_SHAPE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
let setupEnrolId = '';

type Answer = { ok?: boolean; error?: string; restart?: boolean; enrolId?: string; qr?: string;
  key?: string; recoveryCodes?: string[] };

function postAnswer(url: string, body?: unknown): Promise<Answer> {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
}

function showSetup(): void {
  const lv = byId('loginView');
  const sv = byId('secondView');
  const tv = byId('setupTfView');
  if (lv) lv.style.display = 'none';
  if (sv) sv.style.display = 'none';
  if (tv) tv.style.display = '';
  clearError('stfError');
  void postAnswer('/api/auth/2fa/setup/begin')
    .then((d) => {
      if (!d.ok) {
        if (d.restart) backToPassword(d.error || t('login.pleaseSignInAgain'));
        else showError('stfError', d.error || t('login.setupTfStartFailed'));
        return;
      }
      setupEnrolId = d.enrolId || '';
      const img = byId('stfQr') as HTMLImageElement | null;
      if (img && QR_SHAPE.test(d.qr || '')) img.src = d.qr || '';
      const key = byId('stfKey');
      if (key) key.textContent = d.key || '';
      byId('stfCode')?.focus();
    })
    .catch(() => showError('stfError', t('login.networkError')));
}

function confirmSetup(): void {
  clearError('stfError');
  const input = byId('stfCode') as HTMLInputElement | null;
  const code = input?.value.trim() || '';
  if (!code) {
    showError('stfError', t('login.enterAppShows'));
    return;
  }
  const btn = byId('stfBtn') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  void postAnswer('/api/auth/2fa/setup/confirm', { enrolId: setupEnrolId, code })
    .then((d) => {
      if (btn) btn.disabled = false;
      if (d.ok) {
        const form = byId('stfForm');
        if (form) form.style.display = 'none';
        const list = byId('stfCodeList');
        if (list) list.textContent = (d.recoveryCodes || []).join('\n');
        // Held until the person says the codes are saved, whatever the
        // markup started as.
        const saved = byId('stfSaved') as HTMLInputElement | null;
        if (saved) saved.checked = false;
        const go = byId('stfContinue') as HTMLButtonElement | null;
        if (go) go.disabled = true;
        const codes = byId('stfCodes');
        if (codes) codes.style.display = '';
        return;
      }
      if (d.restart) {
        backToPassword(d.error || t('login.pleaseSignInAgain'));
        return;
      }
      if (input) input.value = '';
      showError('stfError', d.error || t('login.wrongCode'));
      input?.focus();
    })
    .catch(() => {
      if (btn) btn.disabled = false;
      showError('stfError', t('login.networkError'));
    });
}

function wireSetup(): void {
  byId('stfBtn')?.addEventListener('click', confirmSetup);
  byId('stfCode')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') confirmSetup();
  });
  byId('stfSaved')?.addEventListener('change', () => {
    const go = byId('stfContinue') as HTMLButtonElement | null;
    if (go) go.disabled = !(byId('stfSaved') as HTMLInputElement | null)?.checked;
  });
  byId('stfContinue')?.addEventListener('click', () => {
    const list = byId('stfCodeList');
    if (list) list.textContent = '';
    enterApp();
  });
  byId('stfBack')?.addEventListener('click', (e) => {
    (e as Event).preventDefault();
    void fetch('/api/auth/2fa/cancel', { method: 'POST' }).catch(() => {});
    backToPassword();
  });
}

/**
 * Back from a provider with a local second step to answer (`?second=1`): the
 * server holds the sign-in, and says what it needs.
 */
function resumeSecondStep(): void {
  void fetch('/api/auth/2fa/state', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then((d: { pending?: boolean; setup?: boolean; methods?: string[]; trustDays?: number }) => {
      if (!d.pending) {
        showError('loginError', t('login.signInExpired'));
        return;
      }
      if (d.setup) showSetup();
      else showSecond(d.methods || [], d.trustDays || 0);
    })
    .catch(() => showError('loginError', t('login.networkError')));
}

// ── SIGNING IN WITH A PASSKEY ALONE ─────────────────────────────────────────
//
// No username: the browser offers the passkeys it holds for this address and
// the one chosen says which account it is. It must be unlocked with the
// device's PIN or biometric, which the server requires.

function passwordlessSignIn(): void {
  clearError('loginError');
  const btn = byId('pkLoginBtn') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  const done = (): void => { if (btn) btn.disabled = false; };
  void postAnswer('/api/auth/passkey/begin')
    .then((d) => {
      const pk = (d as { publicKey?: Record<string, unknown> }).publicKey;
      const ceremony = (d as { ceremony?: string }).ceremony || '';
      if (!d.ok || !pk) {
        done();
        showError('loginError', d.error || t('login.passkeyStartFailed'));
        return undefined;
      }
      return navigator.credentials.get({ publicKey: requestOptions(pk) })
        .then((cred) => postAnswer('/api/auth/passkey/finish',
          { ceremony, credential: assertionJSON(cred as PublicKeyCredential) }))
        .then((f) => {
          done();
          if (f.ok) {
            enterApp();
            return;
          }
          showError('loginError', f.error || t('login.passkeyRefused'));
        }, (e) => {
          done();
          showError('loginError', passkeyText(e));
        });
    })
    .catch(() => {
      done();
      showError('loginError', t('login.networkError'));
    });
}

function wireSecondStep(): void {
  byId('tfPasskeyBtn')?.addEventListener('click', usePasskey);
  byId('tfBtn')?.addEventListener('click', verifySecond);
  byId('tfCode')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') verifySecond();
  });
  byId('tfBack')?.addEventListener('click', (e) => {
    (e as Event).preventDefault();
    // Thrown away on the server too, so the pending sign-in does not linger.
    void fetch('/api/auth/2fa/cancel', { method: 'POST' }).catch(() => {});
    backToPassword();
  });
}

function main(): void {
  // The install's own name and icon, before anybody signs in (issue #131).
  void loadBranding(t('login.titleSuffix'));
  const loginView = byId('loginView');
  const firstRunView = byId('firstRunView');
  const loadingView = byId('loadingView');

  // ── Which view ────────────────────────────────────────────────────────────
  void fetch('/api/auth/status')
    .then((r) => r.json())
    .then((d: { firstRun?: boolean; session?: unknown }) => {
      if (loadingView) loadingView.style.display = 'none';
      if (d.firstRun) {
        if (firstRunView) firstRunView.style.display = '';
        byId('setupCode')?.focus();
      } else {
        if (loginView) loginView.style.display = '';
        // ── BACK FROM A PROVIDER ────────────────────────────────────────
        //
        // The callback set the session cookie and redirected here, so the
        // browser never ran the password form and never did the handshake.
        // SCOPED TO ?sso=1 on purpose: a plain /login while already signed in
        // keeps showing the form exactly as it does today, so this adds a path
        // instead of changing one.
        // `session`, NOT an `authenticated` flag: this route has no such field
        // and never had one. A branch reading it would be permanently false,
        // the page would sit on the login form with a valid cookie, and nothing
        // would say why.
        if (new URLSearchParams(window.location.search).get('sso') === '1' && d.session) {
          enterApp();
          return;
        }
        showSSOError();
        renderSSO();
        byId('loginUser')?.focus();
        if (new URLSearchParams(window.location.search).get('second') === '1') resumeSecondStep();
      }
    })
    .catch(() => {
      // See the header: a server that cannot answer is far more likely to be
      // busy than to be a fresh install.
      if (loadingView) loadingView.style.display = 'none';
      if (loginView) loginView.style.display = '';
    });

  // ── Sign in ───────────────────────────────────────────────────────────────
  function doLogin(): void {
    clearError('loginError');
    const username = (byId('loginUser') as HTMLInputElement | null)?.value.trim() || '';
    const password = (byId('loginPass') as HTMLInputElement | null)?.value || '';
    if (!username || !password) {
      showError('loginError', t('login.enterBoth'));
      return;
    }
    const btn = byId('loginBtn') as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = t('login.signingIn');
    }
    void fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
      .then((r) => r.json())
      .then((d: { ok?: boolean; error?: string; second?: boolean; setup?: boolean; methods?: string[]; trustDays?: number }) => {
        if (d.ok) {
          enterApp();
          return;
        }
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('login.signIn');
        }
        if (d.second) {
          // The password was right and the account has a second factor.
          // The password field is cleared: it has done its job, and leaving
          // it filled behind the second panel helps nobody.
          const pass = byId('loginPass') as HTMLInputElement | null;
          if (pass) pass.value = '';
          if (d.setup) showSetup();
          else showSecond(d.methods || [], d.trustDays || 0);
          return;
        }
        showError('loginError', d.error || t('login.signInFailed'));
      })
      .catch(() => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('login.signIn');
        }
        showError('loginError', t('login.networkError'));
      });
  }

  byId('loginBtn')?.addEventListener('click', doLogin);
  wireSecondStep();
  wireSetup();
  const pkLogin = byId('pkLoginBtn');
  if (pkLogin && passkeysPossible()) {
    pkLogin.style.display = '';
    pkLogin.addEventListener('click', passwordlessSignIn);
  }
  byId('loginPass')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') doLogin();
  });
  // Enter in the USERNAME moves to the password rather than submitting. A form
  // that signed in on the first Enter would submit an empty password and answer
  // with a failure the person did not ask for.
  byId('loginUser')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') byId('loginPass')?.focus();
  });

  // ── First-run setup ───────────────────────────────────────────────────────
  function doSetup(): void {
    clearError('setupError');
    const setupCode = (byId('setupCode') as HTMLInputElement | null)?.value.trim() || '';
    const username = (byId('setupUser') as HTMLInputElement | null)?.value.trim() || '';
    const password = (byId('setupPass') as HTMLInputElement | null)?.value || '';
    const confirm = (byId('setupPass2') as HTMLInputElement | null)?.value || '';
    if (!setupCode) { showError('setupError', t('login.enterSetupCode')); return; }
    if (!username) { showError('setupError', t('login.usernameRequired')); return; }
    // FOUR, not eight. Reproduced rather than improved: the server enforces its
    // own rule and this is only the early message, so raising it here would
    // reject a password the install would have accepted.
    if (password.length < 4) {
      showError('setupError', t('login.passwordShort'));
      return;
    }
    if (password !== confirm) { showError('setupError', t('login.passwordMismatch')); return; }
    const btn = byId('setupBtn') as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = t('login.creatingAccount');
    }
    void fetch('/api/users/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, setupCode }),
    })
      .then((r) => r.json())
      .then((d: { ok?: boolean; error?: string }) => {
        if (d.ok) {
          // NOT a redirect. The account exists but there is no session yet, so
          // this hands over to the sign-in form with the username already filled
          // and the cursor in the password - one field to type, rather than a
          // bounce through a login page that would look like the setup failed.
          if (firstRunView) firstRunView.style.display = 'none';
          if (loginView) loginView.style.display = '';
          const u = byId('loginUser') as HTMLInputElement | null;
          if (u) u.value = username;
          byId('loginPass')?.focus();
        } else {
          if (btn) {
            btn.disabled = false;
            btn.textContent = t('login.createAccount');
          }
          showError('setupError', d.error || t('login.setupFailed'));
        }
      })
      .catch(() => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('login.createAccount');
        }
        showError('setupError', t('login.networkError'));
      });
  }

  byId('setupBtn')?.addEventListener('click', doSetup);
  byId('setupPass2')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') doSetup();
  });
}

// ── FIRST PAINT ─────────────────────────────────────────────────────────────
//
// login.html keeps the page hidden (html:not(.i18n-ready)) until the stored
// language is applied, so English is never shown and then swapped. The wait is
// bounded: initI18n gives up on a language fetch after 5 seconds and the page
// stays in English, and the stylesheet reveals it on its own a second later if
// this script never gets that far. The public catalog only: the app's is
// served to signed-in sessions and has no business in this bundle.
void initI18n(publicEn, '/locales/public/', ['{lng}'])
  .catch(() => 'en')
  .then(() => {
    // Whatever applying the language does, the page is revealed and main() runs:
    // a sign-in page that stays on "Loading..." is a locked-out operator.
    try {
      applyI18n(document);
    } catch (e) {
      console.error('i18n: applying the language failed, the page stays as drawn', e);
    } finally {
      document.documentElement.classList.add('i18n-ready');
      main();
    }
  });
