// The Config Management page: its tabs, and the panels each one owns.
//
// Everything on this page is read on demand over REST (/api/config/…); there
// is no collector behind it, so nothing is fetched while it is not shown.
// The markup is built by config-management-cards.ts and -editor.ts.

import { el, esc, marks, renderSortHeader, sortRows, type SortState } from '../dom';
import { confirmAction, notice } from '../confirm';
import { t, onLangChange } from '../i18n';
import type { Socket } from '../socket';
import type { CfgDeployPayload, Hunk } from '../gen/payloads';
import {
  categoryBar, drawerBody, findingRow, libraryGrid, statStrip, tplDescription, tplName, type LibTemplate, type TemplateDetail,
} from './config-management-cards';
import {
  HIGHLIGHT_LIMIT, captureForm, editorLayer, gutter, lineNumber, serverVarRows, statusHtml, syncVars, varRow,
  type VarDef,
} from './config-management-editor';
import {
  DRIFT_COLS, HISTORY_COLS, driftKey, driftRows, historyRows, sortable, type DriftCheck, type DriftRow, type RunDetail,
  type RunRow, type SortableRun,
} from './config-management-history';
import {
  defaultsFromValues, findingKey, newSecret, previewCard, readyToStart, rolloutView, valuesGrid,
  type RouterOpt, type RouterPreview,
} from './config-management-deploy';
import {
  drawProfiles, linkDiff, stateKind, stateWord,
  type CredLink, type CredProfile, type LinkDiff,
} from './config-management-credentials';
import { mountLoginProfiles } from './config-management-logins';
import { mountPicker, type Picker } from '../device-picker';

const TABS = ['library', 'editor', 'deploy', 'history', 'drift', 'credentials'] as const;
type Tab = (typeof TABS)[number];

/** A stored template as GET /api/config/templates lists it. */
interface StoredRow {
  id: string; name: string; description: string; kind: LibTemplate['kind'];
  scope: string; variables: string; revision: number; baseline: string | null; updatedAt: number;
}
/** A canned template as the same endpoint lists it. */
interface CannedRow {
  id: string; name: string; description: string; category: string; version: number;
  tags: string[]; variables: unknown[]; lockClass: boolean; scope: string[];
}
interface ListReply {
  templates: StoredRow[]; canned: CannedRow[]; lockClass: Record<string, boolean>;
  captureMenus: string[]; varTypes: string[]; serverVars: string[];
}
interface Finding { level: string; code: string; line?: number; message: string }

function parseList(s: string): unknown[] {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Both kinds of template, in one shape: canned first, in the library's order. */
export function toLibrary(stored: StoredRow[], canned: CannedRow[], lock: Record<string, boolean>): LibTemplate[] {
  return [
    ...canned.map((c): LibTemplate => ({
      id: 'canned:' + c.id, name: c.name, description: c.description, category: c.category, kind: 'fragment',
      canned: true, version: c.version, lockClass: c.lockClass, scope: c.scope, variables: c.variables.length,
      tags: c.tags, baseline: null, updatedAt: 0,
    })),
    ...stored.map((t): LibTemplate => ({
      id: t.id, name: t.name, description: t.description, category: 'custom', kind: t.kind, canned: false,
      version: t.revision, lockClass: !!lock[t.id], scope: parseList(t.scope).map(String),
      variables: parseList(t.variables).length, tags: [], baseline: t.baseline, updatedAt: t.updatedAt,
    })),
  ];
}

/** An error the server gave, with the line it points at when it gave one. */
class ApiError extends Error {
  constructor(msg: string, readonly status: number, readonly line = 0) { super(msg); }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch('/api/config/' + path, { credentials: 'same-origin', ...init });
  const body = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string; line?: unknown };
  if (!r.ok || body.ok === false) {
    // The line is the server's, so it is checked here rather than trusted:
    // anything but a positive whole number is no line at all.
    throw new ApiError(String(body.error || t('pages.ztp.requestFailed', { status: r.status })), r.status, lineNumber(body.line));
  }
  return body;
}

const json = (v: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(v) });

/** The template open in the editor. */
interface Draft {
  id: string | null; revision: number; kind: LibTemplate['kind']; name: string; description: string;
  body: string; vars: VarDef[];
}

/** A preview's reply: an addition's `prepared`, or a full export's `reset`. */
interface PreviewReply {
  kind: string;
  target: RouterPreview['target'];
  prepared?: { rendered: string; hash: string; findings: RouterPreview['findings'] };
  reset?: { bootstrap: string[]; rest: string; hash: string; findings: RouterPreview['findings'] };
  lockClass?: boolean;
}

