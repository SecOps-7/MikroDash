// Zero-touch provisioning in the browser: the Devices page's Provisioning
// section and its wizards, Settings → Provisioning, and the Dashboard's notice.
// The markup is `ztp-views.ts`; this wires it.
//
// ── ONE PAYLOAD, EVERY PAGE ─────────────────────────────────────────────────
//
// `ztp:state` goes to the `ztp` room, which the server joins only for a global
// administrator. So a viewer who is not one never receives it, and every part
// here stays hidden for them without a check of its own. The room is joined
// on every connect, not per page: membership is per connection, and a
// reconnect starts in no rooms.

import { chooseDeviceType } from './switch-form';
import { copyText, el, esc, marks } from '../dom';
import { t, onLangChange } from '../i18n';
import { confirmAction } from '../confirm';
import type { Socket } from '../socket';
import type { ZTPDeviceView, ZTPPayload } from '../gen/payloads';
import { onZtpState, setZtpState, ztpState } from '../ztp-state';
import { openWizard, type WizardStep } from '../wizard';
import { newSecret } from './config-management-deploy';
import type { VarDef } from './config-management-editor';
import * as V from './ztp-views';

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const j = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || t('pages.ztp.requestFailed', { status: r.status }));
  return j;
}
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ── what the wizards pick from ──────────────────────────────────────────────

async function loadTemplates(): Promise<V.TemplateOpt[]> {
  const r = await api<{ templates: { id: string; name: string; description: string; kind: string }[];
    canned: { id: string; name: string; description: string }[] }>('GET', '/api/config/templates');
  return [
    ...r.canned.map((c) => ({ id: 'canned:' + c.id, name: c.name, description: c.description, canned: true })),
    ...r.templates.filter((t) => t.kind === 'fragment')
      .map((t) => ({ id: t.id, name: t.name, description: t.description, canned: false })),
  ];
}

async function openTemplate(id: string): Promise<V.OpenTemplate> {
  const r = await api<{ template: { id: string; variables: string; findings: V.Finding[] } }>('GET',
    '/api/config/templates/' + encodeURIComponent(id));
  let defs: VarDef[] = [];
  try { defs = JSON.parse(r.template.variables || '[]') as VarDef[]; } catch { /* no settings */ }
  return { id, defs, findings: r.template.findings ?? [] };
}

async function loadSites(): Promise<V.SiteOpt[]> {
  try {
    const r = await api<{ sites: V.SiteOpt[] }>('GET', '/api/sites');
    return (r.sites ?? []).map((s) => ({ id: s.id, name: s.name }));
  } catch {
    return [];
  }
}

// ── the configuration step, shared by Add device and Onboard ────────────────

interface ConfigState {
  templates: V.TemplateOpt[]; chosen: string; tpl: V.OpenTemplate | null;
  values: Record<string, string>; acked: Set<string>; reveal: boolean;
  creds: V.CredOpt[]; cred: string;
}

const newConfig = (): ConfigState =>
  ({ templates: [], chosen: '', tpl: null, values: {}, acked: new Set(), reveal: false,
    creds: [], cred: '' });

/**
 * The credential profiles a device can be given, and which one is the default.
 *
 * A PENDING-DELETE PROFILE IS NOT OFFERED: its accounts are being taken off
 * routers, and provisioning a device with it would put one straight back.
 */
async function loadCreds(): Promise<V.CredOpt[]> {
  const r = await fetch('/api/credentials/profiles', { credentials: 'same-origin' });
  if (!r.ok) return [];
  const body = await r.json() as { profiles?: (V.CredOpt & { pendingDelete?: boolean })[] };
  return (body.profiles ?? []).filter((p) => !p.pendingDelete)
    .map((p) => ({ id: p.id, name: p.name, username: p.username, isDefault: p.isDefault }));
}

