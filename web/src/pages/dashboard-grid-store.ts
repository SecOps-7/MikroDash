// The Dashboard grid's persistence, its application to the DOM, and its room
// bookkeeping.
//
// ── STORAGE IS TWO PLACES, AND THEY ARE NOT EQUALS ──────────────────────────
//
// `localStorage` is the one that is READ. The server copy is written on every
// save and read only at init, so a browser that has a cached layout uses it
// immediately and the server's copy exists to follow the operator to another
// machine. Losing the POST loses portability; losing localStorage loses the
// layout on this machine until the next fetch.
//
// The save is therefore ordered: localStorage FIRST, then the network. A failed
// POST must not cost the local layout.
//
// ── EVERY READ FAILURE STARTS CLEAN, DELIBERATELY ───────────────────────────
//
// A parse error, a private-mode `localStorage` that throws, a blob that is not
// an array, an EMPTY array: all of them fall through to the defaults.
//
// The `length > 0` and `Array.isArray` guards are BELT AND BRACES rather than
// load-bearing, and measuring said so: removing either changes nothing, because
// `mergeLayout` walks DEFAULT_LAYOUT and produces the defaults for an empty list
// anyway, and a non-array makes its `for...of` throw into the same catch. They
// are reproduced because the original has them and they state the intent - they
// are not what protects the dashboard.
//
// ── TWO CARDS CAN SHARE A ROOM ──────────────────────────────────────────────
//
// `syncDashRooms` is the piece with teeth: it decides which page-gated
// collectors run. It dedupes by ROOM rather than by card, so a room is joined
// once however many of its cards are visible. The corollary is the dangerous
// half - leaving a room must be a decision about whether ANY visible card still
// wants it, never about the one card that was just removed.
//
// ── ONE LAYOUT PER DEVICE (#181) ────────────────────────────────────────────
//
// The server resolves what a device shows this person (their own arrangement,
// the device's named layout, their default, the shared row, the built-in one:
// internal/server/dashlayouts_api.go) and says which with `source`. The cache
// is keyed per device the same way, and a save is this person's arrangement
// for the device on screen. `setLayoutRouter` is told the device by the grid,
// which main.ts's switchRouter tells; nothing else writes it.

import { el } from '../dom';
import { cloneLayout, gridRows, mergeLayout } from './dashboard-grid-layout';
import { CARD_LABELS, CARD_ROOMS, DEFAULT_LAYOUT, LS_KEY, ROWS, type GridCard } from '../gen/grid-tables';
import { tGo } from '../i18n';

/** A card's name in the language in force: `card.<id>.title` in the Go catalog,
 *  the English the grid table declares when a language has none, and '' for a
 *  card nothing names (the caller decides what an unnamed card shows). */
export function cardLabel(id: string): string {
  const english = CARD_LABELS[id];
  return english ? tGo('card.' + id + '.title', english) : '';
}

/** The card titles the template leaves empty (`h3[data-card-title]`), written in
 *  the language in force: the same name the Add panel and the drag ghost show.
 *  Three cards have a longer title of their own and carry data-i18n instead. */
export function paintCardTitles(root: ParentNode = document): void {
  for (const h of root.querySelectorAll<HTMLElement>('h3[data-card-title]')) {
    const id = h.closest('.dash-card')?.id;
    if (id) h.textContent = cardLabel(id);
  }
}

let routerId = '';

/** The device whose layout is read and saved from now on. */
export function setLayoutRouter(id: string): void { routerId = id; }
export function layoutRouter(): string { return routerId; }

/** The cache key for a device: one per device, the old single key for none. */
export function layoutKey(id: string): string { return id ? LS_KEY + ':' + id : LS_KEY; }

/** Where the layout on screen came from, as the server said, and the device's
 *  named layout when it has one. 'builtin' until the server has answered. */
export interface LayoutOrigin {
  source: 'own' | 'assigned' | 'default' | 'shared' | 'builtin';
  layout: { id: number; name: string } | null;
}

export function loadLayout(): GridCard[] {
  try {
    // THIS DEVICE'S CACHE, THEN THE OLD SINGLE ONE: a device opened for the
    // first time paints what this browser showed before #181, which is the
    // person's default, until the server says otherwise.
    const raw = localStorage.getItem(layoutKey(routerId)) ?? localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.cards) && parsed.cards.length > 0) {
        return mergeLayout(parsed.cards);
      }
    }
  } catch { /* a corrupt or unreadable cache starts clean */ }
  return cloneLayout(DEFAULT_LAYOUT);
}

export function saveLayout(layout: readonly GridCard[]): void {
  // Local first: a failed POST must not cost the layout on this machine.
  localStorage.setItem(layoutKey(routerId), JSON.stringify({ cards: layout }));
  // THIS PERSON'S ARRANGEMENT FOR THIS DEVICE. With no device yet there is
  // nothing to file it under, so it becomes their default.
  void fetch(routerId ? '/api/dashboard-layout' : '/api/dashboard-layout/default', {
    method: routerId ? 'POST' : 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(routerId ? { routerId, cards: layout } : { cards: layout }),
  })
    .then((r) => {
      if (!r.ok) console.warn('[MikroDash] dashboard layout save failed - HTTP', r.status);
      else console.log('[MikroDash] dashboard layout saved to server');
    })
    .catch((e) => { console.warn('[MikroDash] dashboard layout save error:', e); });
}

/**
 * Position every card, and hide the ones that are not on the dashboard.
 *
 * A card with no element is SKIPPED, not an error: the layout carries cards for
 * features a build may not include, and a missing one must not stop the rest of
 * the grid from being positioned.
 */
