// The Containers page's Apps tab (2026-09-19): RouterOS's app store, with one
// click to install. A hand-built panel on the generated Containers area,
// registered with area.ts (registerAreaPanel).
//
// ── WHAT HAPPENS WHEN ───────────────────────────────────────────────────────
//
// Showing the tab asks for the store (`apps:list`). Install, Start, Stop,
// Restart and Remove send `apps:do`; the server runs it and, for anything that
// brings an app up, follows it with `apps:progress` until it runs or fails, and
// the card shows each status as it comes. When a change is done the store is
// asked for again. Remove first opens a dialog that stays disarmed until the
// app's name is typed: it deletes the app's data. A store from the router just
// left is dropped.
//
// Who may change anything is the server's to say (`mayManage`: a global admin
// with write on Containers); without it the cards show what is installed and
// how to open it, and no buttons.

import { copyText, el, esc, marks } from '../dom';
import type { Socket } from '../socket';
import type { AppsPayload } from '../gen/payloads';
import { fieldHtml } from '../form';
import { onLangChange, t } from '../i18n';
import { registerAreaPanel } from './area';
import {
  appCard, drawer, matches, categories, categoryLabel, order, type Pending, type View,
} from './containers-apps-cards';

const REFUSED: Record<string, () => string> = {
  denied: () => t('pages.containers.refusedDenied'),
  unavailable: () => t('pages.containers.refusedUnavailable'),
  notfound: () => t('pages.containers.refusedNotFound'),
  timeout: () => t('pages.containers.refusedTimeout'),
};

