/**
 * Two-factor sign-in (#175): the login page's second step and the account
 * modal's card, driven through the real modules against a stub DOM and a
 * scripted server.
 *
 * ── WHAT EACH CASE PROVES ───────────────────────────────────────────────────
 *
 * The login page must show the second panel ONLY when the server asks for it,
 * must enter the app only on `ok`, and must fall back to the password form on
 * `restart`. The account card must refuse to draw a QR image that is not a PNG
 * data URI, and must keep the recovery codes on screen until the person says
 * they have saved them.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ESBUILD = path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild');
const OUTDIR = path.join(ROOT, 'web', 'dist', '_compare');
fs.mkdirSync(OUTDIR, { recursive: true });

function bundle(entry: string, name: string): string {
  const out = path.join(OUTDIR, name);
  execFileSync(ESBUILD, [path.join(ROOT, 'web', 'src', entry), '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--bundle', '--format=cjs',
    '--platform=node', '--outfile=' + out, '--log-level=warning'], { stdio: 'inherit' });
  return out;
}

const LOGIN = bundle('entry/login.ts', 'two-factor-login.cjs');
const ACCOUNT = bundle('account-2fa.ts', 'two-factor-account.cjs');

function makeEl(id: string) {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const attrs: Record<string, string> = {};
  const node: any = {
    id, value: '', textContent: '', innerHTML: '', style: {}, hidden: false,
    checked: false, disabled: false, src: '',
    focus() {},
    setAttribute: (k: string, v: string) => { attrs[k] = v; if (k === 'src') node.src = v; },
    removeAttribute: (k: string) => { delete attrs[k]; if (k === 'src') node.src = ''; },
    getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    fire: (ev: string, arg?: unknown) => (listeners[ev] || []).forEach((fn) => fn(arg || { preventDefault() {} })),
    classList: { add() {}, remove() {}, contains: () => false },
    appendChild() {},
    click() {},
  };
  return node;
}

function makeDoc(ids: string[]) {
  const els: Record<string, any> = {};
  ids.forEach((id) => { els[id] = makeEl(id); });
  (global as any).document = {
    getElementById: (id: string) => els[id] || null,
    createElement: () => makeEl(''),
    body: { style: {} },
    documentElement: { lang: '', classList: { add() {} } },
    title: '',
    querySelector: () => null,
    querySelectorAll: () => [],
    head: { appendChild() {} },
  };
  return els;
}

/** A scripted server: each URL answers from a queue of bodies. */
function serve(routes: Record<string, unknown[]>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  (global as any).fetch = (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    const q = routes[url] || [{}];
    const body = q.length > 1 ? q.shift() : q[0];
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  return calls;
}

const flush = () => new Promise((r) => setTimeout(r, 5));

/** A browser that can or cannot use passkeys, with a scripted authenticator. */
function passkeyBrowser(can: boolean) {
  const asked: string[] = [];
  const cred = (kind: string) => ({
    id: 'AQID', rawId: new Uint8Array([1, 2, 3]).buffer, type: 'public-key',
    response: kind === 'get'
      ? { clientDataJSON: new Uint8Array([4]).buffer, authenticatorData: new Uint8Array([5]).buffer,
        signature: new Uint8Array([6]).buffer, userHandle: null }
      : { clientDataJSON: new Uint8Array([4]).buffer, attestationObject: new Uint8Array([7]).buffer,
        getTransports: () => ['internal'] },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { languages: ['en'], credentials: {
      get: (o: any) => { asked.push('get:' + new Uint8Array(o.publicKey.challenge).length); return Promise.resolve(cred('get')); },
      create: (o: any) => { asked.push('create:' + new Uint8Array(o.publicKey.user.id).length); return Promise.resolve(cred('create')); },
    } },
  });
  return { asked, extend: (w: any) => Object.assign(w, can ? { isSecureContext: true, PublicKeyCredential: function () {} } : { isSecureContext: false }) };
}

let failed = 0;
async function check(what: string, fn: () => Promise<void> | void) {
  try { await fn(); say('  ok   ' + what); }
  catch (e) { failed++; say('  FAIL ' + what + '\n       ' + (e as Error).message); }
}

const LOGIN_IDS = ['loadingView', 'loginView', 'firstRunView', 'secondView', 'loginUser', 'loginPass',
  'loginBtn', 'loginError', 'ssoButtons', 'tfCode', 'tfBtn', 'tfError', 'tfBack', 'tfPrompt', 'tfPasskeyBtn',
  'setupBtn', 'setupPass2', 'setupError', 'setupTfView', 'stfForm', 'stfQr', 'stfKey', 'stfCode', 'stfBtn',
  'stfCodes', 'stfCodeList', 'stfSaved', 'stfContinue', 'stfError', 'stfBack', 'pkLoginBtn',
  'tfTrustRow', 'tfTrust', 'tfTrustText'];

async function mountLogin(routes: Record<string, unknown[]>, passkeys = false, search = '') {
  const els = makeDoc(LOGIN_IDS);
  const store: Record<string, string> = {};
  (global as any).sessionStorage = { setItem: (k: string, v: string) => { store[k] = v; } };
  const replaced: string[] = [];
  const browser = passkeyBrowser(passkeys);
  (global as any).window = browser.extend({ location: { search, origin: 'http://x', replace: (u: string) => replaced.push(u) } });
  const calls = serve({ '/api/auth/status': [{ firstRun: false, session: null }],
    '/api/auth/sso/providers': [{ providers: [] }], '/api/branding': [{}], ...routes });
  delete require.cache[require.resolve(LOGIN)];
  require(LOGIN);
  await flush();
  return { els, store, calls, asked: browser.asked };
}

async function main() {
  say('two-factor sign-in: the login page');

  await check('a password for an account with a second factor shows the second panel, not the app', async () => {
    const m = await mountLogin({ '/api/auth/login': [{ ok: false, second: true, methods: ['totp'] }] });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    assert.equal(m.els.secondView.style.display, '', 'the second panel is not shown');
    assert.equal(m.els.loginView.style.display, 'none', 'the password form is still shown');
    assert.equal(m.store.justLoggedIn, undefined, 'the app was entered on the password alone');
    assert.equal(m.els.loginPass.value, '', 'the password was left in its field');
  });

  await check('a right code enters the app; a wrong one stays on the panel', async () => {
    const m = await mountLogin({
      '/api/auth/login': [{ ok: false, second: true }],
      '/api/auth/2fa/verify': [{ ok: false, error: 'That code is not right.' }, { ok: true }],
    });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    m.els.tfCode.value = '000000';
    m.els.tfBtn.fire('click');
    await flush();
    assert.equal(m.els.tfError.textContent, 'That code is not right.');
    assert.equal(m.store.justLoggedIn, undefined, 'a wrong code entered the app');
    m.els.tfCode.value = '123456';
    m.els.tfBtn.fire('click');
    await flush();
    assert.equal(m.store.justLoggedIn, '1', 'a right code did not enter the app');
    const sent = m.calls.filter((c) => c.url === '/api/auth/2fa/verify').map((c) => (c.body as any).code);
    assert.deepEqual(sent, ['000000', '123456']);
  });

  await check('a restart answer goes back to the password form with the message', async () => {
    const m = await mountLogin({
      '/api/auth/login': [{ ok: false, second: true }],
      '/api/auth/2fa/verify': [{ ok: false, restart: true, error: 'Too many wrong codes. Please sign in again.' }],
    });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    m.els.tfCode.value = '000000';
    m.els.tfBtn.fire('click');
    await flush();
    assert.equal(m.els.loginView.style.display, '', 'the password form did not come back');
    assert.equal(m.els.secondView.style.display, 'none');
    assert.equal(m.els.loginError.textContent, 'Too many wrong codes. Please sign in again.');
  });

  await check('an account with no second factor still signs straight in', async () => {
    const m = await mountLogin({ '/api/auth/login': [{ ok: true }] });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    assert.equal(m.store.justLoggedIn, '1');
    assert.notEqual(m.els.secondView.style.display, '', 'the second panel appeared for no reason');
  });


  await check('a passkey button appears only for an account with one, in a browser that can use it', async () => {
    for (const [methods, can, want] of [[['totp', 'recovery'], true, 'none'], [['passkey', 'recovery'], false, 'none'],
      [['passkey', 'recovery'], true, '']] as Array<[string[], boolean, string]>) {
      const m = await mountLogin({ '/api/auth/login': [{ ok: false, second: true, methods }] }, can);
      m.els.loginUser.value = 'ops';
      m.els.loginPass.value = 'pw';
      m.els.loginBtn.fire('click');
      await flush();
      assert.equal(m.els.tfPasskeyBtn.style.display, want,
        'methods ' + methods.join(',') + ', browser can: ' + can);
    }
  });

  await check('the passkey button signs in through begin, the browser, and finish', async () => {
    const m = await mountLogin({
      '/api/auth/login': [{ ok: false, second: true, methods: ['passkey'] }],
      '/api/auth/2fa/passkey/begin': [{ ok: true, publicKey: { challenge: 'AAECAwQF', allowCredentials: [{ id: 'AQID', type: 'public-key' }] } }],
      '/api/auth/2fa/passkey/finish': [{ ok: true }],
    }, true);
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    m.els.tfPasskeyBtn.fire('click');
    await flush();
    await flush();
    assert.deepEqual(m.asked, ['get:6'], 'the challenge did not reach the browser as bytes');
    const fin = m.calls.find((c) => c.url === '/api/auth/2fa/passkey/finish');
    assert.ok(fin, 'finish was never called');
    const cred = (fin.body as any).credential;
    assert.equal(cred.rawId, 'AQID');
    assert.equal(cred.response.signature, 'Bg');
    assert.equal(m.store.justLoggedIn, '1', 'a passkey did not enter the app');
  });


  await check('a required set-up: the QR, a right code, the codes held until saved, then the app', async () => {
    const qr = 'data:image/png;base64,iVBORw0KGgo=';
    const m = await mountLogin({
      '/api/auth/login': [{ ok: false, second: true, setup: true, methods: [] }],
      '/api/auth/2fa/setup/begin': [{ ok: true, enrolId: 'e1', qr, key: 'ABCD EFGH' }],
      '/api/auth/2fa/setup/confirm': [{ ok: false, error: 'That code is not right.' },
        { ok: true, recoveryCodes: ['abcde-fghjk', 'kmnpq-rstvw'] }],
    });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    assert.equal(m.els.setupTfView.style.display, '', 'the set-up view is not shown');
    assert.equal(m.els.secondView.style.display, 'none', 'the code panel was shown instead');
    assert.equal(m.els.stfQr.src, qr);
    assert.equal(m.els.stfKey.textContent, 'ABCD EFGH');
    m.els.stfCode.value = '000000';
    m.els.stfBtn.fire('click');
    await flush();
    assert.equal(m.els.stfError.textContent, 'That code is not right.');
    assert.notEqual(m.els.stfForm.style.display, 'none', 'the form went away after a wrong code');
    assert.equal(m.els.stfCodeList.textContent, '', 'codes shown after a wrong code');
    m.els.stfCode.value = '123456';
    m.els.stfBtn.fire('click');
    await flush();
    const sent = m.calls.filter((c) => c.url === '/api/auth/2fa/setup/confirm').pop();
    assert.deepEqual(sent && sent.body, { enrolId: 'e1', code: '123456' });
    assert.equal(m.els.stfCodeList.textContent, 'abcde-fghjk\nkmnpq-rstvw');
    assert.equal(m.els.stfContinue.disabled, true, 'Continue before the codes were saved');
    assert.equal(m.store.justLoggedIn, undefined, 'entered the app before the codes were seen');
    m.els.stfSaved.checked = true;
    m.els.stfSaved.fire('change');
    m.els.stfContinue.fire('click');
    assert.equal(m.store.justLoggedIn, '1', 'Continue did not enter the app');
    assert.equal(m.els.stfCodeList.textContent, '', 'the codes stayed on the page');
  });

  await check('back from a provider with a second step: the page asks the server what it needs', async () => {
    const a = await mountLogin({ '/api/auth/2fa/state': [{ ok: true, pending: true, methods: ['totp', 'recovery'] }] },
      false, '?second=1&next=%2Fhome');
    assert.equal(a.els.secondView.style.display, '', 'the code panel is not shown');
    const b = await mountLogin({ '/api/auth/2fa/state': [{ ok: true, pending: true, setup: true, methods: [] }],
      '/api/auth/2fa/setup/begin': [{ ok: true, enrolId: 'e', qr: '', key: 'K' }] }, false, '?second=1');
    assert.equal(b.els.setupTfView.style.display, '', 'the set-up view is not shown');
    const c = await mountLogin({ '/api/auth/2fa/state': [{ ok: true, pending: false }] }, false, '?second=1');
    assert.equal(c.els.loginError.textContent, 'Your sign-in expired. Please sign in again.');
  });


  await check('Sign In with a Passkey: shown only where passkeys work, and signs in with no password', async () => {
    const off = await mountLogin({}, false);
    // The markup ships it hidden; only the script may reveal it.
    assert.notEqual(off.els.pkLoginBtn.style.display, '', 'shown in a browser that cannot use passkeys');
    const m = await mountLogin({
      '/api/auth/passkey/begin': [{ ok: true, ceremony: 'c9', publicKey: { challenge: 'AAECAw' } }],
      '/api/auth/passkey/finish': [{ ok: true }],
    }, true);
    assert.equal(m.els.pkLoginBtn.style.display, '', 'not shown where passkeys work');
    m.els.pkLoginBtn.fire('click');
    await flush();
    await flush();
    assert.deepEqual(m.asked, ['get:4']);
    const fin = m.calls.find((c) => c.url === '/api/auth/passkey/finish');
    assert.ok(fin, 'finish was never called');
    assert.equal((fin.body as any).ceremony, 'c9');
    assert.equal(m.calls.some((c) => c.url === '/api/auth/login'), false, 'a password was sent');
    assert.equal(m.store.justLoggedIn, '1', 'a passkey alone did not enter the app');
  });


  await check('trust this device: offered when the install allows it, and sent with the code', async () => {
    const off = await mountLogin({ '/api/auth/login': [{ ok: false, second: true, methods: ['totp'], trustDays: 0 }] });
    off.els.loginUser.value = 'ops';
    off.els.loginPass.value = 'pw';
    off.els.loginBtn.fire('click');
    await flush();
    assert.equal(off.els.tfTrustRow.style.display, 'none', 'offered with trusted devices off');
    const m = await mountLogin({
      '/api/auth/login': [{ ok: false, second: true, methods: ['totp'], trustDays: 30 }],
      '/api/auth/2fa/verify': [{ ok: true }],
    });
    m.els.loginUser.value = 'ops';
    m.els.loginPass.value = 'pw';
    m.els.loginBtn.fire('click');
    await flush();
    assert.equal(m.els.tfTrustRow.style.display, 'flex', 'not offered');
    assert.equal(m.els.tfTrustText.textContent, 'Trust this device for 30 days');
    m.els.tfTrust.checked = true;
    m.els.tfCode.value = '123456';
    m.els.tfBtn.fire('click');
    await flush();
    const sent = m.calls.find((c) => c.url === '/api/auth/2fa/verify');
    assert.deepEqual(sent && sent.body, { code: '123456', trust: true });
  });

  say('two-factor sign-in: the account card');

  const ACCT_IDS = ['acct_tfStatus', 'acct_tfSetupBtn', 'acct_tfRecoveryBtn', 'acct_tfRemoveBtn',
    'acct_tfPwRow', 'acct_tfPassword', 'acct_tfPwGo', 'acct_tfPwCancel', 'acct_tfSetup', 'acct_tfQr',
    'acct_tfKey', 'acct_tfCode', 'acct_tfConfirmBtn', 'acct_tfSetupCancel', 'acct_tfCodes',
    'acct_tfCodeList', 'acct_tfCopyBtn', 'acct_tfDownloadBtn', 'acct_tfSaved', 'acct_tfCodesDone',
    'acct_tfResult', 'acct_tfPkList', 'acct_tfPkWhy', 'acct_tfPkAddBtn', 'acct_tfPkNameRow', 'acct_tfPkName',
    'acct_tfPwField', 'acct_tfTrustBlock', 'acct_tfTrustList', 'acct_tfTrustAllBtn'];

  function mountAccount(routes: Record<string, unknown[]>, passkeys = false) {
    const els = makeDoc(ACCT_IDS);
    const browser = passkeyBrowser(passkeys);
    // Kept with a location: a sign-in from the cases above may still have its
    // one-second fade pending, and it navigates when that ends.
    (global as any).window = browser.extend({ location: { search: '', origin: 'http://x', replace() {} } });
    const calls = serve(routes);
    delete require.cache[require.resolve(ACCOUNT)];
    const mod = require(ACCOUNT);
    mod.wireTwoFactor();
    return { els, calls, mod, asked: browser.asked };
  }

  await check('set up: password first, then the QR and key, then the codes held until saved', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const m = mountAccount({
      '/api/account/2fa': [{ ok: true, totp: false, recoveryLeft: 0, hasPassword: true }],
      '/api/account/2fa/totp/begin': [{ ok: true, enrolId: 'e1', qr: png, key: 'ABCD EFGH' }],
      '/api/account/2fa/totp/confirm': [{ ok: true, recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] }],
    });
    m.mod.renderTwoFactor({ totp: false, recoveryLeft: 0, hasPassword: true });
    assert.equal(m.els.acct_tfRemoveBtn.hidden, true, 'Remove is offered with nothing set up');
    m.els.acct_tfSetupBtn.fire('click');
    assert.equal(m.els.acct_tfPwRow.style.display, '', 'no password prompt');
    m.els.acct_tfPassword.value = 'pw';
    m.els.acct_tfPwGo.fire('click');
    await flush();
    assert.equal(m.els.acct_tfQr.src, png);
    assert.equal(m.els.acct_tfKey.textContent, 'ABCD EFGH');
    assert.equal(m.els.acct_tfPassword.value, '', 'the password stayed in its field');
    m.els.acct_tfCode.value = '123456';
    m.els.acct_tfConfirmBtn.fire('click');
    await flush();
    const confirm = m.calls.find((c) => c.url === '/api/account/2fa/totp/confirm');
    assert.deepEqual(confirm && confirm.body, { enrolId: 'e1', code: '123456' });
    assert.equal(m.els.acct_tfCodeList.textContent, 'abcde-fghjk\nmnpqr-stuvw');
    assert.equal(m.els.acct_tfCodesDone.disabled, true, 'Done is pressable before the codes are saved');
    assert.equal(m.els.acct_tfQr.src, '', 'the QR code is still on the page');
    m.els.acct_tfSaved.checked = true;
    m.els.acct_tfSaved.fire('change');
    assert.equal(m.els.acct_tfCodesDone.disabled, false);
    m.els.acct_tfCodesDone.fire('click');
    assert.equal(m.els.acct_tfCodeList.textContent, '', 'the codes stayed in the page after Done');
  });

  await check('an image that is not a PNG data URI is never drawn', async () => {
    const m = mountAccount({
      '/api/account/2fa/totp/begin': [{ ok: true, enrolId: 'e1', qr: 'javascript:alert(1)', key: 'K' }],
    });
    m.mod.renderTwoFactor({ totp: false, recoveryLeft: 0, hasPassword: true });
    m.els.acct_tfSetupBtn.fire('click');
    m.els.acct_tfPwGo.fire('click');
    await flush();
    assert.equal(m.els.acct_tfKey.textContent, 'K', 'the response was not handled at all');
    assert.equal(m.els.acct_tfQr.src, '', 'a non-PNG source was drawn');
  });

  await check('an account with no password skips the prompt', async () => {
    const m = mountAccount({
      '/api/account/2fa/recovery': [{ ok: true, recoveryCodes: ['abcde-fghjk'] }],
    });
    m.mod.renderTwoFactor({ totp: true, recoveryLeft: 2, hasPassword: false });
    assert.equal(m.els.acct_tfRecoveryBtn.hidden, false);
    m.els.acct_tfRecoveryBtn.fire('click');
    await flush();
    assert.notEqual(m.els.acct_tfPwRow.style.display, '', 'a password was asked of an account with none');
    assert.equal(m.els.acct_tfCodeList.textContent, 'abcde-fghjk');
  });


  await check('passkeys: listed escaped, and Add only where the server and browser both allow it', async () => {
    const m = mountAccount({}, true);
    const keys = [{ id: 'k1', name: '<img src=x>', rpId: 'dash.example.com', createdAt: 1, lastUsedAt: null }];
    m.mod.renderTwoFactor({ totp: false, recoveryLeft: 10, hasPassword: true, passkeys: keys,
      passkeyHost: 'dash.example.com', passkeyWhyNot: '' });
    assert.ok(!m.els.acct_tfPkList.innerHTML.includes('<img'), 'a passkey name was drawn as markup');
    assert.ok(m.els.acct_tfPkList.innerHTML.includes('data-pk-remove="k1"'));
    assert.equal(m.els.acct_tfPkAddBtn.hidden, false);
    assert.equal(m.els.acct_tfRecoveryBtn.hidden, false, 'a passkey alone did not offer new recovery codes');
    assert.equal(m.els.acct_tfRemoveBtn.hidden, true, 'Remove Authenticator App shown with no app');
    m.mod.renderTwoFactor({ totp: false, recoveryLeft: 0, hasPassword: true, passkeys: [],
      passkeyHost: '', passkeyWhyNot: 'Passkeys need MikroDash on HTTPS.' });
    assert.equal(m.els.acct_tfPkAddBtn.hidden, true, 'Add offered on a plain-http address');
    assert.equal(m.els.acct_tfPkWhy.textContent, 'Passkeys need MikroDash on HTTPS.');
  });

  await check('adding a passkey: password and name, the browser, then finish with both', async () => {
    const m = mountAccount({
      '/api/account/2fa/passkey/begin': [{ ok: true, ceremony: 'c1', publicKey: { challenge: 'AAEC', user: { id: 'dS0x', name: 'ops' } } }],
      '/api/account/2fa/passkey/finish': [{ ok: true, recoveryCodes: ['abcde-fghjk'] }],
      '/api/account/2fa': [{ ok: true, totp: false, recoveryLeft: 10, hasPassword: true }],
    }, true);
    m.mod.renderTwoFactor({ totp: false, recoveryLeft: 0, hasPassword: true, passkeys: [], passkeyHost: 'localhost' });
    m.els.acct_tfPkAddBtn.fire('click');
    assert.equal(m.els.acct_tfPkNameRow.style.display, '', 'no name field for a passkey');
    m.els.acct_tfPkName.value = 'Laptop';
    m.els.acct_tfPassword.value = 'pw';
    m.els.acct_tfPwGo.fire('click');
    await flush();
    await flush();
    assert.deepEqual(m.asked, ['create:3']);
    const fin = m.calls.find((c) => c.url === '/api/account/2fa/passkey/finish');
    assert.ok(fin, 'finish was never called');
    assert.equal((fin.body as any).ceremony, 'c1');
    assert.equal((fin.body as any).name, 'Laptop');
    assert.equal((fin.body as any).credential.response.attestationObject, 'Bw');
    assert.equal(m.els.acct_tfCodeList.textContent, 'abcde-fghjk', 'the first set of recovery codes was not shown');
  });


  await check('trusted devices: listed escaped with this browser marked, and revoked without a password', async () => {
    const m = mountAccount({
      '/api/account/2fa/trusted/revoke': [{ ok: true, revoked: 1 }],
      '/api/account/2fa': [{ ok: true, totp: true, recoveryLeft: 10, hasPassword: true, trusted: [] }],
    });
    m.mod.renderTwoFactor({ totp: true, recoveryLeft: 10, hasPassword: true, trusted: [
      { id: 't1', label: '<b>x</b>', ip: '192.0.2.4', createdAt: 1, lastUsedAt: null, expiresAt: 2, current: true }] });
    assert.equal(m.els.acct_tfTrustBlock.style.display, '', 'the list is hidden with a device in it');
    assert.ok(!m.els.acct_tfTrustList.innerHTML.includes('<b>'), 'a label was drawn as markup');
    assert.ok(m.els.acct_tfTrustList.innerHTML.includes('This browser'), 'this browser is not marked');
    m.els.acct_tfTrustList.fire('click', { target: { getAttribute: (k: string) => (k === 'data-trust-revoke' ? 't1' : null) } });
    await flush();
    const sent = m.calls.find((c) => c.url === '/api/account/2fa/trusted/revoke');
    assert.deepEqual(sent && sent.body, { id: 't1' });
    m.mod.renderTwoFactor({ totp: true, recoveryLeft: 10, hasPassword: true, trusted: [] });
    assert.equal(m.els.acct_tfTrustBlock.style.display, 'none', 'an empty list is shown');
  });

  if (failed) {
    say(failed + ' failed');
    process.exit(1);
  }
}

void main();
