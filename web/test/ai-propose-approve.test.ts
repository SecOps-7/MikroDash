/**
 * THE ASSISTANT'S APPROVAL BOX: BUTTONS ONLY, AND THE COMMAND COLOURED.
 *
 * Re-aimed 2026-12-17 (was ai-propose-typed-name.test.ts). A reboot, a script
 * run, a raw command or a code change used to want the router's name typed
 * back before Approve went live. The operator chose buttons alone: a proposal
 * is bound to the router it was raised on, and the server refuses it on any
 * other (section 5 holds the page's half of that). What is pinned now:
 *
 * - no proposal asks for a typed name, and Approve is live at once;
 * - the approval frame carries no `confirm`;
 * - the button still says what it does (reboot, script, command);
 * - the command is coloured with the chat's own `md-ros` tokens.
 *
 * Driven through the real module against the DOM shim, because the thing being
 * checked is the wiring: the payload reaching the box, the box reaching the frame.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');

const ENTRY = path.join(ROOT, 'testdata', '.ai-propose-entry.ts');
fs.writeFileSync(ENTRY, "export { initAiAgentPage } from '../web/src/pages/ai-agent.js';\n");
const OUT = path.join(ROOT, 'testdata', '.ai-propose.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

let checks = 0;
function ok(cond: unknown, msg: string) { assert.ok(cond, msg); checks++; }

const doc = makeDoc([
  'aiAgentLog', 'aiAgentInput', 'aiAgentSend', 'aiAgentThinking', 'aiAgentThinkingLabel',
  'aiAgentClear', 'aiAgentEmpty', 'aiAgentModel',
  'aiProposeBox', 'aiProposeWhat', 'aiProposeCmd', 'aiProposeValues', 'aiProposeWarn',
  'aiProposeApprove', 'aiProposeReject', 'aiProposeCreds', 'aiProposeUser', 'aiProposePass',
]);
(global as never as { document: unknown }).document = doc;

const handlers: Record<string, (d: unknown) => void> = {};
const sent: { event: string; data: Record<string, unknown> }[] = [];
const socket = {
  on: (ev: string, fn: (d: unknown) => void) => { handlers[ev] = fn; },
  emit: (ev: string, data: Record<string, unknown>) => { sent.push({ event: ev, data }); },
};

const { initAiAgentPage } = require(OUT);
initAiAgentPage(socket, () => true);

const el = (id: string) => doc.getElementById(id);
const propose = (d: Record<string, unknown>) => handlers['ai:propose']!(d);

// ── 1. a reboot-class action is approved with one press ─────────────────────
propose({
  token: 't1', kind: 'action', action: 'packages_apply_and_reboot',
  label: 'Apply package changes and reboot', name: '', command: '/system/package/apply-changes',
  reason: 'reboot', warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeBox').hidden === false, 'the proposal panel stayed hidden');
ok(el('aiProposeApprove').disabled !== true, 'Approve was not live for a reboot');
ok(/reboot/i.test(el('aiProposeApprove').textContent),
  `the button undersells a reboot: ${JSON.stringify(el('aiProposeApprove').textContent)}`);
ok(el('aiProposeWhat').textContent.startsWith('Apply package changes and reboot'),
  `an action reads as a row change: ${JSON.stringify(el('aiProposeWhat').textContent)}`);
ok(el('aiProposeCmd').className === 'md-ros',
  `the command is not coloured as the chat colours one: ${JSON.stringify(el('aiProposeCmd').className)}`);

el('aiProposeApprove').fire('click');
const approve = sent.find((s) => s.event === 'ai:write:approve');
ok(approve && approve.data.token === 't1', 'the approval carried no token');
ok(approve && approve.data.confirm === undefined,
  `the approval still carries a confirm: ${JSON.stringify(approve?.data)}`);
ok(el('aiProposeBox').hidden === true, 'the panel stayed open after approving');

// ── 2. an ordinary row change: the same one press ───────────────────────────
sent.length = 0;
propose({
  token: 't2', kind: 'row', resource: 'dnsStatic', action: 'create', label: 'DNS Entry',
  name: 'db.example', command: '/ip/dns/static/add =name=db.example', warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeApprove').disabled !== true, 'a row change left Approve disabled');
ok(el('aiProposeCmd').className === 'md-ros', 'a row change\'s command is not coloured');
el('aiProposeApprove').fire('click');
const rowApprove = sent.find((s) => s.event === 'ai:write:approve');
ok(rowApprove && rowApprove.data.token === 't2', 'the row approval carried no token');
ok(rowApprove && rowApprove.data.confirm === undefined,
  `a row approval carried a confirm: ${JSON.stringify(rowApprove?.data)}`);

// ── 3. no command: the placeholder is plain text, not coloured ───────────────
//
// The control for the colour checks above: the class is set by having a
// command, not left on the box whatever arrives.
propose({
  token: 't3', kind: 'row', resource: 'dnsStatic', action: 'update', label: 'DNS Entry',
  name: 'db.example', command: '', warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeCmd').className === '', 'the no-command placeholder is coloured as a command');
ok(el('aiProposeCmd').textContent === '(no command could be built)',
  `the placeholder: ${JSON.stringify(el('aiProposeCmd').textContent)}`);
el('aiProposeReject').fire('click');

// ── 4. an action that logs in elsewhere asks the OPERATOR for the login ──────
//
// The bandwidth test: the model named only the server. The dialog shows a user
// and a password field, the approval frame carries what was typed, and closing
// the dialog empties both. The control is proposal 2, a row change, whose frame
// carried neither.
ok(rowApprove && rowApprove.data.password === undefined && rowApprove.data.user === undefined,
  `a row approval carried a login: ${JSON.stringify(rowApprove?.data)}`);
el('aiProposeReject').fire('click');
sent.length = 0;
propose({
  token: 't4', kind: 'action', action: 'bandwidth_test', label: 'Bandwidth test', name: '198.51.100.53',
  command: '/tool/bandwidth-test address=198.51.100.53 duration=5s protocol=tcp direction=both',
  credentials: true, warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeCreds').hidden === false, 'a bandwidth test did not ask for the far login');
ok(el('aiProposeCmd').textContent.startsWith('/tool/bandwidth-test'), 'the command is not shown');
ok(!/password|hunter/i.test(el('aiProposeCmd').textContent || ''), 'the command shown carries a password');
el('aiProposeUser').value = ' md-btest ';
el('aiProposePass').value = 'hunter2';
el('aiProposeApprove').fire('click');
const credApprove = sent.find((s) => s.event === 'ai:write:approve');
ok(credApprove && credApprove.data.user === 'md-btest' && credApprove.data.password === 'hunter2',
  `the typed login did not reach the frame: ${JSON.stringify(credApprove?.data)}`);
ok(el('aiProposePass').value === '' && el('aiProposeUser').value === '' && el('aiProposeCreds').hidden === true,
  'the login was left in the dialog after approving');

// ── 5. a router change closes the proposal (review 2026-09-19) ───────────────
//
// A proposal is about the router it was raised on; the server refuses it on any
// other, and the page must not offer Approve against the next router either.
// The control is section 2: the same row proposal, approved while no router
// change came between, did send its frame.
el('aiProposeReject').fire('click');
sent.length = 0;
propose({
  token: 't5', kind: 'row', resource: 'fwFilter', action: 'create', label: 'Firewall Rule',
  name: 'accept ssh', command: '/ip/firewall/filter/add', warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeBox').hidden === false, 'the proposal did not open');
handlers['router:active']!({ activeId: 'r-B' });
ok(el('aiProposeBox').hidden === true, 'the proposal stayed open after the router changed');
el('aiProposeApprove').fire('click');
ok(!sent.some((s) => s.event === 'ai:write:approve'),
  'Approve still sent a proposal raised on the previous router');

// ── 6. running a script says it runs code, not that it reboots ─────────────
//
// It reboots nothing: saying it did would train people to skim the ones that
// do. The control is section 1, whose button did say reboot.
propose({
  token: 't6', kind: 'action', action: 'script_run', label: 'Run a script', name: 'md-noop',
  command: '/system/script/run (md-noop)', reason: 'run', warnCode: '', warning: {}, values: {},
});
ok(el('aiProposeApprove').disabled !== true, 'running a script left Approve disabled');
ok(!/reboot/i.test(el('aiProposeApprove').textContent) && /script/i.test(el('aiProposeApprove').textContent),
  `running a script: ${JSON.stringify(el('aiProposeApprove').textContent)}`);
el('aiProposeReject').fire('click');

// ── 7. a raw command says it runs a command, not that it reboots ────────────
//
// Found live (2026-09-22): the first raw command ever shown read "Change the
// RouterOS command", with "Run it and reboot".
propose({
  token: 't7', kind: 'command', action: 'read', label: 'RouterOS command', name: '/system/identity',
  command: '/system/identity/print', reason: 'command', warnCode: '', warning: {}, values: {},
});
ok(!/reboot/i.test(el('aiProposeApprove').textContent),
  `a raw command reads as a reboot: ${JSON.stringify(el('aiProposeApprove').textContent)}`);
ok(el('aiProposeWhat').textContent.startsWith('Read with a RouterOS command'),
  `a raw read reads as a row change: ${JSON.stringify(el('aiProposeWhat').textContent)}`);
ok(/Run the command/.test(el('aiProposeApprove').textContent),
  `the raw command's button: ${JSON.stringify(el('aiProposeApprove').textContent)}`);
ok(el('aiProposeCmd').className === 'md-ros', 'a raw command is not coloured');
el('aiProposeReject').fire('click');

fs.rmSync(OUT, { force: true });
say(`ai-propose-approve: ${checks} checks passed`);
