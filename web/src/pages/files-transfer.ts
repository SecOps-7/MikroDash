// The Files page's Transfer tab (2026-09-21): moving files onto the router and
// reading one back. A hand-built panel on the generated Files area, registered
// with area.ts. Uploading a text file is the File tab's own Add (the `file`
// resource), so it is not repeated here.
//
// The router downloads a URL (`files:fetch`): the server checks the address,
// names the file after it and refuses a name that would run or install
// (internal/server/files.go), so this form only collects the address and shows
// the answer. The Files tab's own poll shows the file once it has landed.
//
// Reading a file (`files:read`) returns its text, capped and with every
// credential value masked by the server; it is set as text, never markup.

import { el, esc, marks, pill } from '../dom';
import { fieldHtml } from '../form';
import { onLangChange, t } from '../i18n';
import type { Socket } from '../socket';
import { registerAreaPanel } from './area';

export function initFilesTransfer(socket: Socket): void {
  let host: HTMLElement | null = null;
  let busy = false;

  function note(text: string, ok: boolean): void {
    const n = el('filesFetchNote');
    if (!n) return;
    n.innerHTML = text ? pill(ok ? t('pages.files.done') : t('pages.files.notDownloaded'), ok ? 'ok' : 'warn') + ' ' + esc(text) : '';
  }

  function layout(h: HTMLElement): void {
    // The one sentence that carries markup: the translation keeps {{auto}} where the pattern goes.
    const m = marks({ auto: '<code>*.auto.*</code>' });
    h.innerHTML =
      '<div class="files-transfer">' +
        '<h4 class="card-title" style="font-size:.9rem;margin-bottom:.3rem">' + esc(t('pages.files.downloadsUrl')) + '</h4>' +
        '<p class="muted-note" style="margin:0 0 .6rem">' + m.html(t('pages.files.downloadsNote', m.vars)) + '</p>' +
        '<form id="filesFetchForm" class="ff-inline" autocomplete="off">' +
          fieldHtml({ id: 'filesFetchUrl', label: 'URL' },
            '<input id="filesFetchUrl" class="sform-input" type="url" required size="48" ' +
            'placeholder="https://example.com/file.txt">') +
          '<button class="sbtn sbtn-primary" type="submit" id="filesFetchBtn">' + esc(t('pages.files.downloadToRouter')) + '</button>' +
        '</form>' +
        '<div id="filesFetchNote" class="muted-note" style="margin-top:.5rem"></div>' +
        '<h4 class="card-title" style="font-size:.9rem;margin:1.2rem 0 .3rem">' + esc(t('pages.files.readTitle')) + '</h4>' +
        '<p class="muted-note" style="margin:0 0 .6rem">' + esc(t('pages.files.readNote')) + '</p>' +
        '<form id="filesReadForm" class="ff-inline" autocomplete="off">' +
          fieldHtml({ id: 'filesReadName', label: t('pages.files.file') },
            '<input id="filesReadName" class="sform-input" type="text" required size="48" ' +
            'placeholder="flash/notes.txt">') +
          '<button class="sbtn sbtn-ghost" type="submit">' + esc(t('pages.files.show')) + '</button>' +
        '</form>' +
        '<div id="filesReadNote" class="muted-note" style="margin-top:.5rem"></div>' +
        '<pre id="filesReadText" hidden style="margin-top:.5rem;max-height:60vh;overflow:auto;font-size:.72rem;' +
          'white-space:pre-wrap;word-break:break-all"></pre>' +
      '</div>';
    el<HTMLFormElement>('filesReadForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = (el<HTMLInputElement>('filesReadName')?.value || '').trim();
      if (!name) return;
      const n = el('filesReadNote');
      if (n) n.textContent = t('pages.files.reading');
      const pre = el('filesReadText');
      if (pre) { pre.textContent = ''; pre.hidden = true; }
      socket.emit('files:read', { name });
    });
    const form = el<HTMLFormElement>('filesFetchForm');
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const url = (el<HTMLInputElement>('filesFetchUrl')?.value || '').trim();
      if (!url || busy) return;
      busy = true;
      const btn = el<HTMLButtonElement>('filesFetchBtn');
      if (btn) btn.disabled = true;
      note('', true);
      const n = el('filesFetchNote');
      if (n) n.textContent = t('pages.files.downloading');
      socket.emit('files:fetch', { url });
    });
  }

  socket.on('files:fetched', (d) => {
    busy = false;
    const btn = el<HTMLButtonElement>('filesFetchBtn');
    if (btn) btn.disabled = false;
    note(d.ok ? t('pages.files.savedAs', { name: d.name }) : d.error, d.ok);
  });

  socket.on('files:content', (d) => {
    const n = el('filesReadNote');
    const pre = el('filesReadText');
    if (!n || !pre) return;
    if (d.error) {
      n.textContent = d.error;
      pre.textContent = '';
      pre.hidden = true;
      return;
    }
    n.textContent = t('pages.files.sizeBytes', { name: d.name, size: d.size }) +
      (d.masked ? t('pages.files.hidden', { count: d.masked }) : '');
    pre.textContent = d.text;
    pre.hidden = false;
  });

  // A FILE'S TEXT GOES WITH THE ROUTER, and with the page: what was read on
  // one router must not sit on screen while another is selected.
  function clearRead(): void {
    const pre = el('filesReadText');
    if (pre) { pre.textContent = ''; pre.hidden = true; }
    const n = el('filesReadNote');
    if (n) n.textContent = '';
  }
  socket.on('router:active', clearRead);
  // The tab's markup is built once, so a language change builds it again, unless a download is running.
  onLangChange(() => { if (host && !busy) layout(host); });
  document.addEventListener('mikrodash:pagechange', clearRead);

  registerAreaPanel('files', 'transfer', {
    show(h: HTMLElement) {
      if (host !== h) {
        host = h;
        layout(h);
      }
    },
  });
}
