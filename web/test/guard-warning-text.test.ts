/**
 * WHAT A GUARD WARNING SAYS, BY CODE (#97).
 *
 * The resource modal's acknowledgement prompt opened only for `self-cutoff`, so a
 * firewall `self-lockout`, a Wi-Fi `wifi-inherit` or a CAPsMAN `capsman-push`
 * warning showed as a plain refusal nobody could acknowledge. It now opens for
 * any guard warning, and `warningText` is what it says. The route guard added two
 * codes of its own.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.gw-entry.ts');
fs.writeFileSync(ENTRY, "export { warningText, guardRefusedText, showIfValue } from '../web/src/resource.js';\n");
const OUT = path.join(ROOT, 'web', 'dist', '_compare', 'guard-warning-text.cjs');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

global.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, addEventListener: () => {} };
global.window = { addEventListener: () => {} };
const { warningText, guardRefusedText, showIfValue } = require(OUT);
const say = console.log.bind(console);

const route = warningText('route-cutoff', { address: '203.0.113.50', destination: '0.0.0.0/0', action: 'delete' });
assert.ok(route.headline.includes('cut MikroDash off'), 'route-cutoff headline: ' + route.headline);
assert.ok(route.why.includes('203.0.113.50') && route.why.includes('0.0.0.0/0') && route.why.includes('removes'),
  'route-cutoff names the address, the route and the action: ' + route.why);
say('ok  route-cutoff names the address and the route it would cut');

const unknown = warningText('route-cutoff-unknown', { destination: '0.0.0.0/0', action: 'update' });
assert.ok(unknown.why.includes('could not read') && unknown.why.includes('0.0.0.0/0'),
  'route-cutoff-unknown says it cannot tell: ' + unknown.why);
say('ok  route-cutoff-unknown says the guard cannot tell');

const address = warningText('address-cutoff', { address: '10.0.0.5', prefix: '10.0.0.1/24', interface: 'bridge', action: 'delete' });
assert.ok(address.headline.includes('cut MikroDash off'), 'address-cutoff headline: ' + address.headline);
assert.ok(address.why.includes('10.0.0.5') && address.why.includes('10.0.0.1/24') && address.why.includes('bridge') &&
  address.why.includes('removes'), 'address-cutoff names where MikroDash is, the address and the action: ' + address.why);
say('ok  address-cutoff names where MikroDash is and the address it would cut');

const addressUnknown = warningText('address-cutoff-unknown', { prefix: '10.0.0.1/24', action: 'update' });
assert.ok(addressUnknown.why.includes('could not read') && addressUnknown.why.includes('10.0.0.1/24'),
  'address-cutoff-unknown says it cannot tell: ' + addressUnknown.why);
say('ok  address-cutoff-unknown says the guard cannot tell');

// list-cutoff: the default config's `!LAN drop`, reached by taking the port out
// of LAN, and a blocklist drop reached by putting our address into it. The two
// directions and the two effects are independent, so each sentence is checked.
const ifOut = warningText('list-cutoff', { kind: 'interface', value: 'ether2', list: 'LAN', move: 'leaves', effect: 'starts-drop', ruleMatch: '!LAN' });
assert.ok(ifOut.headline.includes('cut MikroDash off') && ifOut.why.includes('takes the interface MikroDash arrives on, <code>ether2</code>') &&
  ifOut.why.includes('out of the list <code>LAN</code>') && ifOut.why.includes('<code>!LAN</code>') && ifOut.why.includes('would then drop'),
  'list-cutoff, interface leaving LAN: ' + ifOut.why);
const addrIn = warningText('list-cutoff', { kind: 'address', value: '198.51.100.5', list: 'blocklist', move: 'joins', effect: 'starts-drop', ruleMatch: 'blocklist' });
// An address-list entry COVERS MikroDash's address; it is not the address itself.
assert.ok(addrIn.why.includes('puts <code>198.51.100.5</code>, which covers the address the router sees MikroDash at,') && addrIn.why.includes('into the list'),
  'list-cutoff, address joining a blocklist: ' + addrIn.why);
const addrOut = warningText('list-cutoff', { kind: 'address', value: '198.51.100.0/24', list: 'mgmt', move: 'leaves', effect: 'loses-accept', ruleMatch: 'mgmt' });
assert.ok(addrOut.why.includes('out of the list') && addrOut.why.includes('stop accepting'),
  'list-cutoff, address leaving an accept list: ' + addrOut.why);
say('ok  list-cutoff says which way MikroDash moved, which list, which rule, and what the rule then does');

const redefine = warningText('list-redefine', { list: 'LAN', change: 'delete', ruleMatch: '!LAN' });
assert.ok(redefine.headline.includes('cut MikroDash off') && redefine.why.includes('deletes the list <code>LAN</code>') &&
  redefine.why.includes('<code>!LAN</code>'), 'list-redefine: ' + redefine.why);
const renamed = warningText('list-redefine', { list: 'LAN', change: 'rename', ruleMatch: '!LAN' });
assert.ok(renamed.why.includes('renames the list'), 'list-redefine, rename: ' + renamed.why);
say('ok  list-redefine names the list, what the change does to it, and the rule that matches it');

for (const [code, words] of [['self-lockout', 'firewall rule'], ['wifi-inherit', 'inherits'], ['capsman-push', 'pushed']]) {
  const t = warningText(code, {});
  assert.ok(t.why.includes(words), code + ' has its own sentence, not the fallback: ' + t.why);
}
say('ok  the formerly unacknowledgeable warnings each explain themselves');

const other = warningText('<b>odd</b>', {});
assert.ok(other.why.includes('&lt;b&gt;') && !other.why.includes('<b>'), 'an unknown code is escaped: ' + other.why);
say('ok  an unknown code falls back, escaped');

// THE IP-SERVICE REFUSALS each say what the change would do, not the fallback.
for (const [code, words] of [['service-disable', 'Disabling it'], ['service-port', 'port'], ['service-vrf', 'VRF'],
  ['service-address', 'would not admit'], ['service-address-unknown', 'cannot read'],
  ['certificate-in-use', 'Removing it'], ['code-requires-admin', 'global administrators'], ['certificate-unknown', 'cannot read which certificate']]) {
  const t = guardRefusedText(code);
  assert.ok(t.includes(words) && !t.includes('A safety rule refused'), code + ': ' + t);
}
say('ok  each IP-service refusal explains itself');

// THE ROUTING-RULE GUARD names where MikroDash is, the rule's destination and
// what it does with the reply: a table lookup and a drop read differently.
const lookupRule = warningText('rule-cutoff', { address: '10.0.0.5', destination: 'any destination',
  ruleAction: 'lookup-only-in-table', table: 'isp2', action: 'create' });
assert.ok(lookupRule.headline.includes('cut MikroDash off') && lookupRule.why.includes('10.0.0.5') &&
  lookupRule.why.includes('isp2') && lookupRule.why.includes('adds'), 'rule-cutoff (lookup): ' + lookupRule.why);
const dropRule = warningText('rule-cutoff', { address: '10.0.0.5', destination: '10.0.0.0/24',
  ruleAction: 'unreachable', table: '', action: 'update' });
assert.ok(dropRule.why.includes('unreachable') && !dropRule.why.includes('table <code>'),
  'rule-cutoff (unreachable) reads as a table lookup: ' + dropRule.why);
const unknownRule = warningText('rule-cutoff-unknown', { destination: '198.51.100.0/24', action: 'create' });
assert.ok(unknownRule.why.includes('could not read') && unknownRule.why.includes('198.51.100.0/24'),
  'rule-cutoff-unknown says it cannot tell: ' + unknownRule.why);
say('ok  rule-cutoff names the address, the rule and what it does with the reply');

// THE IPSEC GUARD names where MikroDash is and what would carry or drop it.
for (const [code, w, words] of [
  ['ipsec-cutoff', { address: '10.0.0.5', destination: '0.0.0.0/0', ipsecAction: 'encrypt', action: 'create' }, ['10.0.0.5', '0.0.0.0/0', 'encrypt', 'adds']],
  ['ipsec-cutoff-unknown', { destination: '0.0.0.0/0', action: 'create' }, ['could not read', '0.0.0.0/0']],
  ['ipsec-peer-cutoff', { address: '10.0.0.5', peer: 'hq', action: 'delete' }, ['10.0.0.5', 'hq', 'removes']],
  ['ipsec-peer-cutoff-unknown', { peer: 'hq', action: 'update' }, ['could not read', 'hq']],
]) {
  const t = warningText(code, w);
  assert.ok(t.headline.includes('cut MikroDash off') && words.every((x) => t.why.includes(x)), code + ': ' + t.why);
}
say('ok  the IPsec warnings name the address, the policy or peer, and what it does');

// A FIELD SHOWN WHILE A CHECKBOX IS ON (PPPoE's default-route distance) compares
// the checkbox's STATE, not its `.value`, which is "on" either way. The select is
// the control: its value is what it compares.
assert.strictEqual(showIfValue({ type: 'checkbox', value: 'on', checked: true }), 'true');
assert.strictEqual(showIfValue({ type: 'checkbox', value: 'on', checked: false }), 'false');
assert.strictEqual(showIfValue({ type: 'select-one', value: 'nssa' }), 'nssa');
say('ok  showIf reads a checkbox by its state and a select by its value');

// THE DHCP CLIENT GUARD names the dialled address and the client's interface.
const dhcpc = warningText('dhcp-client-cutoff', { address: '10.0.0.53', interface: 'ether1', action: 'delete' });
assert.ok(dhcpc.headline.includes('cut MikroDash off') && dhcpc.why.includes('10.0.0.53') && dhcpc.why.includes('ether1') &&
  dhcpc.why.includes('removes'), 'dhcp-client-cutoff: ' + dhcpc.why);
say('ok  dhcp-client-cutoff names the address MikroDash dials and the client that holds it');

// THE SLAAC GUARD (#172) says the cut is DELAYED, names the address, the
// interface and what it came from, and gives the lifetime when it is known.
{
  const ra = warningText('slaac-cutoff', { what: 'advertisement', action: 'disable', interface: 'bridge',
    address: '2001:db8:1::5', target: 'all' });
  assert.ok(/later, not now/.test(ra.headline), 'slaac-cutoff headline: ' + ra.headline);
  assert.ok(ra.why.includes('2001:db8:1::5') && ra.why.includes('<code>bridge</code>') &&
    ra.why.includes('Router Advertisement on <code>all</code>') && ra.why.includes('disables') &&
    /cut when its valid lifetime runs out/.test(ra.why), 'slaac-cutoff, advertisement: ' + ra.why);
  const pfx = warningText('slaac-cutoff', { what: 'prefix', action: 'delete', interface: 'bridge',
    address: '2001:db8:1::5', target: '2001:db8:1::/64', validLifetime: '4w2d' });
  assert.ok(pfx.why.includes('advertised prefix <code>2001:db8:1::/64</code>') && pfx.why.includes('removes') &&
    pfx.why.includes('<code>4w2d</code>'), 'slaac-cutoff, prefix: ' + pfx.why);
  // The control: the immediate cut-off codes keep the immediate headline.
  assert.ok(!/later/.test(warningText('self-cutoff', {}).headline));
  say('ok  slaac-cutoff says the cut comes later, and from which advertisement');
}

// THE DHCPv6 CLIENT GUARD (#172) names our address, the delegated prefix or its
// pool, and the client; or, for the address the client holds, the dialled one.
{
  const p = warningText('dhcpv6-client-cutoff', { via: 'prefix', action: 'delete', interface: 'ether1',
    address: '2001:db8:100:1::5', prefix: '2001:db8:100::/62', pool: 'isp6' });
  assert.ok(p.headline.includes('cut MikroDash off') && p.why.includes('2001:db8:100:1::5') &&
    p.why.includes('prefix <code>2001:db8:100::/62</code>') && p.why.includes('<code>ether1</code>') &&
    p.why.includes('removes'), 'dhcpv6-client-cutoff, prefix: ' + p.why);
  const pool = warningText('dhcpv6-client-cutoff', { via: 'pool', action: 'disable', interface: 'ether1',
    address: '2001:db8:100:1::5', prefix: '2001:db8:100::/62', pool: 'isp6' });
  assert.ok(pool.why.includes('pool <code>isp6</code>') && pool.why.includes('disables'), pool.why);
  const na = warningText('dhcpv6-client-cutoff', { via: 'address', action: 'update', interface: 'ether1',
    address: '2001:db8:ff::53' });
  assert.ok(na.why.includes('reaches this router at <code>2001:db8:ff::53</code>') && na.why.includes('changes'), na.why);
  say('ok  dhcpv6-client-cutoff names our address, the prefix or pool, and the client');
}

// ── table-in-use: the count, the change, and the name escaped ─────────────
{
  const rm = warningText('table-in-use', { table: '<b>isp2</b>', change: 'remove', rules: 2 });
  assert.ok(rm.headline.includes('Routing rules use this table'), rm.headline);
  assert.ok(rm.why.startsWith('2 routing rules look routes up in <code>&lt;b&gt;isp2&lt;/b&gt;</code>'),
    'the count or the escaped table name is missing: ' + rm.why);
  assert.ok(/Removing the table makes them inactive/.test(rm.why), rm.why);
  const one = warningText('table-in-use', { table: 'isp2', change: 'disable', rules: 1 });
  assert.ok(/^A routing rule looks/.test(one.why) && /makes it inactive, as if it were/.test(one.why), one.why);
  const fib = warningText('table-in-use', { table: 'isp2', change: 'fib', rules: 1 });
  assert.ok(/Without FIB/.test(fib.why) && /its lookups find nothing/.test(fib.why), fib.why);
  // The control: an unknown code still gets the generic text, not this one.
  assert.ok(!/Routing rules/.test(warningText('no-such-code', {}).headline));
  console.log('ok  table-in-use names the count, the change and the escaped table');
}

// ── EVERY VERB IS A WHOLE SENTENCE (task 16b) ───────────────────────────────
// A translated verb dropped into a fixed sentence could not agree with it in
// Polish, Russian, Italian and others, so each sentence now exists once per
// verb. For every code and every action or variant warningText handles, the
// English output is a finished sentence (no {{slot}} left) carrying the verb
// that action implies.
{
  const base = { address: '10.0.0.5', interface: 'ether1', destination: '0.0.0.0/0', peer: 'hq', prefix: '10.0.0.1/24',
    pool: 'isp6', target: 'all', ipsecAction: 'encrypt', ruleAction: 'lookup', table: 'isp2', list: 'LAN', ruleMatch: '!LAN', value: 'ether2' };
  const three = { delete: 'removes', create: 'adds', update: 'changes' };
  const two = { delete: 'removes', create: 'changes', update: 'changes' };
  const disables = { delete: 'removes', disable: 'disables', update: 'changes' };
  const cases: [string, Record<string, unknown>, Record<string, string>][] = [
    ['self-cutoff', {}, { delete: 'removes', update: 'alters', create: 'alters' }],
    ['route-cutoff', {}, three],
    ['rule-cutoff', {}, three],
    ['ipsec-cutoff', {}, three],
    ['ipsec-peer-cutoff', {}, two],
    ['dhcp-client-cutoff', {}, two],
    ['address-cutoff', {}, two],
    ['address-cutoff', { interface: '' }, two],
    ['dhcpv6-client-cutoff', { via: 'address' }, disables],
    ['dhcpv6-client-cutoff', { via: 'prefix' }, disables],
    ['dhcpv6-client-cutoff', { via: 'pool' }, disables],
    ['slaac-cutoff', { what: 'prefix' }, disables],
    ['slaac-cutoff', { what: 'advertisement', validLifetime: '1d' }, disables],
  ];
  const verbs = ['removes', 'adds', 'changes', 'alters', 'disables'];
  for (const [code, extra, byAction] of cases) {
    for (const [action, verb] of Object.entries(byAction)) {
      const why = warningText(code, { ...base, ...extra, action }).why;
      assert.ok(!why.includes('{{'), `${code} ${action} leaves a slot: ${why}`);
      const says = (word: string) => new RegExp('\\b' + word + '\\b').test(why);
      assert.ok(says(verb), `${code} ${action} should say "${verb}": ${why}`);
      for (const other of verbs) {
        if (other !== verb) assert.ok(!says(other), `${code} ${action} also says "${other}": ${why}`);
      }
    }
  }
  for (const move of ['joins', 'leaves']) {
    for (const [effect, says] of [['loses-accept', 'stop accepting its traffic'], ['starts-drop', 'drop its traffic']]) {
      for (const kind of ['interface', 'address']) {
        const why = warningText('list-cutoff', { ...base, kind, move, effect }).why;
        assert.ok(!why.includes('{{') && why.includes('would then ' + says) &&
          why.includes(move === 'joins' ? 'into the list' : 'out of the list'), `list-cutoff ${move} ${effect} ${kind}: ${why}`);
      }
    }
  }
  for (const [change, says] of [['delete', 'This deletes the list'], ['rename', 'This renames the list'], ['entries', 'This changes what is in the list']]) {
    const why = warningText('list-redefine', { ...base, change }).why;
    assert.ok(!why.includes('{{') && why.startsWith(says), `list-redefine ${change}: ${why}`);
  }
  say('ok  every guard warning is a whole sentence with the verb its action implies');
}
