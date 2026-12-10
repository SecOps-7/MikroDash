/**
 * THE SIGN-IN AND SHARE PAGES SPEAK THE STORED LANGUAGE.
 *
 * Both are served to somebody with no session, so they read the public catalog
 * only (/locales/public/<lng>.json). The sign-in page is bundled against the
 * real login.html here: its markup's data-i18n nodes are found the way the
 * browser would find them, and the page is revealed only after the language is
 * applied (html.i18n-ready), so English is never shown and then swapped.
 */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const WEB = path.join(ROOT, 'web');
const ESBUILD = path.join(WEB, 'node_modules', '.bin', 'esbuild');
const OUTDIR = path.join(WEB, 'dist', '_compare');
fs.mkdirSync(OUTDIR, { recursive: true });

function bundle(entry: string, name: string): string {
  const out = path.join(OUTDIR, name);
  execFileSync(ESBUILD, [entry, '--bundle', '--format=cjs', '--platform=node',
    '--outfile=' + out, '--log-level=warning'], { stdio: 'inherit' });
  return out;
}

const LOGIN = bundle(path.join(WEB, 'src', 'entry', 'login.ts'), 'i18n-public-login.cjs');
const SHARE_ENTRY = path.join(OUTDIR, 'i18n-public-share-entry.ts');
fs.writeFileSync(SHARE_ENTRY,
  `export { expiryNote } from '${path.join(WEB, 'src', 'share-logic.ts')}';\n` +
  `export { shareFetch } from '${path.join(WEB, 'src', 'share-fetch.ts')}';\n` +
  `export { initI18n, t } from '${path.join(WEB, 'src', 'i18n.ts')}';\n` +
  `export { shareCatalogs } from '${path.join(WEB, 'src', 'share-i18n.ts')}';\n`);
const SHARE = bundle(SHARE_ENTRY, 'i18n-public-share.cjs');
fs.rmSync(SHARE_ENTRY, { force: true });

const HTML = fs.readFileSync(path.join(WEB, 'src', 'ui', 'login.html'), 'utf8');

interface FakeNode {
  id: string; value: string; textContent: string; innerHTML: string; style: Record<string, string>;
  attrs: Record<string, string>; checked: boolean; disabled: boolean; src: string; hidden: boolean;
  listeners: Record<string, Array<(e: unknown) => void>>;
  focus(): void; setAttribute(k: string, v: string): void; getAttribute(k: string): string | null;
  addEventListener(ev: string, fn: (e: unknown) => void): void; fire(ev: string): void;
  classList: { add(): void; remove(): void; contains(): boolean }; appendChild(): void;
}

/** Every element of login.html that has an id or a data-i18n, as a fake node. */
function loginNodes(): FakeNode[] {
  const out: FakeNode[] = [];
  for (const m of HTML.matchAll(/<([a-z0-9]+)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of m[2].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    if (!attrs['id'] && !('data-i18n' in attrs) && !('data-i18n-attr' in attrs)) continue;
    out.push({
      id: attrs['id'] ?? '', value: '', textContent: '', innerHTML: '', style: {}, attrs, checked: false,
      disabled: false, src: '', hidden: false, listeners: {},
      focus() {},
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return k in this.attrs ? this.attrs[k]! : null; },
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      fire(ev) { (this.listeners[ev] || []).forEach((f) => f({ preventDefault() {} })); },
      classList: { add() {}, remove() {}, contains: () => false }, appendChild() {},
    });
  }
  return out;
}

const g = globalThis as Record<string, any>;
const flush = () => new Promise((r) => setTimeout(r, 20));

