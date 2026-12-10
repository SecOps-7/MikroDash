/**
 * TEXT THE GO SIDE DECLARES, IN THE LANGUAGE IN FORCE.
 *
 * The server sends English plus what identifies the item; the browser looks up
 * `res.<resource>.field.<name>.label` and the like in the Go catalog (en-go.json,
 * `<lng>-go.json`) and shows the English it was sent when a language has no
 * entry. A form's label also carries the RouterOS property on hover.
 */
import test from 'node:test';
import assert from 'node:assert';
import { initI18n, tGo } from '../src/i18n.ts';
import { fieldHtml } from '../src/resource.ts';
import { words } from '../src/pages/security-scan-cards.ts';
import { tplName, tplDescription, type LibTemplate } from '../src/pages/config-management-cards.ts';
import { cardLabel } from '../src/pages/dashboard-grid-store.ts';
import { alertName } from '../src/alert-names.ts';
import type { ResSchemaField } from '../src/events-hand.ts';
import type { Finding } from '../src/gen/payloads.ts';

const g = globalThis as Record<string, unknown>;
const served: Record<string, unknown> = {};

async function german(): Promise<void> {
  g.localStorage = { getItem: () => 'de', setItem: () => {} };
  g.window = new EventTarget();
  g.document = { documentElement: { lang: '' }, querySelectorAll: () => [] };
  Object.defineProperty(globalThis, 'navigator', { value: { languages: ['de'] }, configurable: true });
  g.fetch = async (url: string) => {
    const body = served[url];
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
  };
  await initI18n({}, '/locales/', ['{lng}', '{lng}-go']);
}

const field = (o: Partial<ResSchemaField>): ResSchemaField => ({
  name: 'prefixLength', ros: 'prefix-length', label: 'Prefix Length', type: 'int', input: 'number', required: false,
  requiredOnCreate: false, options: null, placeholder: '', help: '', showIf: null, min: null, max: null,
  display: false, createOnly: false, tab: '', negatable: false, suggest: false, suggestLabels: {}, default: '', ...o,
});

test('a form shows the translated label with the RouterOS name on hover', async () => {
  served['/locales/de.json'] = {};
  served['/locales/de-go.json'] = {
    res: { ipv6Pool: { field: { prefixLength: { label: 'Praefixlaenge', help: 'Hilfe' } } } },
  };
  await german();
  const html = fieldHtml('ipv6Pool', field({ help: 'Help' }), '');
  assert.match(html, /<label class="sform-label" for="resf_prefixLength" title="prefix-length">Praefixlaenge<\/label>/);
  assert.match(html, /<div class="ff-help">Hilfe<\/div>/);

  // A field the language has not translated keeps the English it was sent, and still names the property.
  const other = fieldHtml('ipv6Pool', field({ name: 'validLifetime', ros: 'valid-lifetime', label: 'Valid Lifetime' }), '');
  assert.match(other, /title="valid-lifetime">Valid Lifetime<\/label>/);
});

test('a field with no RouterOS name has no title', async () => {
  await german();
  assert.ok(!/title=/.test(fieldHtml('ipv6Pool', field({ ros: '' }), '')));
});

test('a translation is plain text: the markup escapes it, a placeholder is not an interpolation', async () => {
  served['/locales/de-go.json'] = { res: { ipv6Pool: { field: { prefixLength: { label: '<b>x</b>' } } } } };
  await german();
  const html = fieldHtml('ipv6Pool', field({}), '');
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;') && !html.includes('<b>x'));
});

test('findings, templates, cards and alert types follow the language, with English as the fallback', async () => {
  served['/locales/de-go.json'] = {
    scan: { 'mgmt.discovery': { title: 'Entdeckung', fix: 'Abschalten' } },
    tpl: { 'home-firewall': { name: 'Heim-Firewall' } },
    card: { 'card-traffic': { title: 'Verkehr' } },
    alert: { ping_loss: { name: 'Ping-Verlust' } },
  };
  await german();
  const f = { id: 'mgmt.discovery', title: 'T', why: 'Why', fix: 'Fix' } as Finding;
  assert.strictEqual(words(f, 'title'), 'Entdeckung');
  assert.strictEqual(words(f, 'fix'), 'Abschalten');
  assert.strictEqual(words(f, 'why'), 'Why', 'untranslated: the English sent');

  const tpl = { id: 'canned:home-firewall', name: 'Home firewall', description: 'D', canned: true } as LibTemplate;
  assert.strictEqual(tplName(tpl), 'Heim-Firewall');
  assert.strictEqual(tplDescription(tpl), 'D');
  const mine = { ...tpl, id: 'abc', canned: false };
  assert.strictEqual(tplName(mine), 'Home firewall', 'a template the operator wrote is shown as typed');

  assert.strictEqual(cardLabel('card-traffic'), 'Verkehr');
  assert.strictEqual(cardLabel('card-system'), 'System', 'untranslated: the English the grid declares');
  assert.strictEqual(cardLabel('no-such-card'), '');

  assert.strictEqual(alertName('ping_loss', 'Ping Loss'), 'Ping-Verlust');
  assert.strictEqual(alertName('high_cpu', 'High CPU'), 'High CPU');
  assert.strictEqual(alertName('', ''), '');
  assert.strictEqual(alertName('weird_type', ''), 'weird_type');
});

test('tGo keeps the English for an empty translation', async () => {
  served['/locales/de-go.json'] = { res: { x: { label: '' } } };
  await german();
  assert.strictEqual(tGo('res.x.label', 'Name'), 'Name');
});
