/**
 * THE CREDENTIALS TAB'S RENDERING (#143).
 *
 * Executed rather than type-checked, for the reason web/test/README.md gives:
 * tsc proves the shapes agree, and these functions build HTML strings, where
 * the only thing that proves the output is reading it.
 *
 * Three claims, each of which has a way of being quietly wrong:
 *
 *   - a profile row shows the WORST state among its routers, not the commonest.
 *     Nineteen applied and one refused must read `refused`, or the one device
 *     that needs attention is invisible until somebody opens the profile;
 *   - `refused` and `conflict` are AMBER. Neither is a fault - both are
 *     MikroDash declining to do something - and a red row for "the guard
 *     protected your login" reads as a bug report;
 *   - a custom permission set NAMES its policies. "custom" tells an operator
 *     nothing about what the account can do, which is the one question the
 *     column exists to answer.
 *
 * And the control every one of them needs: a profile with no routers, and
 * values that must survive escaping.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { makeDoc } from './dom-shim.js';

const say = console.log.bind(console);
const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'testdata', '.cred-profiles-entry.ts');
fs.writeFileSync(ENTRY,
  "export { drawProfiles, linkDiff, permissionText, profileRow, statePill, worstState }\n"
  + "  from '../web/src/pages/config-management-credentials.js';\n");
const OUT = path.join(ROOT, 'testdata', '.cred-profiles.cjs');
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [ENTRY, '--bundle', '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--format=cjs', '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });
fs.rmSync(ENTRY, { force: true });

const mod = require(OUT);

const profile = (over = {}) => ({
  id: 'cp1', name: 'NOC read-only', description: '', username: 'noc',
  groupName: 'grp-noc', policies: ['read'],
  hasSecret: true, links: 0, revision: 1, pendingDelete: false, ...over,
});
const link = (routerId, state) => ({
  profileId: 'cp1', routerId, state, code: '', error: '', appliedRevision: 1, attempts: 0,
  via: 'direct',
});

// ── THE WORST STATE WINS ────────────────────────────────────────────────────
{
  const many = [];
  for (let i = 0; i < 19; i++) many.push(link('r' + i, 'applied'));
  many.push(link('r19', 'refused'));
  assert.strictEqual(mod.worstState(many), 'refused',
    'nineteen applied and one refused read as applied, so the device that needs '
    + 'attention is invisible from the list');

  // AND IT IS A RANKING, not "the last one seen".
  assert.strictEqual(mod.worstState([link('a', 'refused'), link('b', 'applied')]), 'refused');
  assert.strictEqual(mod.worstState([link('a', 'unreachable'), link('b', 'conflict')]), 'conflict');
  // THE CONTROL: all applied reads applied, so the rule is a ranking rather
  // than one that always finds something to worry about.
  assert.strictEqual(mod.worstState([link('a', 'applied'), link('b', 'applied')]), 'applied');
  assert.strictEqual(mod.worstState([]), '', 'no routers should read as no state');
}
say('  worst state wins over the commonest');

// ── REFUSAL IS AMBER, FAILURE IS RED ────────────────────────────────────────
{
  for (const s of ['refused', 'conflict', 'orphaned']) {
    assert.ok(mod.statePill(s).includes('pill-warn'),
      s + ' is not amber; MikroDash declining to do something is not a fault, and '
      + 'red reads as a bug report');
  }
  for (const s of ['failed', 'unreachable', 'unknown']) {
    assert.ok(mod.statePill(s).includes('pill-err'), s + ' is not red');
  }
  assert.ok(mod.statePill('applied').includes('pill-ok'), 'applied is not green');
  for (const s of ['pending', 'applying', 'removing']) {
    assert.ok(mod.statePill(s).includes('pill-rx'), s + ' is not the in-progress colour');
  }
  // A REFUSAL EXPLAINS ITSELF. The state is a word; the title is the sentence,
  // and without it `refused` is a dead end on the page.
  assert.ok(mod.statePill('refused').includes('title="'), 'refused carries no explanation');
  assert.ok(mod.statePill('refused').includes('Retry'),
    'the refusal does not say that it will not be retried on its own, which is the '
    + 'one thing an operator has to know about that state');
  // AND AN UNKNOWN STATE IS STILL DRAWN, escaped, rather than dropped.
  const odd = mod.statePill('<b>new</b>');
  assert.ok(!odd.includes('<b>new'), 'an unknown state was not escaped');
}
say('  refusals are amber and explain themselves');

// ── A CUSTOM SET NAMES ITS POLICIES ─────────────────────────────────────────
{
  // EVERY profile names its own group and its policies - there is no longer a
  // form that borrows one of RouterOS's.
  assert.strictEqual(mod.permissionText(profile()), 'grp-noc: read');
  assert.strictEqual(
    mod.permissionText(profile({ groupName: 'noc-grp', policies: ['read', 'api'] })),
    'noc-grp: read, api',
    'the column does not name the policies, so it cannot answer what the account can do');
  // A group with nothing granted is a real thing to make, and it must not read
  // as though it simply has not loaded.
  assert.strictEqual(
    mod.permissionText(profile({ groupName: 'locked', policies: [] })),
    'locked (no permissions)');
}
say('  a custom permission set names its policies');

// ── THE ROW ─────────────────────────────────────────────────────────────────
{
  const row = mod.profileRow(profile({ links: 2 }), [link('r1', 'applied'), link('r2', 'refused')]);
  assert.ok(row.includes('NOC read-only'), 'the row does not name the profile');
  // A PURPLE PILL, not bare text: the column is a set of accounts, and the
  // pill is what makes it read as one.
  assert.ok(row.includes('class="pill pill-alt">noc<'),
    'the RouterOS username is not shown as its own pill');
  assert.ok(row.includes('pill-warn'), 'the row does not show the refused router');
  assert.ok(row.includes('data-cp-edit="cp1"') && row.includes('data-cp-links="cp1"'),
    'the row has no way into the profile or its routers');
  // DELETE SAYS WHICH KIND IT IS. On a linked profile the accounts come off
  // routers first, and a button reading "Delete" that then leaves the row in
  // place for a minute reads as a failure rather than as the design.
  assert.ok(row.includes('data-cp-del="cp1"'), 'the row offers no way to delete the profile');
  assert.ok(row.includes('Remove &amp; delete'),
    'a profile that is on routers does not say the accounts come off first');
  assert.ok(mod.profileRow(profile(), []).includes('>Delete<'),
    'an unlinked profile should just say Delete');

  // A PROFILE ON NO ROUTERS says so rather than showing an empty pill, which
  // would read as a state that failed to load.
  // AN UNLINKED PROFILE STILL GETS A PILL, in the neutral colour. The column
  // then reads as one kind of thing all the way down, and "not linked" is the
  // ordinary case rather than a failure - so it must not be coloured like one.
  const lonely = mod.profileRow(profile(), []);
  assert.ok(lonely.includes('not linked'), 'an unlinked profile shows no state at all');
  assert.ok(lonely.includes('pill-muted'),
    'an unlinked profile was not given the neutral pill');
  for (const bad of ['pill-err', 'pill-warn']) {
    assert.ok(!lonely.includes(bad),
      'an untouched profile is coloured like a failure (' + bad + ')');
  }

  // THE PERMISSIONS CELL IS CAPPED, with the full list in the title. Seventeen
  // policies used to wrap the cell, grow the row, and stack the buttons beside
  // it onto separate lines.
  const wide = mod.profileRow(
    profile({ groupName: 'g', policies: ['local', 'telnet', 'ssh', 'ftp', 'reboot',
      'read', 'write', 'policy', 'test', 'winbox', 'password', 'web', 'sniff',
      'sensitive', 'api', 'romon', 'rest-api'] }), []);
  assert.ok(wide.includes('class="cp-perms"'), 'the permissions cell is not capped');
  assert.ok(wide.includes('title="g: local, telnet'), 'the full policy list is not in the title');
  assert.ok(wide.includes('cp-actions'), 'the action cell is not held on one line');

  // ESCAPING, on every value that reaches the row. A profile name and a
  // username are operator input.
  const nasty = mod.profileRow(
    profile({ name: '<img src=x onerror=1>', username: '<b>u</b>', description: '<i>d</i>' }),
    []);
  assert.ok(!nasty.includes('<img'), 'a profile name was rendered as markup');
  assert.ok(!nasty.includes('<b>u</b>'), 'a username was rendered as markup');
  assert.ok(!nasty.includes('<i>d</i>'), 'a description was rendered as markup');
}
say('  the row names the profile, its worst state, and escapes what it shows');

// ── THE TABLE, AND ITS EMPTY STATE ──────────────────────────────────────────
{
  const doc = makeDoc(['cpBody', 'cpEmpty']);
  global.document = doc;

  mod.drawProfiles([], []);
  assert.strictEqual(doc.nodes.cpEmpty.hidden, false, 'no profiles did not show the empty state');
  assert.strictEqual(doc.nodes.cpBody.innerHTML, '', 'an empty list drew rows');

  mod.drawProfiles([profile({ links: 1 })], [link('r1', 'applied')]);
  assert.strictEqual(doc.nodes.cpEmpty.hidden, true, 'the empty state stayed up with a profile listed');
  assert.ok(doc.nodes.cpBody.innerHTML.includes('NOC read-only'), 'the profile was not drawn');
}
say('  the table draws its rows and its empty state');

// ── WHAT APPLY WOULD SEND ───────────────────────────────────────────────────
//
// The dialog stages: ticking a box changes nothing on a router, and Apply sends
// the difference. This is that difference, and the rule worth pinning is the
// one about site-covered routers - it is in NEITHER list, for two different
// reasons that both end in an account nobody asked for.
{
  const S = (...x) => new Set(x);
  // Nothing staged, nothing held: nothing to send.
  let d = mod.linkDiff(S(), S(), [], [], {}, ['r1', 'r2']);
  assert.deepStrictEqual(d, { addSites: [], dropSites: [], addRouters: [], dropRouters: [] },
    'an untouched dialog would still send something');

  // A router ticked on its own is a direct link.
  d = mod.linkDiff(S(), S('r1'), [], [], {}, ['r1', 'r2']);
  assert.deepStrictEqual(d.addRouters, ['r1']);
  assert.deepStrictEqual(d.addSites, []);

  // Unticking a router that IS linked drops it.
  d = mod.linkDiff(S(), S(), [], ['r1'], {}, ['r1', 'r2']);
  assert.deepStrictEqual(d.dropRouters, ['r1']);

  // A SITE-COVERED ROUTER IS IN NEITHER LIST.
  //
  // Not in addRouters: a direct link beside the site link would be a second
  // claim on the device that unticking the site could not withdraw.
  // Not in dropRouters: it is not a direct link, and deleting it would fight
  // the reconciler, which puts it back on the next sweep.
  const sites = { r1: ['site-a'], r2: [] };
  d = mod.linkDiff(S('site-a'), S('r1'), [], [], sites, ['r1', 'r2']);
  assert.deepStrictEqual(d.addSites, ['site-a']);
  assert.deepStrictEqual(d.addRouters, [],
    'a router covered by a ticked site was also linked directly');
  d = mod.linkDiff(S('site-a'), S(), [], ['r1'], sites, ['r1', 'r2']);
  assert.deepStrictEqual(d.dropRouters, [],
    'a router covered by a ticked site was dropped, which the next sweep undoes');

  // THE CONTROL: with the site UNticked the same router is an ordinary one.
  d = mod.linkDiff(S(), S('r1'), [], [], sites, ['r1', 'r2']);
  assert.deepStrictEqual(d.addRouters, ['r1'],
    'without the site ticked the router is a plain direct link');
  d = mod.linkDiff(S(), S(), ['site-a'], [], sites, ['r1', 'r2']);
  assert.deepStrictEqual(d.dropSites, ['site-a'], 'unticking a linked site does not drop it');
}
say('  Apply sends the difference, and never both claims on one router');

fs.rmSync(OUT, { force: true });
say('cred-profiles: ok');