export function applyLayout(l: readonly GridCard[]): void {
  // ── THE TRACK LIST FOLLOWS THE LAYOUT ──────────────────────────────────────
  //
  // The stylesheet declares 22 rows. A card placed below them lands in an
  // IMPLICIT track, which is sized by `grid-auto-rows` rather than by the
  // explicit `1fr` list, so it would be a different height from every other row
  // and the arithmetic in `dashboard-grid-layout.ts` - which assumes uniform
  // rows - would put every drag in the wrong cell.
  //
  // Declaring the tracks explicitly is what keeps them uniform. The inline style
  // is CLEARED at the floor rather than set to the same value, so the stylesheet
  // stays the single place the row template is written down for the ordinary
  // case, and a dashboard that has never grown carries no inline override.
  const root = el('dash-grid-root');
  if (root) {
    const rows = gridRows(l);
    root.style.gridTemplateRows = rows > ROWS
      ? 'repeat(' + rows + ', minmax(40px, 1fr))'
      : '';
  }
  for (const c of l) {
    const node = el(c.id);
    if (!node) continue;
    if (!c.visible) {
      node.style.display = 'none';
      continue;
    }
    // Cleared rather than set to a value: the stylesheet decides how a visible
    // card displays, and hard-coding `block` here would override it.
    node.style.display = '';
    node.style.gridColumn = c.x + ' / span ' + c.w;
    // How many columns wide the card is, for a card whose layout depends on
    // the operator's choice of size rather than on pixels: the same column
    // count is a different width on every window, and the Bandwidth card's
    // "bars only below three columns" rule is about the size the operator
    // picked. Read in dashboard-grid.css as `[data-cols]`.
    node.dataset.cols = String(c.w);
    node.style.gridRow = c.y + ' / span ' + c.h;
  }
}

function notifyRoom(eventName: string, room: string): void {
  document.dispatchEvent(new CustomEvent(eventName, { detail: room }));
}

/**
 * Join or leave the rooms the visible room-gated cards need.
 *
 * Called when the dashboard page gains or loses focus. Deduped by ROOM: two
 * cards sharing one produce a single join, and - the half that matters - a
 * single leave.
 *
 * `rooms` is a parameter purely so that claim can be TESTED. No two cards in the
 * shipped table currently share a room, so dedupe-by-room and dedupe-by-card
 * agree on every real input - a mutation swapping one for the other SURVIVED
 * until the gate could supply a table where they differ. The live table's own
 * comment says two cards may share a room, so this is a property that has to
 * keep working, not one that happens to be unobservable today.
 */
export function syncDashRooms(
  layout: readonly GridCard[], focused: boolean, rooms: Readonly<Record<string, string>> = CARD_ROOMS,
): void {
  const sent: Record<string, boolean> = {};
  for (const c of layout) {
    if (!c.visible) continue;
    const room = rooms[c.id];
    if (!room || sent[room]) continue;
    sent[room] = true;
    notifyRoom(focused ? 'dashcard:room:focus' : 'dashcard:room:blur', room);
  }
}

/**
 * Move room membership from one layout to the next: leave only the rooms no
 * visible card of the new layout wants, join only the ones the old did not
 * have. A room both want is left alone - leaving and rejoining it would stop
 * and restart its collector on the router for nothing.
 */
export function moveDashRooms(
  from: readonly GridCard[], to: readonly GridCard[], rooms: Readonly<Record<string, string>> = CARD_ROOMS,
): void {
  const want = (l: readonly GridCard[]): Set<string> => {
    const s = new Set<string>();
    for (const c of l) {
      const r = rooms[c.id];
      if (c.visible && r) s.add(r);
    }
    return s;
  };
  const a = want(from);
  const b = want(to);
  for (const r of a) if (!b.has(r)) notifyRoom('dashcard:room:blur', r);
  for (const r of b) if (!a.has(r)) notifyRoom('dashcard:room:focus', r);
}

/**
 * Fetch what the server resolves for the current device, and warm that
 * device's cache with it.
 *
 * Resolves to null when there is no usable answer - no response, a bad shape,
 * or the server unavailable. The caller has already painted from the cache by
 * then, so null means "keep what is on screen", never "clear it". A
 * `builtin` answer is real, not a failure: the device shows the default cards.
 */
export async function mergeLayoutFromServer(): Promise<{ cards: GridCard[]; origin: LayoutOrigin } | null> {
  const asked = routerId;
  try {
    const r = await fetch('/api/dashboard-layout' + (asked ? '?routerId=' + encodeURIComponent(asked) : ''));
    if (!r.ok) return null;
    const data = await r.json();
    if (!data || typeof data.source !== 'string') return null;
    const cards = Array.isArray(data.cards) && data.cards.length
      ? mergeLayout(data.cards) : cloneLayout(DEFAULT_LAYOUT);
    // A SLOW ANSWER FOR A DEVICE ALREADY LEFT is dropped: filing it under the
    // device now on screen would show one device's cards on another.
    if (asked !== routerId) return null;
    // `mergeLayout` REPAIRS, which matters here more than at the other call
    // site: this one writes what it merged back to localStorage, so an
    // unrepaired merge would re-poison the cache the local path had cleaned.
    // See `repairOverlaps`.
    localStorage.setItem(layoutKey(asked), JSON.stringify({ cards }));
    return { cards, origin: { source: data.source, layout: data.layout ?? null } };
  } catch {
    // Server unavailable - the local layout stands.
    return null;
  }
}