function configStep(c: ConfigState, label: () => string, next: string,
  leave: () => Promise<string>): WizardStep {
  return {
    title: t('pages.ztp.configuration'),
    next,
    render: () => V.configStep(c.templates, c.chosen, c.tpl, label(), c.values, c.acked, c.reveal,
      c.creds, c.cred),
    check: () => V.configProblem(c.tpl, c.chosen, c.values, c.acked),
    leave,
    bind(body, redraw, recheck) {
      body.querySelector<HTMLSelectElement>('#ztpTpl')?.addEventListener('change', (e) => {
        c.chosen = (e.target as HTMLSelectElement).value;
        c.tpl = null;
        c.values = {};
        c.acked = new Set();
        redraw();
        if (!c.chosen) return;
        const want = c.chosen;
        void openTemplate(want).then((tp) => {
          if (c.chosen !== want) return;
          c.tpl = tp;
          // Defaults filled in, and every password a fresh one, as the Deploy
          // tab fills them: a secret has no default on purpose.
          for (const d of tp.defs) c.values[d.name] = d.type === 'secret' ? newSecret() : d.default ?? '';
          redraw();
        }, () => {
          c.chosen = '';
          redraw();
        });
      });
      body.querySelector<HTMLSelectElement>('#ztpCred')?.addEventListener('change', (e) => {
        c.cred = (e.target as HTMLSelectElement).value;
      });
      body.querySelectorAll<HTMLInputElement>('[data-dep-val]').forEach((i) => i.addEventListener('input', () => {
        c.values[i.dataset.depVar ?? ''] = i.value;
        recheck();
      }));
      body.querySelector<HTMLInputElement>('[data-dep-reveal]')?.addEventListener('change', (e) => {
        c.reveal = (e.target as HTMLInputElement).checked;
        redraw();
      });
      body.querySelectorAll<HTMLInputElement>('[data-ztp-ack]').forEach((i) => i.addEventListener('change', () => {
        if (i.checked) c.acked.add(i.dataset.ztpAck ?? '');
        else c.acked.delete(i.dataset.ztpAck ?? '');
        recheck();
      }));
    },
  };
}

// ── the script, shown once ──────────────────────────────────────────────────

function scriptStep(get: () => V.ScriptResult | null, what: string): WizardStep {
  return {
    title: t('pages.ztp.script'),
    noBack: true,
    render: () => { const r = get(); return r ? V.scriptPanel(r, Date.now(), what) : ''; },
    bind(body) {
      const r = get();
      if (!r) return;
      const copy = body.querySelector<HTMLButtonElement>('[data-ztp-copy]');
      copy?.addEventListener('click', () => {
        // `copyText` falls back to a textarea when there is no async clipboard,
        // which is every insecure origin - see dom.ts. The previous version
        // used `navigator.clipboard?.writeText(...).then(...)`, whose `?.`
        // short-circuits the whole chain, so neither callback ran and the
        // button looked dead.
        copyText(r.script, (ok) => {
          copy.textContent = ok ? t('common.copied') : t('pages.ztp.selectCopy');
        });
      });
      body.querySelector('[data-ztp-download]')?.addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([r.script], { type: 'text/plain' }));
        a.download = r.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
    },
  };
}

function showScript(title: string, r: V.ScriptResult, what: string): void {
  openWizard({ title, steps: [scriptStep(() => r, what)] });
}

// ── Add device ──────────────────────────────────────────────────────────────

function openAddDevice(): void {
  const p = ztpState();
  if (!p) return;
  let mode = V.remoteBlocked(p.status) ? 'local' : 'remote';
  const form: V.DeviceForm = { label: '', serial: '', siteIds: [], days: 7, lanUrl: p.status.lanUrl || V.lanSuggestion(location.origin, location.hostname) };
  const c = newConfig();
  let sites: V.SiteOpt[] = [];
  let result: V.ScriptResult | null = null;
  void loadTemplates().then((tpls) => { c.templates = tpls; }, () => { /* the picker offers nothing but None */ });
  // THE DEFAULT IS PRE-SELECTED, so the common case needs no thought - and it
  // is a visible select, not something applied silently.
  void loadCreds().then((cs) => {
    c.creds = cs;
    c.cred = cs.find((x) => x.isDefault)?.id ?? '';
  }, () => { /* the picker offers None only */ });
  void loadSites().then((s) => { sites = s; });

  openWizard({
    title: t('pages.ztp.addADevice'),
    steps: [
      {
        title: t('pages.ztp.where'),
        render: () => V.whereStep(mode, ztpState()?.status ?? p.status),
        check: () => (mode ? '' : t('pages.ztp.chooseWhereItWill')),
        bind(body, redraw) {
          body.querySelectorAll<HTMLInputElement>('input[name="ztpMode"]').forEach((i) => i.addEventListener('change', () => {
            mode = i.value;
            redraw();
          }));
        },
      },
      deviceFormStep(form, () => mode, () => sites),
      configStep(c, () => form.label, t('pages.ztp.makeTheScript'), async () => {
        try {
          result = await api<V.ScriptResult>('POST', '/api/ztp/devices', {
            mode, label: form.label.trim(), serial: form.serial.trim(), siteIds: form.siteIds, days: form.days,
            lanUrl: mode === 'local' ? form.lanUrl.trim().replace(/\/$/, '') : '',
            templateId: c.chosen, values: c.chosen ? c.values : {}, acked: [...c.acked],
            credProfileIds: c.cred ? [c.cred] : [],
          });
          return '';
        } catch (e) {
          return errText(e);
        }
      }),
      scriptStep(() => result, t('pages.ztp.runOn', { name: form.label.trim() || t('pages.ztp.theRouter') })),
    ],
  });
}

