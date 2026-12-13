// The AI Agent and Provisioning tabs are read-only to a Settings writer who is
// not an administrator (GHSA-qj76-gf4p-xr3r): the server drops every ai and
// ztp setting from their save, so an editable form would save nothing and say
// it had. Unknown capabilities count as no, as for the principals card.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const ROOT = process.env.MIKRODASH_ROOT || path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'web', 'dist', '_compare', 'settings-admin-lock.cjs');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync(path.join(ROOT, 'web', 'node_modules', '.bin', 'esbuild'),
  [path.join(ROOT, 'web', 'src', 'pages', 'settings.ts'),
   '--inject:' + path.join(ROOT, 'web', 'test', 'i18n-english.ts'), '--bundle', '--format=cjs',
   '--platform=node', '--outfile=' + OUT, '--log-level=warning'],
  { stdio: 'inherit' });

function panel(id) {
  const classes = new Set();
  const bodies = [0, 1].map(() => {
    const attrs = new Set();
    return { attrs, toggleAttribute: (k, on) => (on ? attrs.add(k) : attrs.delete(k)) };
  });
  const note = { style: { display: 'none' } };
  return {
    id, bodies, note, classes,
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    querySelectorAll: (sel) => (sel === '.scard-body' ? bodies : []),
    querySelector: (sel) => (sel === '.admin-only-note' ? note : null),
  };
}

const panels = { 'stab-ai': panel('stab-ai'), 'stab-provisioning': panel('stab-provisioning') };
global.document = {
  getElementById: (id) => panels[id] || null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
};
global.window = {};
const mod = require(OUT);

const deps = (mayManage) => ({ mayManage, loadRoles: () => Promise.resolve(), loadUsers() {}, loadSSO() {}, sizeCard() {} });

function locked(p) {
  return p.classes.has('admin-locked') && p.bodies.every((b) => b.attrs.has('inert')) && p.note.style.display === '';
}
function unlocked(p) {
  return !p.classes.has('admin-locked') && p.bodies.every((b) => !b.attrs.has('inert')) && p.note.style.display === 'none';
}

for (const [mayManage, want, what] of [[false, locked, 'a non-administrator'], [undefined, locked, 'unknown capabilities'],
  [true, unlocked, 'an administrator'], [false, locked, 'a non-administrator again']]) {
  mod.applyPrincipalsVisibility(deps(mayManage));
  for (const p of Object.values(panels)) {
    assert.ok(want(p), `${p.id} for ${what}: wrong lock state`);
  }
}
console.log('settings-admin-lock: ok');
