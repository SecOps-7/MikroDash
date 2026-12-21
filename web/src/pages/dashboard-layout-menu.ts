// The Dashboard's Layout dialog (#181): what this device is showing and why,
// and what can be done about it.
//
// Everybody: Reset this device (drop their own arrangement for it) and Save as
// my default. People who may manage a device (`mayManage` from the server):
// save what is on screen as a new named layout, optionally used on this
// device, update the device's named layout with it, and rename or delete
// layouts. The server decides every one of those again; the buttons only
// spare a refusal.
//
// Built from the shared modal classes, like confirm.ts, and closed by Escape,
// the close glyph or a click outside.

import { esc } from '../dom';
import { askText, confirmAction, notice } from '../confirm';
import { t } from '../i18n';
import type { GridCard } from '../gen/grid-tables';
import type { LayoutOrigin } from './dashboard-grid-store';

export interface LayoutDialogCtx {
  routerId: string;
  origin: LayoutOrigin;
  cards: () => readonly GridCard[];
  refresh: () => Promise<void>;
}

interface Named { id: number; name: string; devices: number }

function send(method: string, url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** What the dashboard is showing, in a sentence. */
export function originText(o: LayoutOrigin): string {
  switch (o.source) {
    case 'own': return t('dashLayout.showingOwn');
    case 'assigned': return t('dashLayout.showingAssigned', { name: o.layout?.name ?? '' });
    case 'default': return t('dashLayout.showingDefault');
    case 'shared': return t('dashLayout.showingShared');
    default: return t('dashLayout.showingBuiltin');
  }
}

async function failed(r: Response): Promise<void> {
  await notice(t('dashLayout.title'),
    r.status === 409 ? t('dashLayout.nameTaken')
      : r.status === 403 ? t('dashLayout.notAllowed') : t('dashLayout.failed'));
}

let openBg: HTMLElement | null = null;

export async function openLayoutDialog(ctx: LayoutDialogCtx): Promise<void> {
  let named: Named[] = [];
  let mayManage = false;
  try {
    const r = await fetch('/api/dashboard-layouts', { credentials: 'same-origin' });
    if (r.ok) {
      const d = await r.json();
      named = Array.isArray(d.layouts) ? d.layouts : [];
      mayManage = d.mayManage === true;
    }
  } catch { /* the dialog still offers what needs no library */ }

  if (openBg) openBg.remove();
  const bg = document.createElement('div');
  openBg = bg;
  bg.className = 'rtr-modal-bg open';
  const o = ctx.origin;
  const btn = (act: string, label: string, cls = 'sbtn-outline', data = ''): string =>
    '<button type="button" class="sbtn ' + cls + ' is-sm" data-act="' + act + '"' + data + '>' + esc(label) + '</button>';

  let body = '<p class="confirm-msg">' + esc(originText(o)) + '</p>';
  if (o.source === 'own' && o.layout) {
    body += '<p class="ff-help">' + esc(t('dashLayout.ownHidesAssigned', { name: o.layout.name })) + '</p>';
  }
  body += '<div class="dash-layout-actions">';
  if (o.source === 'own') body += btn('reset', t('dashLayout.reset'));
  body += btn('default', t('dashLayout.saveDefault'));
  if (mayManage) {
    body += btn('new', t('dashLayout.saveNew'));
    if (o.layout) body += btn('update', t('dashLayout.update', { name: o.layout.name }));
  }
  body += '</div>';
  if (mayManage && named.length) {
    body += '<h4 class="dash-layout-sub">' + esc(t('dashLayout.named')) + '</h4><ul class="dash-layout-list">';
    for (const l of named) {
      const data = ' data-id="' + l.id + '"';
      body += '<li><span class="dash-layout-name">' + esc(l.name) + '</span>' +
        '<span class="card-badge">' + esc(t('dashLayout.devices', { count: l.devices })) + '</span>' +
        btn('rename', t('dashLayout.rename'), 'sbtn-outline', data) +
        btn('delete', t('dashLayout.delete'), 'sbtn-danger', data) + '</li>';
    }
    body += '</ul>';
  }

  bg.innerHTML =
    '<div class="rtr-modal pmodal" role="dialog" aria-modal="true" aria-label="' + esc(t('dashLayout.title')) + '">' +
      '<div class="rtr-modal-hdr"><span class="rtr-modal-title">' + esc(t('dashLayout.title')) + '</span>' +
        '<button class="rtr-modal-close" type="button" data-act="close" aria-label="' + esc(t('common.close')) + '">&#10005;</button></div>' +
      '<div class="rtr-modal-body">' + body + '</div>' +
      '<div class="rtr-modal-footer">' +
        '<button type="button" class="sbtn sbtn-primary" data-act="close">' + esc(t('common.done')) + '</button>' +
      '</div>' +
    '</div>';

  const close = (): void => {
    document.removeEventListener('keydown', onKey, true);
    bg.remove();
    if (openBg === bg) openBg = null;
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  // Every action ends by asking the server what the device shows now, so the
  // page and the next dialog agree with it.
  const after = async (r: Response): Promise<void> => {
    if (!r.ok) { await failed(r); return; }
    await ctx.refresh();
  };

  bg.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target === bg) { close(); return; }
    const b = target?.closest?.('[data-act]') as HTMLElement | null;
    if (!b) return;
    const act = b.dataset.act || '';
    const id = Number(b.dataset.id || 0);
    close();
    void run(act, id);
  });

  async function run(act: string, id: number): Promise<void> {
    const cards = ctx.cards();
    switch (act) {
      case 'reset':
        await after(await send('DELETE', '/api/dashboard-layout?routerId=' + encodeURIComponent(ctx.routerId)));
        return;
      case 'default':
        await after(await send('PUT', '/api/dashboard-layout/default', { cards }));
        return;
      case 'new': {
        const name = await askText({
          title: t('dashLayout.saveNew'), message: t('dashLayout.saveNewMsg'),
          label: t('dashLayout.name'), confirmLabel: t('common.save'),
        });
        if (name === null || !name.trim()) return;
        const r = await send('POST', '/api/dashboard-layouts', { name, cards });
        if (!r.ok) { await failed(r); return; }
        const made = await r.json();
        if (ctx.routerId && await confirmAction({
          title: t('dashLayout.assignTitle'), message: t('dashLayout.assignMsg'),
          subject: name.trim(), confirmLabel: t('dashLayout.assign'),
        })) {
          await after(await send('PUT', '/api/routers/' + encodeURIComponent(ctx.routerId), { dashboardLayout: made.id }));
        }
        return;
      }
      case 'update':
        if (!ctx.origin.layout) return;
        if (!await confirmAction({
          title: t('dashLayout.update', { name: ctx.origin.layout.name }), message: t('dashLayout.updateMsg'),
          subject: ctx.origin.layout.name, confirmLabel: t('dashLayout.updateConfirm'),
        })) return;
        await after(await send('PUT', '/api/dashboard-layouts/' + ctx.origin.layout.id, { cards }));
        return;
      case 'rename': {
        const cur = named.find((l) => l.id === id);
        const name = await askText({
          title: t('dashLayout.rename'), message: t('dashLayout.renameMsg'),
          label: t('dashLayout.name'), value: cur?.name ?? '', confirmLabel: t('common.save'),
        });
        if (name === null || !name.trim()) return;
        await after(await send('PUT', '/api/dashboard-layouts/' + id, { name }));
        return;
      }
      case 'delete': {
        const cur = named.find((l) => l.id === id);
        if (!await confirmAction({
          title: t('dashLayout.delete'),
          message: t('dashLayout.deleteMsg', { count: cur?.devices ?? 0 }),
          subject: cur?.name, confirmLabel: t('dashLayout.delete'), danger: true,
        })) return;
        await after(await send('DELETE', '/api/dashboard-layouts/' + id));
        return;
      }
    }
  }

  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(bg);
  (bg.querySelector('[data-act="close"].sbtn') as HTMLElement | null)?.focus();
}