function deviceFormStep(form: V.DeviceForm, mode: () => string, sites: () => V.SiteOpt[],
  facts?: ZTPDeviceView): WizardStep {
  return {
    title: t('pages.ztp.deviceTitle'),
    render: () => V.deviceStep(form, mode(), sites(), facts),
    check: () => V.deviceProblem(form, mode()),
    bind(body, _redraw, recheck) {
      const on = (i: HTMLInputElement | HTMLSelectElement | null, fn: (v: string) => void): void => {
        i?.addEventListener('input', () => { fn(i.value); recheck(); });
        i?.addEventListener('change', () => { fn(i.value); recheck(); });
      };
      on(body.querySelector<HTMLInputElement>('#ztpLabel'), (v) => { form.label = v; });
      on(body.querySelector<HTMLInputElement>('#ztpSerial'), (v) => { form.serial = v; });
      on(body.querySelector<HTMLInputElement>('#ztpLanUrl'), (v) => { form.lanUrl = v; });
      on(body.querySelector<HTMLSelectElement>('#ztpDays'), (v) => { form.days = Number(v) || 7; });
      body.querySelectorAll<HTMLInputElement>('[data-ztp-site]').forEach((i) => i.addEventListener('change', () => {
        const id = i.dataset.ztpSite ?? '';
        form.siteIds = i.checked ? [...form.siteIds.filter((s) => s !== id), id] : form.siteIds.filter((s) => s !== id);
      }));
      body.querySelector<HTMLInputElement>('#ztpLabel')?.focus();
    },
  };
}

// ── Onboard ─────────────────────────────────────────────────────────────────

function openOnboard(d: ZTPDeviceView): void {
  const form: V.DeviceForm = { label: d.identity || d.label || d.serial, serial: d.serial, siteIds: [], days: 7,
    lanUrl: '' };
  const c = newConfig();
  let sites: V.SiteOpt[] = [];
  void loadTemplates().then((tpls) => { c.templates = tpls; }, () => { /* None only */ });
  void loadSites().then((s) => { sites = s; });
  openWizard({
    title: t('pages.ztp.onboardADevice'),
    steps: [
      deviceFormStep(form, () => 'generic', () => sites, d),
      configStep(c, () => form.label, t('pages.ztp.onboard'), async () => {
        try {
          await api('POST', '/api/ztp/devices/' + encodeURIComponent(d.id) + '/approve', {
            label: form.label.trim(), siteIds: form.siteIds, templateId: c.chosen,
            values: c.chosen ? c.values : {}, acked: [...c.acked],
            credProfileIds: c.cred ? [c.cred] : [],
          });
          return '';
        } catch (e) {
          return errText(e);
        }
      }),
      {
        title: t('common.done'),
        noBack: true,
        render: () => {
          const m = marks({ name: '<strong>' + esc(form.label) + '</strong>' });
          return '<p class="ztp-lead">' + m.html(t('pages.ztp.onboarding', m.vars)) + '</p>' +
            '<p class="ztp-help">' + esc(c.chosen ? t('pages.ztp.doneWithTemplate') : t('pages.ztp.doneNoTemplate')) + '</p>';
        },
      },
    ],
  });
}

// ── the Devices page ────────────────────────────────────────────────────────

let message = '';

function renderSection(): void {
  const host = el('ztpSection');
  const p = ztpState();
  if (!host || !p) return;
  const html = V.sectionHtml(p, Date.now());
  host.innerHTML = (message ? '<div class="cfg-banner is-bad ztp-msg">' + esc(message) + '</div>' : '') + html;
  host.hidden = !html && !message;
  const add = el('ztpAddBtn');
  if (add) add.hidden = false;
}

async function act(action: string, d: ZTPDeviceView): Promise<void> {
  const name = d.label || d.identity || d.serial || t('pages.ztp.thisDevice2');
  const base = '/api/ztp/devices/' + encodeURIComponent(d.id);
  message = '';
  try {
    switch (action) {
      case 'onboard':
        openOnboard(d);
        return;
      case 'reject':
        if (!(await confirmAction({ title: t('pages.ztp.rejectTitle'),
          message: t('pages.ztp.rejectMessage'),
          subject: name, confirmLabel: t('pages.ztp.reject'), danger: true }))) return;
        await api('POST', base + '/reject');
        return;
      case 'retry':
        await api('POST', base + '/retry');
        return;
      case 'delete':
        if (!(await confirmAction({ title: t('pages.ztp.removeTitle'),
          message: t('pages.ztp.removeMessage') + (d.state === 'awaiting'
            ? ' ' + t('pages.ztp.scriptStops') : ''),
          subject: name, confirmLabel: t('pages.ztp.remove'), danger: true }))) return;
        await api('DELETE', base);
        return;
      case 'regenerate': {
        if (!(await confirmAction({ title: t('pages.ztp.regenTitle'),
          message: t('pages.ztp.regenMessage'),
          subject: name, confirmLabel: t('pages.ztp.regenConfirm'), danger: true }))) return;
        const r = await api<V.ScriptResult>('POST', base + '/regenerate', {});
        showScript(t('pages.ztp.newScriptFor', { name }), r, t('pages.ztp.runOn', { name }));
        return;
      }
    }
  } catch (e) {
    message = errText(e);
    renderSection();
  }
}