async function mountLogin(opts: { lang?: string; de?: Record<string, unknown> | null; applyThrows?: boolean }) {
  const nodes = loginNodes();
  const byId = (id: string) => nodes.find((n) => n.id === id) ?? null;
  const root = { classes: new Set<string>(), lang: '', classList: { add: (c: string) => root.classes.add(c) } };
  const fetched: string[] = [];
  g.document = {
    getElementById: byId,
    createElement: () => ({ style: {}, appendChild() {}, addEventListener() {}, classList: { add() {} } }),
    body: { style: {} }, title: '', documentElement: root, head: { appendChild() {} },
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (opts.applyThrows) throw new Error('boom');
      const attr = sel.slice(1, -1);
      return nodes.filter((n) => attr in n.attrs);
    },
  };
  g.localStorage = { getItem: (k: string) => (k === 'mikrodash_lang' ? opts.lang ?? null : null), setItem() {} };
  g.sessionStorage = { setItem() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['en'] } });
  g.window = { location: { search: '', origin: 'http://x', replace() {} }, isSecureContext: false };
  g.fetch = (url: string) => {
    fetched.push(url);
    if (url === '/locales/public/de.json') {
      return opts.de ? Promise.resolve({ ok: true, status: 200, json: async () => opts.de })
        : Promise.reject(new Error('offline'));
    }
    const body = url === '/api/auth/status' ? { firstRun: false, session: null }
      : url === '/api/auth/sso/providers' ? { providers: [] } : {};
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
  };
  console.warn = () => {};
  console.error = () => {};
  delete require.cache[require.resolve(LOGIN)];
  require(LOGIN);
  const early = root.classes.has('i18n-ready');
  await flush();
  return { byId, root, fetched, early };
}

const DE = {
  login: {
    signIn: 'Anmelden', username: 'Benutzername', password: 'Passwort',
    enterBoth: 'Bitte Benutzername und Passwort eingeben.',
  },
};

test('the sign-in page opens in the stored language', async () => {
  const m = await mountLogin({ lang: 'de', de: DE });
  assert.strictEqual(m.byId('loginBtn')!.textContent, 'Anmelden');
  assert.strictEqual(m.byId('loginUser')!.attrs['placeholder'], 'Benutzername');
  // Not in this catalog: English shows for the missing key.
  assert.strictEqual(m.byId('tfBtn')!.textContent, 'Verify');
  assert.ok(m.fetched.includes('/locales/public/de.json'));
  assert.ok(!m.fetched.some((u) => u === '/locales/de.json' || u === '/locales/en.json'), 'the app catalog was requested');
});

test('the page is revealed only after the language is applied', async () => {
  const m = await mountLogin({ lang: 'de', de: DE });
  assert.strictEqual(m.early, false, 'revealed before the language was loaded');
  assert.ok(m.root.classes.has('i18n-ready'), 'never revealed');
  assert.ok(/html:not\(\.i18n-ready\) body \{ visibility: hidden; animation:/.test(HTML), 'the markup does not hide the page');
});

test('a failed language fetch reads English and still reveals the page', async () => {
  const m = await mountLogin({ lang: 'de', de: null });
  assert.strictEqual(m.byId('loginBtn')!.textContent, 'Sign In');
  assert.ok(m.root.classes.has('i18n-ready'));
});

test('an applyI18n that throws does not stop the page: it is revealed and main runs', async () => {
  const m = await mountLogin({ lang: 'de', de: DE, applyThrows: true });
  assert.ok(m.root.classes.has('i18n-ready'), 'never revealed');
  assert.ok(m.fetched.includes('/api/auth/status'), 'main() never ran');
  assert.strictEqual(m.byId('loadingView')!.style['display'], 'none', 'still on Loading');
});

test('no translation reaches the sign-in page as markup', () => {
  const src = fs.readFileSync(path.join(WEB, 'src', 'entry', 'login.ts'), 'utf8');
  assert.ok(!/innerHTML[^;]*\bt\(/.test(src), 'a t() result is assigned to innerHTML');
});

test('the messages the page writes are in the stored language', async () => {
  const m = await mountLogin({ lang: 'de', de: DE });
  m.byId('loginBtn')!.fire('click');
  await flush();
  assert.strictEqual(m.byId('loginError')!.textContent, 'Bitte Benutzername und Passwort eingeben.');
  const en = await mountLogin({});
  en.byId('loginBtn')!.fire('click');
  await flush();
  assert.strictEqual(en.byId('loginError')!.textContent, 'Please enter username and password.');
});

test("the share page's own sentences follow the language", async () => {
  const s = require(SHARE);
  g.localStorage = { getItem: () => 'de', setItem() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['en'] } });
  g.document = { documentElement: { lang: '' }, querySelectorAll: () => [] };
  g.window = { location: { origin: 'http://x' } };
  console.warn = () => {};
  g.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ share: { until: ', bis {{date}}', notAvailable: 'in der geteilten Ansicht nicht verfügbar' } }),
  });
  await s.initI18n({}, '/locales/public/', ['{lng}']);
  assert.ok(s.expiryNote(1_800_000_000_000).startsWith(', bis '), 'the expiry note is still English');
  assert.strictEqual(s.expiryNote(null), '');
  const f = s.shareFetch(async () => new Response('x'), ['/api/a'], () => 't', 'http://x');
  const r = await f('/api/other');
  assert.strictEqual((await r.json()).error, 'in der geteilten Ansicht nicht verfügbar');
});