export function initContainersApps(socket: Socket): void {
  let host: HTMLElement | null = null;
  let store: AppsPayload | null = null;
  let routerId = '';
  const view: View = { q: '', cat: '', show: 'all' };
  const pending: Record<string, Pending> = {};
  let open = '';        // the app in the drawer
  let removing = '';    // the app in the remove dialog

  function markup(): string {
    return '<div class="apps">' +
      '<div class="apps-hero" id="appsHero"></div>' +
      '<div class="apps-toolbar">' +
      '<div class="apps-search"><input type="search" class="sform-input sform-sm" id="appsQ" placeholder="' + esc(t('pages.containers.searchApps')) + '" autocomplete="off" spellcheck="false"></div>' +
      '<div class="apps-seg" id="appsSeg"></div>' +
      '</div>' +
      '<div class="apps-cats" id="appsCats"></div>' +
      '<div class="apps-grid" id="appsGrid"><div class="empty-state">' + esc(t('pages.containers.loadingStore')) + '</div></div>' +
      '<aside class="apps-drawer" id="appsDrawer" hidden></aside>' +
      '<div class="apps-modal" id="appsModal" hidden></div>' +
      '</div>';
  }

  function layout(h: HTMLElement): void {
    h.innerHTML = markup();
  }

  function hero(): string {
    const s = store;
    if (!s) return '';
    if (s.code) return '<div class="apps-notice is-bad">' + esc(REFUSED[s.code]?.() || s.message || t('pages.containers.storeUnreadable')) + '</div>';
    if (!s.supported) {
      return '<div class="apps-notice">' + esc(s.reason || t('pages.containers.noStore')) + '</div>';
    }
    const installed = s.apps.filter((a) => a.state !== 'available').length;
    const running = s.apps.filter((a) => a.state === 'running').length;
    const stats = '<div class="apps-stats">' +
      '<div><b>' + s.apps.length + '</b><span>' + esc(t('pages.containers.inStore')) + '</span></div>' +
      '<div><b>' + installed + '</b><span>' + esc(t('pages.containers.installedLower')) + '</span></div>' +
      '<div><b>' + running + '</b><span>' + esc(t('pages.containers.runningLower')) + '</span></div></div>';
    if (s.ready) {
      const m = marks({ disk: '<b>' + esc(s.disk) + '</b>', bridge: s.lanBridge ? '<b>' + esc(s.lanBridge) + '</b>' : '' });
      return '<div class="apps-hero-card"><div class="apps-hero-text"><h4>' + esc(t('pages.containers.appStore')) + '</h4>' +
        '<p>' + esc(t('pages.containers.heroIntro')) + ' ' +
        m.html(s.lanBridge ? t('pages.containers.heroStoredBridge', m.vars) : t('pages.containers.heroStored', m.vars)) + ' ' +
        esc(s.httpsLinks ? t('pages.containers.httpsLinks') : t('pages.containers.httpLinks')) +
        '</p></div>' + stats + '</div>';
    }
    // NOT SET UP: the disk (and bridge) apps live on.
    const disks = s.disks.map((d) => '<option value="' + esc(d.slot) + '">' + esc(d.slot + ' · ' + d.fs) + '</option>').join('');
    const bridges = '<option value="">' + esc(t('pages.containers.noBridge')) + '</option>' +
      s.bridges.map((b) => '<option value="' + esc(b) + '"' + (b === s.lanBridge ? ' selected' : '') + '>' + esc(b) + '</option>').join('');
    const body = !s.mayManage
      ? '<p>' + esc(t('pages.containers.needAdmin')) + '</p>'
      : !s.disks.length
        ? '<p>' + esc(t('pages.containers.needDisk')) + '</p>'
        : '<div class="apps-setup-form ff-inline">' +
          fieldHtml({ id: 'appsDisk', label: t('pages.containers.storeAppsOn') }, '<select class="sform-input" id="appsDisk">' + disks + '</select>') +
          fieldHtml({ id: 'appsBridge', label: t('pages.containers.lanBridge') }, '<select class="sform-input" id="appsBridge">' + bridges + '</select>') +
          '<button type="button" class="sbtn sbtn-primary" data-apps-setup>' + esc(t('pages.containers.setUpApps')) + '</button></div>';
    return '<div class="apps-hero-card is-setup"><div class="apps-hero-text"><h4>' + esc(t('pages.containers.setUpStore')) + '</h4>' +
      '<p>' + esc(t('pages.containers.chooseStorage')) + '</p>' +
      body + '</div>' + stats + '</div>';
  }

  function draw(): void {
    if (!host) return;
    if (!store) {
      // Waiting for the store: nothing of the last router's is left on screen.
      for (const id of ['appsHero', 'appsSeg', 'appsCats']) {
        const e = el(id);
        if (e) e.innerHTML = '';
      }
      const g = el('appsGrid');
      if (g) g.innerHTML = '<div class="empty-state">' + esc(t('pages.containers.loadingStore')) + '</div>';
      drawDrawer();
      drawModal();
      return;
    }
    const heroEl = el('appsHero');
    if (heroEl) heroEl.innerHTML = hero();
    const ok = !store.code && store.supported;
    const seg = el('appsSeg');
    if (seg) {
      const segLabel = { all: t('common.all'), installed: t('pages.containers.installed'), running: t('pages.containers.running') };
      seg.innerHTML = ok ? (['all', 'installed', 'running'] as const).map((s) =>
        '<button type="button" class="apps-seg-btn' + (view.show === s ? ' active' : '') + '" data-show="' + s + '">' +
        esc(segLabel[s]) + '</button>').join('') : '';
    }
    const cats = el('appsCats');
    if (cats) {
      cats.innerHTML = ok ? '<button type="button" class="chip' + (view.cat === '' ? ' is-on' : '') + '" data-cat="">' + esc(t('common.all')) + ' <span class="chip-n">' +
        store.apps.length + '</span></button>' + categories(store.apps).map(([c, n]) =>
        '<button type="button" class="chip' + (view.cat === c ? ' is-on' : '') + '" data-cat="' + esc(c) + '">' +
        esc(categoryLabel(c)) + ' <span class="chip-n">' + n + '</span></button>').join('') : '';
    }
    const grid = el('appsGrid');
    if (grid) {
      const may = store.mayManage && store.ready;
      const shown = ok ? order(store.apps).filter((a) => matches(a, view)) : [];
      grid.innerHTML = !ok ? '' : shown.length
        ? shown.map((a) => appCard(a, may, pending[a.name])).join('')
        : '<div class="empty-state">' + esc(t('pages.containers.noMatch')) + '</div>';
    }
    drawDrawer();
  }

  function drawDrawer(): void {
    const d = el('appsDrawer');
    if (!d) return;
    const a = open && store ? store.apps.find((x) => x.name === open) : undefined;
    if (!a || !store) {
      d.hidden = true;
      return;
    }
    d.innerHTML = drawer(a, store.mayManage && store.ready, pending[a.name]);
    d.hidden = false;
  }

  function drawModal(): void {
    const m = el('appsModal');
    if (!m) return;
    if (!removing) {
      m.hidden = true;
      return;
    }
    const warn = marks({ bold: '<b>' + esc(t('pages.containers.deleteDataBold')) + '</b>' });
    const confirmHelp = marks({ name: '<code>' + esc(removing) + '</code>' });
    m.innerHTML = '<div class="apps-modal-card" role="dialog" aria-modal="true">' +
      '<h4>' + esc(t('pages.containers.removeTitle', { name: removing })) + '</h4>' +
      '<p>' + warn.html(t('pages.containers.removeWarning', warn.vars)) + '</p>' +
      // Hand-written rather than fieldHtml(): the help line carries the name as
      // <code>, which fieldHtml would escape. It is the help, not the label,
      // because a label is uppercase and the name must be typed as written.
      '<div class="ff-grid ff-one"><div class="ff"><label class="sform-label" for="appsConfirm">' + esc(t('pages.containers.appName')) + '</label>' +
      '<input type="text" class="sform-input" id="appsConfirm" autocomplete="off" spellcheck="false">' +
      '<div class="ff-help">' + confirmHelp.html(t('pages.containers.typeToConfirm', confirmHelp.vars)) + '</div></div></div>' +
      '<div class="apps-modal-actions"><button type="button" class="sbtn sbtn-outline" data-apps-cancel>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="sbtn sbtn-danger" id="appsRemove" data-apps-remove disabled>' + esc(t('pages.containers.removeApp')) + '</button></div></div>';
    m.hidden = false;
    el<HTMLInputElement>('appsConfirm')?.focus?.();
  }

  function act(name: string, verb: string, confirm = ''): void {
    pending[name] = { verb, status: verb === 'install' ? t('pages.containers.startingInstall') : '', error: '' };
    draw();
    socket.emit('apps:do', { name, verb, confirm });
  }

  socket.on('apps:state', (d) => {
    if (routerId && d.routerId && d.routerId !== routerId) return;
    store = d;
    draw();
  });

  socket.on('apps:progress', (d) => {
    if (routerId && d.routerId && d.routerId !== routerId) return;
    if (!d.done) {
      pending[d.name] = { verb: d.verb, status: d.status || t('common.working'), error: '' };
      draw();
      return;
    }
    if (d.code) {
      pending[d.name] = { verb: d.verb, status: '', error: REFUSED[d.code]?.() || d.message || t('pages.containers.didNotWork') };
    } else {
      delete pending[d.name];
    }
    draw();
    socket.emit('apps:list', {});
  });

  socket.on('router:switched', (d) => {
    routerId = d.activeId;
    store = null;
    open = '';
    removing = '';
    for (const k of Object.keys(pending)) delete pending[k];
    draw();
    if (host && host.style.display !== 'none') socket.emit('apps:list', {});
  });

  function wire(h: HTMLElement): void {
    h.addEventListener('input', (e) => {
      const tgt = e.target as HTMLInputElement;
      if (tgt === el('appsQ')) {
        view.q = tgt.value;
        draw();
      } else if (tgt === el('appsConfirm')) {
        const btn = el<HTMLButtonElement>('appsRemove');
        if (btn) btn.disabled = tgt.value !== removing;
      }
    });
    h.addEventListener('click', (e) => {
      const tgt = e.target as HTMLElement;
      const doBtn = tgt.closest?.('[data-app-do]');
      if (doBtn) {
        const name = doBtn.getAttribute('data-app') || '';
        const verb = doBtn.getAttribute('data-app-do') || '';
        if (verb === 'remove') {
          removing = name;
          drawModal();
        } else {
          act(name, verb);
        }
        return;
      }
      if (tgt.closest?.('[data-apps-remove]')) {
        const typed = el<HTMLInputElement>('appsConfirm')?.value || '';
        if (typed === removing) {
          const name = removing;
          removing = '';
          drawModal();
          act(name, 'remove', typed);
        }
        return;
      }
      if (tgt.closest?.('[data-apps-cancel]') || tgt === el('appsModal')) {
        removing = '';
        drawModal();
        return;
      }
      const copy = tgt.closest?.('[data-app-copy]');
      if (copy) {
        // Same insecure-origin trap as the ZTP script's button - see copyText.
        copyText(copy.getAttribute('data-app-copy') || '', (ok) => {
          copy.textContent = ok ? t('common.copied') : t('pages.containers.copyFailed');
          setTimeout(() => { copy.textContent = t('common.copy'); }, 1500);
        });
        return;
      }
      if (tgt.closest?.('[data-app-close]')) {
        open = '';
        drawDrawer();
        return;
      }
      const cat = tgt.closest?.('[data-cat]');
      if (cat) {
        view.cat = cat.getAttribute('data-cat') || '';
        draw();
        return;
      }
      const show = tgt.closest?.('[data-show]');
      if (show) {
        view.show = (show.getAttribute('data-show') || 'all') as View['show'];
        draw();
        return;
      }
      if (tgt.closest?.('[data-apps-setup]')) {
        const disk = el<HTMLSelectElement>('appsDisk')?.value || '';
        const lanBridge = el<HTMLSelectElement>('appsBridge')?.value || '';
        socket.emit('apps:setup', { disk, lanBridge });
        return;
      }
      if (tgt.closest?.('a')) return; // Open and the project page are ordinary links
      const card = tgt.closest?.('[data-app-card]');
      if (card) {
        open = card.getAttribute('data-app-card') || '';
        drawDrawer();
      }
    });
  }

  // The tab's markup is built once, so a language change builds it again. The listeners sit
  // on the host and survive; the search text is put back.
  onLangChange(() => {
    if (!host) return;
    host.innerHTML = markup();
    const q = el<HTMLInputElement>('appsQ');
    if (q) q.value = view.q;
    draw();
  });

  registerAreaPanel('containers', 'apps', {
    show(h: HTMLElement) {
      if (host !== h) {
        host = h;
        layout(h);
        wire(h);
      }
      draw();
      socket.emit('apps:list', {});
    },
  });
}