// ── Settings → Provisioning ─────────────────────────────────────────────────

function renderSettings(p: ZTPPayload): void {
  const s = p.status;
  const status = el('ztpStatusLine');
  if (status) status.innerHTML = V.statusLine(s);
  const inst = el('ztpInstanceId');
  if (inst) inst.textContent = s.instanceId || t('pages.ztp.instanceHint');
  const key = el('ztpPublicKey');
  if (key) key.textContent = s.publicKey || '-';
  const body = el('ztpBatchBody');
  if (body) body.innerHTML = V.batchRows(p.batches, Date.now());
  const lan = el<HTMLInputElement>('s_ztpLanUrl');
  const suggest = V.lanSuggestion(location.origin, location.hostname);
  if (lan && suggest) lan.placeholder = suggest;
}

function mountSettings(): void {
  el('ztpBatchBtn')?.addEventListener('click', () => {
    const nameIn = el<HTMLInputElement>('ztpBatchName');
    const days = Number(el<HTMLSelectElement>('ztpBatchDays')?.value) || 7;
    const name = nameIn?.value.trim() ?? '';
    const msg = el('ztpBatchMsg');
    if (msg) msg.textContent = '';
    if (!name) { if (msg) msg.textContent = t('pages.ztp.nameFirst'); return; }
    void api<V.ScriptResult>('POST', '/api/ztp/batches', { name, days }).then((r) => {
      if (nameIn) nameIn.value = '';
      showScript(t('pages.ztp.genericScript', { name }), r, t('pages.ztp.genericWhat'));
    }, (e) => { if (msg) msg.textContent = errText(e); });
  });
  el('ztpBatchBody')?.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest?.('[data-ztp-revoke]') as HTMLElement | null;
    if (!b) return;
    if (!(await confirmAction({ title: t('pages.ztp.revokeTitle'),
      message: t('pages.ztp.revokeMessage'),
      confirmLabel: t('pages.ztp.revoke'), danger: true }))) return;
    void api('POST', '/api/ztp/batches/' + encodeURIComponent(b.dataset.ztpRevoke ?? '') + '/revoke')
      .catch((err) => { const m = el('ztpBatchMsg'); if (m) m.textContent = errText(err); });
  });
}

// ── the Dashboard's notice ──────────────────────────────────────────────────

function renderNotice(p: ZTPPayload): void {
  const n = el('ztpNotice');
  if (!n) return;
  const pending = p.devices.filter((d) => d.state === 'pending').length;
  n.hidden = !pending;
  const text = el('ztpNoticeText');
  if (text) text.textContent = t('pages.ztp.noticeText', { count: pending });
}

export function mountZtp(socket: Socket): void {
  socket.on('ztp:state', (p) => setZtpState(p));
  socket.on('connect', () => socket.emit('ztp:watch', {}));
  if (socket.isOpen()) socket.emit('ztp:watch', {});

  onZtpState((p) => {
    renderSection();
    renderSettings(p);
    renderNotice(p);
  });
  // Relative times ("expires in 3 days") move while nothing else does.
  setInterval(renderSection, 60e3);
  // The device cards, the status line and the notice are drawn in code.
  onLangChange(() => {
    const p = ztpState();
    if (!p) return;
    renderSection();
    renderSettings(p);
    renderNotice(p);
  });

  // A type choice first (#142): a RouterOS router goes on to the provisioning
  // script as before, a SwOS switch to the switch form.
  el('ztpAddBtn')?.addEventListener('click', () => chooseDeviceType(openAddDevice));
  el('ztpSection')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest?.('[data-ztp-act]') as HTMLElement | null;
    const d = b && ztpState()?.devices.find((x) => x.id === b.dataset.ztpId);
    if (b && d) void act(b.dataset.ztpAct ?? '', d);
  });
  el('ztpNoticeBtn')?.addEventListener('click', () => {
    (document.querySelector('.nav-item[data-page="devices"]') as HTMLElement | null)?.click();
  });
  mountSettings();
}