test('a shared page loads its translations with the share token', async () => {
  const s = require(SHARE);
  g.localStorage = { getItem: () => 'de', setItem() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['en'] } });
  g.document = { documentElement: { lang: '' }, querySelectorAll: () => [] };
  g.window = { location: { origin: 'http://x' } };
  console.warn = () => {};
  const calls: Array<{ url: string; init: any }> = [];
  const respond = (ok: boolean) => async (url: string, init: any) => {
    calls.push({ url, init });
    const body = url.startsWith('/locales/public/')
      ? { share: { notAvailable: 'in der geteilten Ansicht nicht verfügbar' } }
      : { common: { save: 'Speichern' } };
    return { ok: ok || url.startsWith('/locales/public/'), status: ok ? 200 : 401, json: async () => body };
  };
  const EN = { share: { notAvailable: 'not available' }, common: { save: 'Save' } };
  const init = () => s.initI18n(EN, '/locales/public/', ['{lng}'], 5000, [s.shareCatalogs(() => 'TICKET')]);

  g.fetch = respond(true);
  await init();
  const pub = calls.find((c) => c.url === '/locales/public/de.json')!;
  assert.ok(pub, 'the public catalog was not fetched');
  assert.ok(!(pub.init?.headers && 'Authorization' in pub.init.headers), 'the public fetch carried the ticket');
  const app = calls.find((c) => c.url === '/share/api/locales/de.json')!;
  assert.ok(app, 'the app catalog was not fetched from the share route');
  assert.deepStrictEqual(app.init.headers, { Authorization: 'Share TICKET' });
  assert.strictEqual(app.init.credentials, 'omit');
  assert.ok(!calls.some((c) => c.url === '/locales/de.json'), 'the session-gated catalog was asked for');
  assert.strictEqual(s.t('common.save'), 'Speichern');
  assert.strictEqual(s.t('share.notAvailable'), 'in der geteilten Ansicht nicht verfügbar');

  // The token fetch fails: all or nothing, the page is English and not raw keys.
  calls.length = 0;
  g.fetch = respond(false);
  await init();
  assert.strictEqual(s.t('common.save'), 'Save');
  assert.strictEqual(s.t('share.notAvailable'), 'not available');
});

test('the sign-in bundle never contains the app catalog; the share bundle does', () => {
  for (const entry of ['login.ts', 'share.ts']) {
    const meta = path.join(OUTDIR, 'i18n-public-meta.json');
    const js = path.join(OUTDIR, 'i18n-public-meta.js');
    execFileSync(ESBUILD, [path.join(WEB, 'src', 'entry', entry), '--bundle', '--format=iife', '--platform=browser',
      '--outfile=' + js, '--metafile=' + meta, '--log-level=error'], { stdio: 'inherit' });
    const inputs = Object.keys(JSON.parse(fs.readFileSync(meta, 'utf8')).inputs);
    assert.ok(inputs.some((i) => i.endsWith('locales/public/en.json')), entry + ' lacks the public catalog');
    const hasApp = inputs.some((i) => /locales\/(en|en-go)\.json$/.test(i));
    // The shared page mounts the app's page modules, so it carries their English.
    assert.strictEqual(hasApp, entry === 'share.ts', entry + (hasApp ? ' bundles the app catalog' : ' lacks the app catalog'));
    fs.rmSync(meta, { force: true });
    fs.rmSync(js, { force: true });
  }
});
