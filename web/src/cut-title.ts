// A CUT LABEL CAN STILL BE READ.
//
// A tab or a count pill ends in an ellipsis when its text, usually a translation
// longer than the English, is wider than the room it has (app.css). Hovering one
// gives it its whole text as a title, read at that moment, so the tooltip is in
// the language in force without any page redrawing it. An element with a title of
// its own (a generated page's tab names its RouterOS menu) keeps that title.
// Nav entries are titled by titleNav (pages/area.ts), which adds the menu.

const CUT = '.stab, .card-badge';
const MARK = 'data-cut-title';

/** Title `el` with its text while it is cut, and take that title away once it is not. */
export function cutTitle(el: Element): void {
  if (el.hasAttribute('title') && !el.hasAttribute(MARK)) return;
  const text = (el.textContent ?? '').trim();
  if (text && el.scrollWidth > el.clientWidth) {
    el.setAttribute('title', text);
    el.setAttribute(MARK, '');
  } else if (el.hasAttribute(MARK)) {
    el.removeAttribute('title');
    el.removeAttribute(MARK);
  }
}

export function initCutTitles(): void {
  document.addEventListener('mouseover', (ev) => {
    const el = (ev.target as Element | null)?.closest?.(CUT);
    if (el) cutTitle(el);
  });
}