export function initConfigManagementPage(socket: Socket, isVisible: (page: string) => boolean): void {
  let tab: Tab = 'library';
  let lib: LibTemplate[] = [];
  let category = 'all';
  let query = '';
  let captureMenus: string[] = [];
  let varTypes: string[] = ['text'];
  let serverVars: string[] = [];
  let draft: Draft | null = null;
  let dirty = false;
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  const visible = (): boolean => isVisible('config-management');
  /** The Deploy tab's choices, until a run starts. */
  const dep = {
    tplId: '', defs: [] as VarDef[], kind: 'fragment', routers: [] as RouterOpt[], picked: [] as string[],
    values: {} as Record<string, Record<string, string>>, previews: {} as Record<string, RouterPreview>,
    acked: new Set<string>(),
    /** One generated password per secret setting, shared by every router. */
    secrets: {} as Record<string, string>, reveal: false,
  };
  let run: CfgDeployPayload | null = null;

  function show(next: Tab): void {
    tab = next;
    document.querySelectorAll<HTMLElement>('#cfgTabs [data-cfgtab]').forEach((b) => {
      const on = b.getAttribute('data-cfgtab') === next;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    for (const t of TABS) {
      const p = el('cfgPanel-' + t);
      if (p) p.hidden = t !== next;
    }
    if (next === 'history') void loadHistory();
    else if (next === 'drift') void loadDrift();
    else if (next === 'credentials') { void loadCredentials(); void logins.load(); }
  }

  // ── The Library ──────────────────────────────────────────────────────────

  function drawLibrary(): void {
    if (!visible()) return;
    const counts: Record<string, number> = { all: lib.length };
    for (const t of lib) counts[t.category] = (counts[t.category] ?? 0) + 1;
    const badge = el('cfgBadge');
    if (badge) badge.textContent = String(lib.length);
    const stats = el('cfgStats');
    if (stats) stats.innerHTML = statStrip(lib);
    const cats = el('cfgCats');
    if (cats) cats.innerHTML = categoryBar(category, counts);
    const grid = el('cfgLibrary');
    if (grid) grid.innerHTML = libraryGrid(lib, category, query);
  }

  async function load(): Promise<void> {
    try {
      const r = await api<ListReply>('templates');
      lib = toLibrary(r.templates, r.canned, r.lockClass);
      captureMenus = r.captureMenus ?? [];
      varTypes = r.varTypes?.length ? r.varTypes : varTypes;
      serverVars = r.serverVars ?? [];
    } catch (e) {
      const grid = el('cfgLibrary');
      if (grid) grid.innerHTML = '<div class="cfg-empty">' + esc(e instanceof Error ? e.message : t('pages.config.theLibraryCouldNot')) + '</div>';
      return;
    }
    drawLibrary();
  }

  function closeDrawer(): void {
    const d = el('cfgDrawer');
    d?.classList.remove('open');
    d?.setAttribute('aria-hidden', 'true');
  }

  type Detail = Omit<TemplateDetail, 'variables'> & { id: string; name: string; kind: LibTemplate['kind'];
    revision: number; variables: string | VarDef[] };

  async function fetchTemplate(id: string): Promise<Detail> {
    return (await api<{ template: Detail }>('templates/' + encodeURIComponent(id))).template;
  }

  const varsOf = (v: string | VarDef[]): VarDef[] => (typeof v === 'string' ? parseList(v) as VarDef[] : v);

  async function preview(id: string): Promise<void> {
    const tpl = lib.find((x) => x.id === id);
    const d = el('cfgDrawer');
    const title = el('cfgDrawerTitle');
    const meta = el('cfgDrawerMeta');
    const body = el('cfgDrawerBody');
    if (!tpl || !d || !title || !meta || !body) return;
    title.textContent = tplName(tpl);
    meta.textContent = (tpl.canned ? t('pages.config.cannedVersion', { v: tpl.version }) : t('pages.config.customRevision', { n: tpl.version })) +
      ' · ' + t('pages.config.nMenus', { count: tpl.scope.length });
    body.innerHTML = '<div class="cfg-empty">' + esc(t('common.loading')) + '</div>';
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    try {
      const r = await fetchTemplate(id);
      body.innerHTML = drawerBody({ ...r, description: tpl.canned ? tplDescription(tpl) : r.description, variables: varsOf(r.variables) }, tpl.id);
    } catch (e) {
      body.innerHTML = '<div class="cfg-empty">' + esc(e instanceof Error ? e.message : t('pages.config.couldNotOpenIt')) + '</div>';
    }
  }

  async function customise(id: string): Promise<void> {
    try {
      const r = await api<{ id: string }>('templates/' + encodeURIComponent(id) + '/clone', { method: 'POST' });
      await load();
      await openEditor(r.id);
    } catch (e) {
      void notice(t('pages.config.couldNotCustomise'), e instanceof Error ? e.message : t('pages.config.theCopyCouldNot'));
    }
  }

  // ── The Editor ───────────────────────────────────────────────────────────

  async function leaveDraft(): Promise<boolean> {
    return !dirty || confirmAction({ title: t('pages.config.leaveWithoutSaving'),
      message: t('pages.config.leaveThisTemplateWithout'), confirmLabel: t('pages.config.leave'), danger: true });
  }

  async function openEditor(id: string | null): Promise<void> {
    if (draft && !(await leaveDraft())) return;
    if (id === null) {
      draft = { id: null, revision: 0, kind: 'fragment', name: '', description: '',
        body: '# What this template does, in a line or two.\n/ip dns\nset servers={{dns_servers}}\n',
        vars: [{ name: 'dns_servers', type: 'ipv4-list', label: 'DNS servers', default: '1.1.1.1,9.9.9.9' }] };
    } else {
      try {
        const r = await fetchTemplate(id);
        draft = { id: r.id, revision: r.revision, kind: r.kind, name: r.name, description: r.description,
          body: r.body, vars: varsOf(r.variables) };
      } catch (e) {
        void notice(t('pages.config.couldNotOpen'), e instanceof Error ? e.message : t('pages.config.theTemplateCouldNot'));
        return;
      }
    }
    dirty = false;
    show('editor');
    drawEditor();
    scheduleCheck(0);
  }

  async function closeEditor(): Promise<void> {
    if (!(await leaveDraft())) return;
    draft = null;
    dirty = false;
    drawEditor();
  }

  function drawEditor(): void {
    const empty = el('cfgEdEmpty');
    const ed = el('cfgEd');
    if (!empty || !ed) return;
    empty.hidden = !!draft;
    ed.hidden = !draft;
    if (!draft) return;
    (el('cfgEdName') as HTMLInputElement).value = draft.name;
    (el('cfgEdDesc') as HTMLInputElement).value = draft.description;
    (el('cfgEdBody') as HTMLTextAreaElement).value = draft.body;
    const meta = el('cfgEdMeta');
    if (meta) {
      meta.textContent = draft.id ? (draft.kind === 'fragment' ? t('pages.config.customTemplate') : t('pages.config.fullExport')) +
        ' \u00b7 ' + t('pages.config.revisionN', { n: draft.revision }) : t('pages.config.newTemplateNotSaved');
    }
    const del = el('cfgEdDelete');
    if (del) del.hidden = !draft.id;
    drawBody(0);
    drawVars();
  }

  function drawBody(badLine: number): void {
    if (!draft) return;
    const hl = el('cfgEdHl');
    const big = draft.body.length > HIGHLIGHT_LIMIT;
    el('cfgEd')?.classList.toggle('is-plain', big);
    if (hl) hl.innerHTML = big ? '' : editorLayer(draft.body);
    const g = el('cfgEdGutter');
    if (g) g.innerHTML = gutter(draft.body, badLine);
  }

  function drawVars(): void {
    if (!draft) return;
    const synced = syncVars(draft.vars, draft.body, serverVars);
    draft.vars = synced.defs;
    const box = el('cfgEdVars');
    if (box) {
      box.innerHTML = draft.vars.length ? draft.vars.map((d) => varRow(d, varTypes, synced.unused.includes(d.name))).join('')
        : '<div class="cfg-meta">' + marks({ v: '<span class="cfg-var">{{name}}</span>' }).html(t('pages.config.writeVar', marks({ v: '<span class="cfg-var">{{name}}</span>' }).vars)) + '</div>';
    }
    const sv = el('cfgEdServerVars');
    if (sv) sv.innerHTML = serverVarRows(serverVars.filter((n) => draft?.body.includes('{{' + n + '}}')));
  }

  // TEXT IN, NEVER MARKUP: the status shows the server's error, and statusHtml
  // escapes it. The only markup is its own line pill.
  function setStatus(cls: string, text: string, line = 0): void {
    const s = el('cfgEdStatus');
    if (!s) return;
    s.className = 'cfg-ed-status ' + cls;
    s.innerHTML = statusHtml(text, line);
  }

  /** The declarations to send: unused ones dropped, as a save would refuse them. */
  function outVars(): VarDef[] {
    if (!draft) return [];
    const unused = syncVars(draft.vars, draft.body, serverVars).unused;
    return draft.vars.filter((d) => !unused.includes(d.name)).map((d) => ({ ...d,
      default: d.type === 'secret' ? undefined : d.default || undefined, label: d.label || undefined,
      options: d.type === 'enum' ? d.options : undefined }));
  }

  function scheduleCheck(ms = 500): void {
    if (checkTimer) clearTimeout(checkTimer);
    checkTimer = setTimeout(() => void check(), ms);
  }

  function refused(e: unknown): void {
    const line = e instanceof ApiError ? e.line : 0;
    drawBody(line);
    // The last checks were of text that no longer reads; do not let them stand.
    const checks = el('cfgEdChecks');
    if (checks) checks.innerHTML = '<div class="cfg-meta">' + esc(t('pages.config.fixTheRefusedLine')) + '</div>';
    setStatus('is-bad', e instanceof Error ? e.message : t('pages.config.theTemplateCouldNot2'), line);
  }

  async function check(): Promise<void> {
    if (!draft || !visible()) return;
    const at = draft.body;
    try {
      const r = await api<{ findings: Finding[] }>('check', json({ name: draft.name || 'draft', body: draft.body,
        variables: outVars(), kind: draft.kind }));
      if (!draft || draft.body !== at) return;
      drawBody(0);
      const checks = el('cfgEdChecks');
      if (checks) {
        checks.innerHTML = r.findings.length ? '<ul class="cfg-findings">' + r.findings.map(findingRow).join('') + '</ul>'
          : '<div class="cfg-meta">' + esc(t('pages.config.nothingToFlag')) + '</div>';
      }
      setStatus('is-ok', t('pages.config.everyLineReadsAs'));
    } catch (e) {
      if (draft && draft.body === at) refused(e);
    }
  }

  async function save(): Promise<void> {
    if (!draft) return;
    const body = { name: draft.name, description: draft.description, body: draft.body, variables: outVars(),
      revision: draft.revision };
    try {
      if (draft.id) {
        await api('templates/' + encodeURIComponent(draft.id), { ...json(body), method: 'PUT' });
      } else {
        draft.id = (await api<{ id: string }>('templates', json(body))).id;
      }
      dirty = false;
      draft.revision = (await fetchTemplate(draft.id)).revision;
      drawEditor();
      setStatus('is-ok', t('pages.config.saved'));
      void load();
    } catch (e) {
      refused(e);
    }
  }

  async function remove(): Promise<void> {
    const id = draft?.id;
    if (!draft || !id || !(await confirmAction({ title: t('pages.config.deleteTheTemplate'), message: t('pages.config.itsDeployHistoryIs'),
      subject: draft.name, confirmLabel: t('common.delete'), danger: true }))) return;
    try {
      await api('templates/' + encodeURIComponent(id), { method: 'DELETE' });
      draft = null;
      dirty = false;
      drawEditor();
      void load();
    } catch (e) {
      void notice(t('pages.config.couldNotDelete'), e instanceof Error ? e.message : t('pages.config.theTemplateCouldNot3'));
    }
  }

  async function openCapture(): Promise<void> {
    if (draft && !(await leaveDraft())) return;
    draft = null;
    dirty = false;
    show('editor');
    drawEditor();
    const box = el('cfgCaptureBox');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = '<div class="cfg-meta">' + esc(t('pages.config.loadingRouters')) + '</div>';
    try {
      const r = await fetch('/api/routers', { credentials: 'same-origin' });
      const b = (await r.json()) as { routers?: { id: string; label?: string; host?: string; disabled?: boolean }[] };
      const routers = (b.routers ?? []).filter((x) => !x.disabled)
        .map((x) => ({ id: x.id, label: x.label || x.host || x.id }));
      box.innerHTML = routers.length ? captureForm(routers, captureMenus)
        : '<div class="cfg-meta">' + esc(t('pages.config.noRoutersToCapture')) + '</div>';
    } catch {
      box.innerHTML = '<div class="cfg-meta">' + esc(t('pages.config.theRoutersCouldNot')) + '</div>';
    }
  }

  async function capture(): Promise<void> {
    const value = (n: HTMLElement | null): string => (n as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
    const go = el('cfgCapGo') as HTMLButtonElement | null;
    if (go) {
      go.disabled = true;
      go.textContent = t('pages.config.capturing');
    }
    try {
      const kind = value(el('cfgCapKind'));
      const r = await api<{ id: string }>('capture', json({ routerId: value(el('cfgCapRouter')), kind,
        menu: kind === 'fragment' ? value(el('cfgCapMenu')) : '', name: value(el('cfgCapName')) }));
      const box = el('cfgCaptureBox');
      if (box) box.hidden = true;
      await load();
      await openEditor(r.id);
    } catch (e) {
      void notice(t('pages.config.captureFailed'), e instanceof Error ? e.message : t('pages.config.theCaptureFailed'));
    } finally {
      if (go) {
        go.disabled = false;
        go.textContent = t('pages.config.capture');
      }
    }
  }

  // ── Credential profiles (#143) ───────────────────────────────────────────
  //
  // RouterOS accounts MikroDash puts on routers and keeps in step. NOT
  // MikroDash's own login: the server refuses that per router
  // (internal/guard/selfguard.go), and the copy on the panel says so.

  let cps: CredProfile[] = [];
  /** The MikroDash login's row, drawn first in the profiles table. */
  let pinnedLogin = '';
  let cpLinks: CredLink[] = [];
  /** The profile open in the dialog; null when creating. */
  let cpEditing: CredProfile | null = null;
  /** The profile whose routers are open. */
  let cpLinksFor = '';
  /**
   * The seventeen RouterOS policies, AS THE SERVER SENDS THEM.
   *
   * Never a copy typed here. CLAUDE.md records what a second list costs:
   * `dnsStatic` offered six of the nine DNS record types, so a router holding an
   * MX record opened a form showing "A" and saving rewrote the record. The
   * server sends `resource.UserPolicies` with the profile list, so there is one
   * vocabulary and it cannot drift.
   */
  let cpVocabulary: string[] = [];
  /** The presets, as the server defines them. Never a copy typed here. */
  let cpPresets: Record<string, string[]> = {};
  /** Sites this profile is linked to, and every site there is. */
  let cpSiteLinks: string[] = [];
  /**
   * WHAT THE DIALOG WOULD DO, not what the server has.
   *
   * Ticking a box used to link immediately, which put an account on a router
   * the moment the mouse came up - no way to change your mind, and a mis-click
   * was a write to a device. These two hold the DESIRED state; Apply diffs them
   * against the server and sends only what actually differs.
   *
   * `cpWantSites` also drives the preview: ticking a site locks its routers in
   * the list straight away, so the consequence is visible before it is real.
   */
  let cpWantSites = new Set<string>();
  let cpWantRouters = new Set<string>();
  let cpAllSites: { id: string; name: string }[] = [];
  /** Router id -> the sites it belongs to, for the "via <site>" label. */
  let cpRouterSites: Record<string, string[]> = {};

  async function credApi<T>(path: string, init?: RequestInit): Promise<T> {
    const r = await fetch('/api/credentials/' + path, { credentials: 'same-origin', ...init });
    const body = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
    if (!r.ok || body.ok === false) {
      throw new ApiError(body.error || t('pages.ztp.requestFailed', { status: r.status }), r.status);
    }
    return body;
  }

  async function loadCredentials(): Promise<void> {
    if (!visible()) return;
    try {
      const got = await credApi<{ profiles: CredProfile[]; policyVocabulary: string[];
        presets: Record<string, string[]> }>('profiles');
      cps = got.profiles;
      cpVocabulary = got.policyVocabulary;
      cpPresets = got.presets ?? {};
      const all: CredLink[] = [];
      for (const p of cps) {
        const l = await credApi<{ links: CredLink[] }>('profiles/' + p.id + '/links');
        all.push(...l.links);
      }
      cpLinks = all;
      drawProfiles(cps, cpLinks, pinnedLogin);
    } catch {
      cps = [];
      cpLinks = [];
      drawProfiles(cps, cpLinks, pinnedLogin);
    }
  }

  const cpOpen = (id: string, on: boolean): void => {
    el(id)?.classList.toggle('open', on);
  };

  function cpShowError(msg: string): void {
    const n = el('cpError');
    if (!n) return;
    n.textContent = msg;
    n.style.display = msg ? '' : 'none';
  }

  /** The seventeen RouterOS policies, rendered as checkboxes. */
  function cpDrawPolicies(chosen: readonly string[]): void {
    const host = el('cpPolicies');
    if (!host) return;
    // The host is the field's `.ff-multi` box, which styles its labels.
    host.innerHTML = cpVocabulary.map((p) => '<label>'
      + `<input type="checkbox" data-cp-policy="${esc(p)}"${chosen.includes(p) ? ' checked' : ''}>`
      + `${esc(p)}</label>`).join('');
  }

  function cpReadPolicies(): string[] {
    return Array.from(
      document.querySelectorAll<HTMLInputElement>('#cpPolicies [data-cp-policy]'))
      .filter((b) => b.checked)
      .map((b) => b.getAttribute('data-cp-policy') ?? '');
  }

  /**
   * A preset TICKS BOXES; it does not choose a group.
   *
   * Every profile creates a group of its own, so the picker is a starting
   * point and nothing more - the checkboxes it fills are immediately editable,
   * and what a profile may grant is never a function of what MikroDash itself
   * holds. The presets come from the server (`resource.UserPolicies` and
   * `credprof.Presets`), so there is one definition rather than a copy here
   * that can drift.
   */
  function cpApplyPreset(): void {
    const name = el<HTMLSelectElement>('cpPerm')?.value ?? '';
    cpDrawPolicies(name ? (cpPresets[name] ?? []) : []);
  }

  function cpOpenForm(p: CredProfile | null): void {
    cpEditing = p;
    cpShowError('');
    const title = el('cpModalTitle');
    if (title) title.textContent = p ? t('pages.config.editCredentialProfile') : t('pages.config.newCredentialProfile');
    const set = (id: string, v: string): void => {
      const n = el<HTMLInputElement>(id);
      if (n) n.value = v;
    };
    set('cpName', p?.name ?? '');
    set('cpDesc', p?.description ?? '');
    set('cpUser', p?.username ?? '');
    // EMPTY EVEN WHEN ONE IS SET. The server never sends the password back, so
    // there is nothing to prefill, and blank means "leave it alone".
    set('cpPass', '');
    set('cpGroup', p?.groupName ?? '');
    const dflt = el<HTMLInputElement>('cpDefault');
    if (dflt) dflt.checked = p?.isDefault ?? false;
    // AN EDIT SHOWS THE POLICIES THE PROFILE HAS, not a preset: the operator
    // may have changed them, and re-applying one would silently undo that.
    const perm = el<HTMLSelectElement>('cpPerm');
    if (perm) perm.value = p ? '' : 'read';
    const note = el('cpPassNote');
    if (note) {
      note.textContent = p
        ? t('pages.config.cpKeepPass')
        : t('pages.config.requiredForANew');
    }
    cpDrawPolicies(p ? p.policies : (cpPresets.read ?? []));
    cpOpen('cpModal', true);
  }

  async function cpSave(): Promise<void> {
    const body = {
      name: el<HTMLInputElement>('cpName')?.value ?? '',
      description: el<HTMLInputElement>('cpDesc')?.value ?? '',
      username: el<HTMLInputElement>('cpUser')?.value ?? '',
      groupName: el<HTMLInputElement>('cpGroup')?.value ?? '',
      policies: cpReadPolicies(),
      password: el<HTMLInputElement>('cpPass')?.value ?? '',
      isDefault: el<HTMLInputElement>('cpDefault')?.checked ?? false,
    };
    try {
      const path = cpEditing ? 'profiles/' + cpEditing.id : 'profiles';
      await credApi(path, { ...json(body), method: cpEditing ? 'PUT' : 'POST' });
      cpOpen('cpModal', false);
      await loadCredentials();
    } catch (e) {
      cpShowError(e instanceof ApiError ? e.message : t('pages.config.theProfileCouldNot'));
    }
  }

  /**
   * The picker for where a profile applies (`device-picker.ts`).
   *
   * ── A SITE IS A RULE HERE ──────────────────────────────────────────────
   *
   * A picked site stays a site: every router in it has the account, now and
   * as the site changes. Its routers are not listed one by one - the site pill
   * counts them - except one whose link needs attention (refused, conflict,
   * failed...), which shows as a locked pill with its state and Retry, first.
   *
   * Picking STAGES: the picker's selection is the desired state, and Apply
   * sends only what differs from the server, as the tick lists did.
   */
  let cpPicker: Picker | null = null;
  function cpPickerFor(): Picker | null {
    if (cpPicker) return cpPicker;
    const host = el('cpLinksBody');
    if (!host) return null;
    cpPicker = mountPicker(host, {
      items: () => dep.routers.map((r) => ({ ...r, siteIds: cpRouterSites[r.id] ?? r.siteIds ?? [] })),
      sites: () => cpAllSites,
      siteMode: 'rule',
      info: (id) => {
        const l = cpLinks.find((x) => x.profileId === cpLinksFor && x.routerId === id);
        if (!l) return undefined;
        const retry = l.state === 'refused' || l.state === 'conflict'
          ? `<button class="dp-act" type="button" data-cp-retry="${esc(id)}">${esc(t('pages.config.retry'))}</button>` : '';
        return { kind: stateKind(l.state), text: stateWord(l.state), title: l.error || '', action: retry };
      },
      emptyText: () => t('pages.config.notOnAnyRouter'),
      placeholder: () => t('pages.config.searchRoutersOrSites'),
      onChange: () => {
        const sel = cpPicker!.get();
        cpWantSites = new Set(sel.sites);
        cpWantRouters = new Set(sel.items);
        cpDrawApply();
      },
    });
    return cpPicker;
  }

  function cpDrawLinks(): void {
    cpPickerFor()?.refresh();
    cpDrawApply();
  }

  function routerName(id: string): string {
    return dep.routers.find((r) => r.id === id)?.label ?? id;
  }

  /**
   * Deleting a profile takes its accounts OFF the routers first.
   *
   * It is therefore not instant, and the confirmation says so rather than
   * leaving the operator to wonder why the row is still there. A router that is
   * switched off holds the delete open, which is the honest outcome: the
   * profile exists exactly as long as the account does.
   */
  async function cpDelete(id: string): Promise<void> {
    const p = cps.find((x) => x.id === id);
    if (!p) return;
    const msg = p.links > 0
      ? t('pages.config.deleteLinked', { user: p.username, count: p.links })
      : t('pages.config.itIsNotOn');
    if (!(await confirmAction({ title: t('pages.config.deleteTheLoginProfile'), message: msg, subject: p.name,
      confirmLabel: t('common.delete'), danger: true }))) return;
    try {
      await credApi('profiles/' + id, { method: 'DELETE' });
      await loadCredentials();
    } catch (err) {
      void notice(t('pages.config.couldNotDelete'), err instanceof ApiError ? err.message : t('pages.config.theProfileCouldNot2'));
    }
  }

  /** Which sites each router belongs to, for the "via <site>" label. */
  async function loadRouterSites(): Promise<void> {
    try {
      const r = await fetch('/api/routers', { credentials: 'same-origin' });
      const b = (await r.json()) as { routers?: { id: string; siteIds?: string[] }[] };
      cpRouterSites = {};
      for (const x of b.routers ?? []) cpRouterSites[x.id] = x.siteIds ?? [];
    } catch {
      cpRouterSites = {};
    }
  }

  /** What Apply would send. The rule lives in `linkDiff`; this supplies it. */
  function cpDiff(): LinkDiff {
    return linkDiff(cpWantSites, cpWantRouters, cpSiteLinks,
      cpLinks.filter((l) => l.profileId === cpLinksFor && l.via !== 'site').map((l) => l.routerId),
      cpRouterSites, dep.routers.map((r) => r.id));
  }

  /** Apply says how much it would do, and is dead when that is nothing. */
  function cpDrawApply(): void {
    const btn = el<HTMLButtonElement>('cpApply');
    if (!btn) return;
    const d = cpDiff();
    const n = d.addSites.length + d.dropSites.length + d.addRouters.length + d.dropRouters.length;
    btn.disabled = n === 0;
    btn.textContent = n === 0 ? t('pages.config.apply') : t('pages.config.applyN', { count: n });
  }

  /**
   * Commits the staged changes.
   *
   * ── NOTHING REACHES A ROUTER UNTIL THIS RUNS ────────────────────────────
   *
   * Ticking a box used to link immediately, so a mis-click put an account on a
   * device before the mouse came up. The boxes now stage; this is the only path
   * that writes, and closing the dialog any other way discards.
   *
   * REMOVALS GO FIRST. A router moving from a direct link to a site-covered one
   * would otherwise briefly hold two claims, and the order costs nothing.
   */
  async function cpApply(): Promise<void> {
    const d = cpDiff();
    const btn = el<HTMLButtonElement>('cpApply');
    if (btn) btn.disabled = true;
    try {
      for (const rid of d.dropRouters) {
        await credApi('profiles/' + cpLinksFor + '/links/' + rid, { method: 'DELETE' });
      }
      for (const sid of d.dropSites) {
        await credApi('profiles/' + cpLinksFor + '/sites/' + sid, { method: 'DELETE' });
      }
      for (const sid of d.addSites) {
        await credApi('profiles/' + cpLinksFor + '/sites', json({ siteIds: [sid] }));
      }
      if (d.addRouters.length) {
        await credApi('profiles/' + cpLinksFor + '/links', json({ routerIds: d.addRouters }));
      }
      cpOpen('cpLinksModal', false);
      await loadCredentials();
    } catch (e) {
      cpLinksError(e instanceof ApiError ? e.message : t('pages.config.theChangesCouldNot'));
      await cpReloadLinks();
    }
  }

  function cpLinksError(msg: string): void {
    const n = el('cpLinksError');
    if (!n) return;
    n.textContent = msg;
    n.style.display = msg ? '' : 'none';
  }

  /** Re-reads everything the links dialog shows, after any change to it. */
  async function cpReloadLinks(): Promise<void> {
    // MEMBERSHIP FIRST: ticking a site changes which routers it covers, and the
    // label that says which site a locked router comes from is read from here.
    await loadRouterSites();
    await loadCredentials();
    try {
      const mine = await credApi<{ sites: string[] }>('profiles/' + cpLinksFor + '/sites');
      cpSiteLinks = mine.sites ?? [];
    } catch {
      // The routers half still redraws: a failed site read should not blank the
      // rows the operator is looking at.
    }
    cpSeedWanted();
    cpDrawLinks();
  }

  /** The staged state starts as whatever the server currently has. */
  function cpSeedWanted(): void {
    cpWantSites = new Set(cpSiteLinks);
    cpWantRouters = new Set(cpLinks
      .filter((l) => l.profileId === cpLinksFor && l.via !== 'site').map((l) => l.routerId));
    cpPickerFor()?.set({ sites: [...cpWantSites], items: [...cpWantRouters] });
  }

  async function cpOpenLinks(id: string): Promise<void> {
    cpLinksFor = id;
    const p = cps.find((x) => x.id === id);
    const title = el('cpLinksTitle');
    // NOT "Routers": the dialog decides sites too, and a heading naming only
    // half of it is how the two dropdowns read as one choice in the first place.
    if (title) title.textContent = p ? t('pages.config.whereApplies', { name: p.name }) : t('pages.config.whereThisProfileApplies');
    // ── THE ROUTER LIST IS RE-READ EVERY TIME, AND THAT IS NOT WASTE ────────
    //
    // `loadRouters` returns early once `dep.routers` is populated, which is
    // right for the Deploy tab: the names do not move. But SITE MEMBERSHIP does
    // - it is the whole subject of this dialog - and the cached copy left the
    // "via <site>" label blank on exactly the router a site had just pulled in.
    // So the membership is refetched here rather than trusted.
    await loadRouterSites();
    if (!dep.routers.length) await loadRouters();
    // THE SITES, AND WHICH OF THEM THIS PROFILE USES. Both come fresh: a site
    // added since the dialog last opened should be pickable.
    try {
      const [all, mine] = await Promise.all([
        fetch('/api/sites', { credentials: 'same-origin' })
          .then((r) => r.json() as Promise<{ sites?: { id: string; name: string }[] }>),
        credApi<{ sites: string[] }>('profiles/' + id + '/sites').catch(() => ({ sites: [] })),
      ]);
      cpAllSites = all.sites ?? [];
      cpSiteLinks = mine.sites ?? [];
    } catch {
      cpAllSites = [];
      cpSiteLinks = [];
    }
    cpLinksError('');
    cpSeedWanted();
    cpDrawLinks();
    cpOpen('cpLinksModal', true);
  }

  // ── Wiring ───────────────────────────────────────────────────────────────

  el('cpNew')?.addEventListener('click', () => cpOpenForm(null));
  // THE PINNED "MikroDash login" ROW, first in the same table. The login module
  // owns it and asks for a redraw when it changes.
  const logins = mountLoginProfiles((row) => {
    pinnedLogin = row;
    drawProfiles(cps, cpLinks, pinnedLogin);
  });
  el('cpPerm')?.addEventListener('change', cpApplyPreset);
  el('cpCancel')?.addEventListener('click', () => cpOpen('cpModal', false));
  el('cpSave')?.addEventListener('click', () => void cpSave());
  // CLOSING DISCARDS. The staged sets are rebuilt from the server every time
  // the dialog opens, so there is nothing to undo.
  el('cpLinksClose')?.addEventListener('click', () => cpOpen('cpLinksModal', false));
  el('cpBody')?.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const edit = t.closest('[data-cp-edit]')?.getAttribute('data-cp-edit');
    if (edit) {
      cpOpenForm(cps.find((p) => p.id === edit) ?? null);
      return;
    }
    const links = t.closest('[data-cp-links]')?.getAttribute('data-cp-links');
    if (links) {
      void cpOpenLinks(links);
      return;
    }
    const del = t.closest('[data-cp-del]')?.getAttribute('data-cp-del');
    if (del) void cpDelete(del);
  });
  // ── PICKING STAGES; ONLY APPLY WRITES ───────────────────────────────────
  //
  // The picker touches no router: it holds the desired set and redraws. The
  // one write from inside the dialog is Retry, which re-queues work the server
  // already has.
  el('cpLinksBody')?.addEventListener('click', (e) => {
    const rid = (e.target as HTMLElement).closest('[data-cp-retry]')?.getAttribute('data-cp-retry');
    if (!rid) return;
    e.preventDefault();
    void (async () => {
      await credApi('profiles/' + cpLinksFor + '/links/' + rid + '/retry', { method: 'POST' });
      await cpReloadLinks();
    })();
  });
  el('cpApply')?.addEventListener('click', () => void cpApply());

  el('cfgTabs')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-cfgtab]');
    const t = b?.getAttribute('data-cfgtab') as Tab | null;
    if (t && TABS.includes(t)) show(t);
  });
  el('cfgCats')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-cfg-cat]');
    const c = b?.getAttribute('data-cfg-cat');
    if (c) {
      category = c;
      drawLibrary();
    }
  });
  el('cfgSearch')?.addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value;
    drawLibrary();
  });
  el('cfgLibrary')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-cfg-act]');
    const card = btn?.closest('[data-cfg-id]');
    const id = card?.getAttribute('data-cfg-id');
    if (!btn || !id) return;
    const act = btn.getAttribute('data-cfg-act');
    if (act === 'preview') void preview(id);
    else if (act === 'edit') void openEditor(id);
    else if (act === 'clone') void customise(id);
    else if (act === 'deploy') void openDeploy(id);
  });
  el('cfgDrawerClose')?.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el('cfgDrawer')?.classList.contains('open')) closeDrawer();
  });

  for (const id of ['cfgNew', 'cfgEdNew']) el(id)?.addEventListener('click', () => void openEditor(null));
  for (const id of ['cfgCapture', 'cfgEdCapture']) el(id)?.addEventListener('click', () => void openCapture());
  el('cfgCaptureBox')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('#cfgCapGo')) void capture();
  });
  el('cfgCaptureBox')?.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).id === 'cfgCapKind') {
      const wrap = el('cfgCapMenuWrap');
      if (wrap) wrap.hidden = (e.target as HTMLSelectElement).value !== 'fragment';
    }
  });
  el('cfgEdName')?.addEventListener('input', (e) => {
    if (draft) {
      draft.name = (e.target as HTMLInputElement).value;
      dirty = true;
    }
  });
  el('cfgEdDesc')?.addEventListener('input', (e) => {
    if (draft) {
      draft.description = (e.target as HTMLInputElement).value;
      dirty = true;
    }
  });
  el('cfgEdBody')?.addEventListener('input', (e) => {
    if (!draft) return;
    draft.body = (e.target as HTMLTextAreaElement).value;
    dirty = true;
    drawBody(0);
    drawVars();
    setStatus('', t('common.checking'));
    scheduleCheck();
  });
  // The highlighted layer and the gutter follow the text area's scroll.
  el('cfgEdBody')?.addEventListener('scroll', (e) => {
    const t = e.target as HTMLTextAreaElement;
    const hl = el('cfgEdHl');
    const g = el('cfgEdGutter');
    if (hl) {
      hl.scrollTop = t.scrollTop;
      hl.scrollLeft = t.scrollLeft;
    }
    if (g) g.scrollTop = t.scrollTop;
  });
  el('cfgEdVars')?.addEventListener('input', (e) => {
    const f = e.target as HTMLInputElement | HTMLSelectElement;
    const row = f.closest('[data-var]');
    const d = draft?.vars.find((v) => v.name === row?.getAttribute('data-var'));
    const field = f.getAttribute('data-var-field');
    if (!d || !field) return;
    if (field === 'required') d.required = (f as HTMLInputElement).checked;
    else if (field === 'options') d.options = f.value.split(',').map((x) => x.trim()).filter(Boolean);
    else if (field === 'type') {
      d.type = f.value;
      drawVars();
    } else if (field === 'label') d.label = f.value;
    else if (field === 'default') d.default = f.value;
    dirty = true;
    scheduleCheck();
  });
  el('cfgEdSave')?.addEventListener('click', () => void save());
  el('cfgEdDelete')?.addEventListener('click', () => void remove());
  el('cfgEdClose')?.addEventListener('click', () => void closeEditor());

  document.addEventListener('mikrodash:pagechange', (e) => {
    if ((e as CustomEvent).detail !== 'config-management') {
      closeDrawer();
      return;
    }
    if (!visible()) return;
    show(tab);
    void load().then(async () => {
      await loadRouters();
      drawDeploy();
    });
    socket.emit('cfgdeploy:watch', {});
  });

  // ── The Deploy tab ───────────────────────────────────────────────────────

  const labelOf = (id: string): string => dep.routers.find((r) => r.id === id)?.label ?? id;

  async function openDeploy(id: string): Promise<void> {
    show('deploy');
    await loadRouters();
    await pickTemplate(id);
  }

  async function loadRouters(): Promise<void> {
    if (dep.routers.length) return;
    try {
      const r = await fetch('/api/routers', { credentials: 'same-origin' });
      const b = (await r.json()) as { routers?: { id: string; label?: string; host?: string;
        disabled?: boolean; siteIds?: string[]; model?: string }[] };
      const live = (b.routers ?? []).filter((x) => !x.disabled);
      dep.routers = live.map((x) => ({ id: x.id, label: x.label || x.host || x.id, host: x.host,
        model: x.model, siteIds: x.siteIds ?? [] }));
      // WHICH SITES EACH ROUTER IS IN, so the picker can say which linked site
      // pulls a router in rather than leaving a locked checkbox unexplained.
      cpRouterSites = {};
      for (const x of live) cpRouterSites[x.id] = x.siteIds ?? [];
      // AND THE SITE NAMES, for the pickers' site search.
      if (!cpAllSites.length) {
        const sr = await fetch('/api/sites', { credentials: 'same-origin' });
        cpAllSites = ((await sr.json()) as { sites?: { id: string; name: string }[] }).sites ?? [];
      }
    } catch {
      dep.routers = [];
      cpRouterSites = {};
    }
  }

  async function pickTemplate(id: string): Promise<void> {
    dep.tplId = id;
    dep.previews = {};
    dep.acked.clear();
    dep.defs = [];
    if (id) {
      try {
        const tpl = await fetchTemplate(id);
        dep.defs = varsOf(tpl.variables);
        dep.kind = tpl.kind;
        dep.secrets = {};
        for (const d of dep.defs) if (d.type === 'secret') dep.secrets[d.name] = newSecret();
      } catch (e) {
        showWhy(e instanceof Error ? e.message : t('pages.config.templateNotRead'));
      }
    }
    drawDeploy();
  }

  /**
   * The Deploy tab's router picker (`device-picker.ts`), in ORDERED mode: the
   * first router picked is the canary and goes first; the rest wait for the
   * operator's OK. Sites are a shortcut that adds their routers as they are now.
   */
  let depPicker: Picker | null = null;
  function depPickerFor(): Picker | null {
    if (depPicker) return depPicker;
    const host = el('cfgDepRouters');
    if (!host) return null;
    depPicker = mountPicker(host, {
      items: () => dep.routers,
      sites: () => cpAllSites,
      siteMode: 'shortcut',
      ordered: true,
      placeholder: () => t('pages.config.searchRoutersSites'),
      emptyText: () => t('pages.config.noRoutersPickedThe'),
      onChange: () => {
        dep.picked = depPicker!.get().items;
        invalidate();
        drawDeploy();
      },
    });
    return depPicker;
  }

  function drawDeploy(): void {
    const sel = el('cfgDepTpl') as HTMLSelectElement | null;
    if (sel) {
      sel.innerHTML = '<option value="">' + esc(t('pages.config.chooseATemplate')) + '</option>' + lib.map((tp) => '<option value="' + esc(tp.id) + '"' +
        (tp.id === dep.tplId ? ' selected' : '') + '>' + esc(tplName(tp)) + (tp.canned ? '' : ' (' + esc(t('pages.config.customLower')) + ')') + '</option>').join('');
    }
    const tpl = lib.find((x) => x.id === dep.tplId);
    const meta = el('cfgDepTplMeta');
    if (meta) {
      meta.textContent = !tpl ? '' : (tpl.kind === 'full-export' ? t('pages.config.depFull') + ' '
        : t('pages.config.depAdd') + ' ') +
        (tpl.lockClass ? t('pages.config.depLock') : '');
    }
    // THE SHARED PICKER, kept in step with `dep.picked`: something other than
    // the picker (a template change, Re-apply from Drift) may have set it.
    const dp = depPickerFor();
    if (dp) {
      const now = dp.get().items;
      if (now.length !== dep.picked.length || now.some((id, i) => id !== dep.picked[i])) dp.set({ items: dep.picked });
      else dp.refresh();
    }
    const picked = dep.picked.map((id) => ({ id, label: labelOf(id) }));
    const values = el('cfgDepValues');
    for (const id of dep.picked) {
      const v = (dep.values[id] ??= { ...defaultsFor() });
      for (const [k, secret] of Object.entries(dep.secrets)) if (!v[k]) v[k] = secret;
    }
    if (values) values.innerHTML = valuesGrid(dep.defs, picked, dep.values, dep.reveal, dep.tplId);
    const save = el('cfgDepSaveDefaults') as HTMLButtonElement | null;
    if (save) save.disabled = !dep.defs.length || !dep.picked.length;
    drawPreviews();
  }

  function drawPreviews(): void {
    const box = el('cfgDepPreviews');
    if (box) {
      box.innerHTML = dep.picked.filter((id) => dep.previews[id])
        .map((id) => previewCard(labelOf(id), dep.previews[id] as RouterPreview, dep.acked)).join('');
    }
    const canary = dep.picked[0];
    const confirm = el('cfgDepConfirm') as HTMLInputElement | null;
    if (confirm) confirm.placeholder = canary ? t('pages.config.typeToDeploy', { name: labelOf(canary) }) : t('pages.config.pickRoutersPh');
    showWhy(dep.tplId ? readyToStart(dep.picked, dep.previews, dep.acked) : t('pages.config.chooseATemplate'));
  }

  function showWhy(msg: string): void {
    const why = el('cfgDepWhy');
    if (why) why.textContent = msg;
    const go = el('cfgDepStart') as HTMLButtonElement | null;
    if (go) go.disabled = !!msg;
  }

  function invalidate(): void {
    dep.previews = {};
    dep.acked.clear();
    drawPreviews();
  }

  // The button's second wording is set from code, so a language change has to know which one it wears.
  let previewedOnce = false;

  async function previewAll(): Promise<void> {
    if (!dep.tplId || !dep.picked.length) return;
    const btn = el('cfgDepPreview') as HTMLButtonElement | null;
    if (btn) { btn.disabled = true; btn.textContent = t('pages.config.readingEachRouter'); }
    dep.previews = {};
    dep.acked.clear();
    await Promise.all(dep.picked.map(async (rid) => {
      try {
        const r = await api<PreviewReply>('templates/' + encodeURIComponent(dep.tplId) + '/preview',
          json({ routerId: rid, values: dep.values[rid] ?? defaultsFor() }));
        const p = r.prepared ?? r.reset;
        dep.previews[rid] = { routerId: rid, hash: p?.hash, findings: p?.findings ?? [], target: r.target,
          lockClass: r.lockClass, rendered: r.prepared ? r.prepared.rendered
            : '# Phase A, the bootstrap after the reset\n' + (r.reset?.bootstrap ?? []).join('\n') +
              '\n\n# Phase B, imported once MikroDash is back\n' + (r.reset?.rest ?? '') };
      } catch (e) {
        dep.previews[rid] = { routerId: rid, error: e instanceof Error ? e.message : t('pages.config.thePreviewFailed') };
      }
    }));
    previewedOnce = true;
    if (btn) { btn.disabled = false; btn.textContent = t('pages.config.previewAgain'); }
    drawPreviews();
  }

  function defaultsFor(): Record<string, string> {
    const out: Record<string, string> = { ...dep.secrets };
    for (const d of dep.defs) if (d.default && d.type !== 'secret') out[d.name] = d.default;
    return out;
  }

  /** Saves the settings as they stand for the first router picked as the
   *  template's defaults. A canned template cannot change, so they go into a
   *  new custom copy of it, which the Deploy tab then carries on with. */
  async function saveDefaults(): Promise<void> {
    const why = el('cfgDepSaveWhy');
    const say = (m: string, ok = false): void => {
      if (why) { why.textContent = m; why.classList.toggle('is-ok', ok); }
    };
    const rid = dep.picked[0];
    if (!dep.tplId || !rid) return;
    const tpl = lib.find((x) => x.id === dep.tplId);
    let id = dep.tplId;
    try {
      if (tpl?.canned) {
        if (!(await confirmAction({ title: t('pages.config.saveInACustom'),
          message: t('pages.config.cannedTemplatesCannotBe'),
          subject: tpl.name, confirmLabel: t('pages.config.saveCopy') }))) return;
        id = (await api<{ id: string }>('templates/' + encodeURIComponent(id) + '/clone', { method: 'POST' })).id;
      }
      const d = await fetchTemplate(id);
      await api('templates/' + encodeURIComponent(id), { ...json({ name: d.name, description: d.description,
        body: d.body, variables: defaultsFromValues(dep.defs, dep.values[rid] ?? defaultsFor()),
        revision: d.revision }), method: 'PUT' });
      await load();
      if (id !== dep.tplId) await pickTemplate(id);
      say(id === dep.tplId && !tpl?.canned ? t('pages.config.savedDefaults')
        : t('pages.config.savedCopy', { name: d.name }), true);
    } catch (e) {
      say(e instanceof Error ? e.message : t('pages.config.theDefaultsWereNot'));
    }
  }


  function start(): void {
    const why = readyToStart(dep.picked, dep.previews, dep.acked);
    if (why) { showWhy(why); return; }
    socket.emit('cfgdeploy:start', {
      templateId: dep.tplId,
      confirm: (el('cfgDepConfirm') as HTMLInputElement | null)?.value ?? '',
      targets: dep.picked.map((rid) => {
        const p = dep.previews[rid] as RouterPreview;
        return { routerId: rid, values: dep.values[rid] ?? defaultsFor(), hash: p.hash, expect: p.target, override: '',
          acked: (p.findings ?? []).filter((f) => f.level === 'ack').map(findingKey) };
      }),
    });
  }

  function drawRun(): void {
    const box = el('cfgRollout');
    if (box) box.innerHTML = run ? rolloutView(run) : '';
    const live = !!run && ['canary', 'awaiting-canary', 'rolling'].includes(run.state);
    const setup = el('cfgDep');
    if (setup) setup.hidden = live;
  }

  socket.on('cfgdeploy:state', (p) => {
    if (p.state === 'refused') {
      showWhy(p.error);
      return;
    }
    run = p.runId ? p : null;
    if (visible()) drawRun();
  });

  el('cfgDepTpl')?.addEventListener('change', (e) => void pickTemplate((e.target as HTMLSelectElement).value));
  el('cfgDepValues')?.addEventListener('input', (e) => {
    const f = e.target as HTMLInputElement;
    const rid = f.getAttribute('data-dep-val');
    const name = f.getAttribute('data-dep-var');
    const allName = f.getAttribute('data-dep-all-var');
    if (allName) {
      for (const id of dep.picked) (dep.values[id] ??= { ...defaultsFor() })[allName] = f.value;
      document.querySelectorAll<HTMLInputElement>('[data-dep-var="' + allName + '"]').forEach((x) => { x.value = f.value; });
    } else if (rid && name) {
      (dep.values[rid] ??= { ...defaultsFor() })[name] = f.value;
    }
    invalidate();
  });
  el('cfgDepValues')?.addEventListener('change', (e) => {
    if (!(e.target as HTMLElement).hasAttribute('data-dep-reveal')) return;
    dep.reveal = (e.target as HTMLInputElement).checked;
    drawDeploy();
  });
  el('cfgDepSaveDefaults')?.addEventListener('click', () => void saveDefaults());
  el('cfgDepPreview')?.addEventListener('click', () => void previewAll());
  el('cfgDepPreviews')?.addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement;
    const rid = box.getAttribute('data-dep-ack');
    const key = box.getAttribute('data-key');
    if (!rid || !key) return;
    if (box.checked) dep.acked.add(rid + '|' + key);
    else dep.acked.delete(rid + '|' + key);
    drawPreviews();
  });
  el('cfgDepStart')?.addEventListener('click', start);
  el('cfgRollout')?.addEventListener('click', (e) => {
    const tgt = e.target as HTMLElement;
    if (tgt.closest('#cfgDepCancel')) {
      void confirmAction({ title: t('pages.config.stopTheDeploy'),
        message: t('pages.config.stopTheDeployBefore'),
        confirmLabel: t('pages.config.stop'), danger: true }).then((yes) => { if (yes) socket.emit('cfgdeploy:cancel', {}); });
    } else if (tgt.closest('#cfgDepContinue')) {
      socket.emit('cfgdeploy:continue', { confirm: (el('cfgDepCount') as HTMLInputElement | null)?.value ?? '' });
    }
  });

  // ── History ──────────────────────────────────────────────────────────────

  let runs: SortableRun[] = [];
  const histSort: SortState = { col: 'createdAt', dir: 'desc' };
  let openRun = '';
  let openDetail: RunDetail | null = null;

  async function loadHistory(): Promise<void> {
    try {
      runs = (await api<{ runs: RunRow[] }>('runs')).runs.map(sortable);
    } catch {
      runs = [];
    }
    drawHistory();
  }

  function drawHistory(): void {
    if (!visible()) return;
    renderSortHeader('cfgHistHead', HISTORY_COLS, histSort, drawHistory);
    const body = el('cfgHistBody');
    if (body) body.innerHTML = historyRows(sortRows(runs, histSort.col, histSort.dir), openRun, openDetail);
    const empty = el('cfgHistEmpty');
    if (empty) empty.hidden = runs.length > 0;
  }

  async function toggleRun(id: string): Promise<void> {
    openRun = openRun === id ? '' : id;
    openDetail = null;
    drawHistory();
    if (!openRun) return;
    try {
      const d = await api<RunDetail>('runs/' + encodeURIComponent(id));
      if (openRun === id) openDetail = d;
    } catch {
      if (openRun === id) openRun = '';
    }
    drawHistory();
  }

  el('cfgHistBody')?.addEventListener('click', (e) => {
    const tr = (e.target as HTMLElement).closest('tr[data-run]');
    const id = tr?.getAttribute('data-run');
    if (id) void toggleRun(id);
  });
  el('cfgHistRefresh')?.addEventListener('click', () => void loadHistory());

  // ── Drift ────────────────────────────────────────────────────────────────

  let drift: DriftRow[] = [];
  const driftSort: SortState = { col: 'templateName', dir: 'asc' };
  const checks: Record<string, DriftCheck> = {};
  let openDrift = '';

  async function loadDrift(): Promise<void> {
    try {
      drift = (await api<{ baselines: DriftRow[] }>('drift')).baselines;
    } catch {
      drift = [];
    }
    drawDrift();
  }

  function drawDrift(): void {
    if (!visible()) return;
    renderSortHeader('cfgDriftHead', DRIFT_COLS, driftSort, drawDrift);
    const body = el('cfgDriftBody');
    if (body) body.innerHTML = driftRows(sortRows(drift, driftSort.col, driftSort.dir), checks, openDrift);
    const empty = el('cfgDriftEmpty');
    if (empty) empty.hidden = drift.length > 0;
  }

  interface CheckReply {
    drifted: boolean; fingerprint: string; checkedAt: number;
    diff: { hunks: Hunk[]; truncated: boolean };
  }

  async function checkDrift(row: DriftRow): Promise<void> {
    const key = driftKey(row);
    checks[key] = { state: 'checking' };
    drawDrift();
    try {
      const r = await api<CheckReply>('drift/check', json({ templateId: row.templateId, routerId: row.routerId }));
      checks[key] = { state: 'done', drifted: r.drifted, fingerprint: r.fingerprint, checkedAt: r.checkedAt,
        hunks: r.diff.hunks, truncated: r.diff.truncated };
      if (r.drifted) openDrift = key;
    } catch (e) {
      checks[key] = { state: 'error', message: e instanceof Error ? e.message : t('pages.config.theCheckFailed') };
    }
    drawDrift();
  }

  async function acceptDrift(row: DriftRow): Promise<void> {
    const key = driftKey(row);
    const c = checks[key];
    if (c?.state !== 'done') return;
    if (!(await confirmAction({ title: t('pages.config.acceptTheDrift'),
      message: t('pages.config.acceptDrift', { router: row.routerLabel, template: row.templateName }), confirmLabel: t('pages.config.accept') }))) return;
    try {
      await api('drift/accept', json({ templateId: row.templateId, routerId: row.routerId, fingerprint: c.fingerprint }));
      checks[key] = { ...c, drifted: false, hunks: [] };
      openDrift = '';
      await loadDrift();
    } catch (e) {
      checks[key] = { state: 'error', message: e instanceof Error ? e.message : t('pages.config.theBaselineWasNot'), accept: true };
      drawDrift();
    }
  }

  async function reapply(row: DriftRow): Promise<void> {
    await openDeploy(row.templateId);
    dep.picked = dep.routers.some((r) => r.id === row.routerId) ? [row.routerId] : [];
    invalidate();
    drawDeploy();
  }

  el('cfgDriftBody')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-drift-act]');
    const key = btn?.closest('[data-drift]')?.getAttribute('data-drift');
    const row = drift.find((r) => driftKey(r) === key);
    if (!btn || !row || !key) return;
    const act = btn.getAttribute('data-drift-act');
    if (act === 'check') void checkDrift(row);
    else if (act === 'diff') {
      openDrift = openDrift === key ? '' : key;
      drawDrift();
    } else if (act === 'accept') void acceptDrift(row);
    else if (act === 'reapply') void reapply(row);
  });
  el('cfgDriftRefresh')?.addEventListener('click', () => void loadDrift());

  // The pinned-login sentence carries markup, so it is built here rather than in the page.
  function fillPinnedNote(): void {
    const n = el('cpPinnedNote');
    if (!n) return;
    const m = marks({ name: '<strong>' + esc(t('pages.config.mikrodashLogin')) + '</strong>' });
    n.innerHTML = m.html(t('pages.config.pinnedNote', m.vars));
  }
  fillPinnedNote();

  // Everything below is drawn from code, so a language change redraws it from the data already held.
  onLangChange(() => {
    fillPinnedNote();
    if (!visible()) return;
    drawLibrary();
    if (draft) { drawEditor(); scheduleCheck(0); }
    drawDeploy();
    drawRun();
    const pv = el('cfgDepPreview');
    if (pv && previewedOnce) pv.textContent = t('pages.config.previewAgain');
    drawHistory();
    drawDrift();
    drawProfiles(cps, cpLinks, pinnedLogin);
    cpDrawApply();
  });
}
