// The Dashboard's FW Actions card (dc-card-fwaction): which actions the firewall
// is actually taking, as a bar per action.
//
// ── ENABLED RULES ONLY ──────────────────────────────────────────────────────
//
// A disabled rule is skipped. The card is about what the firewall IS doing, not
// what it could do if switched on - so a ruleset with forty disabled drop rules
// shows the accepts, which is the honest picture of live traffic handling.
//
// ── SEVEN, AND THE BAR IS RELATIVE TO THE BIGGEST ───────────────────────────
//
// Top seven by count, and each bar is a percentage OF THE LARGEST rather than of
// the total. So the top action is always a full bar and the rest are read
// against it - a shape comparison, not a share-of-total one.
//
// ── AN UNNAMED ACTION IS `?` ────────────────────────────────────────────────
//
// `r.action || '?'` - a rule whose action the router did not report is counted
// under a literal question mark rather than dropped, so the totals still add up.

import { el, esc } from '../dom';
import { t } from '../i18n';
import { dcEsc } from './dashboard-cards-util';
import type { FirewallPayload } from '../gen/payloads';
import { paletteCss, type PaletteToken } from '../palette';

// The same token per action as the Firewall page's `actionBadge`.
const ACTION_COLOUR: Record<string, [PaletteToken, number]> = {
  accept: ['--accent-tx', 0.8], drop: ['--accent-err', 0.8],
  reject: ['--accent-err', 0.8], masquerade: ['--accent-rx', 0.8],
  'dst-nat': ['--accent-warn', 0.8], 'src-nat': ['--accent-warn', 0.8],
  log: ['--accent-alt', 0.8], passthrough: ['--accent-tx', 0.6],
};

export function renderFwActionsCard(data: FirewallPayload): void {
  const filter = data.filter || [], nat = data.nat || [];
  const mangle = data.mangle || [], raw = data.raw || [];
  const all = filter.concat(nat, mangle, raw);

  const counts: Record<string, number> = {};
  for (const r of all) {
    if (r.disabled) continue;
    const a = r.action || '?';
    counts[a] = (counts[a] || 0) + 1;
  }
  // `Object.entries` order is insertion order for string keys, and the sort is
  // NOT stable-broken by anything else - two actions with the same count keep
  // the order the rules were read in. That is the live behaviour and it is why
  // the sort compares counts only.
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 7);
  const maxA = entries.length ? entries[0]![1] : 1;

  const listEl = el('dc-fwActionList');
  if (!listEl) return;
  // `|| '<div…No rules…>'` on the JOINED STRING, not on the array: an empty
  // list joins to '', which is falsy, so the fallback row appears. Written the
  // same way rather than as a length test, because that is where the original
  // puts the decision.
  listEl.innerHTML = entries.map((e) => {
    const [tok, alpha] = ACTION_COLOUR[e[0]] || ['--border', 0.7];
    const col = paletteCss(tok, alpha);
    return '<div class="fw-action-row">' +
      '<span class="fw-action-name" style="color:' + col + '">' + dcEsc(e[0]) + '</span>' +
      '<div class="fw-action-bar-wrap"><div class="fw-action-bar" style="width:' +
        Math.round((e[1] / maxA) * 100) + '%;background:' + col + '"></div></div>' +
      '<span class="fw-action-count">' + e[1] + '</span>' +
    '</div>';
  }).join('') ||
    '<div class="fw-action-row"><span class="fw-action-name" style="color:var(--text-muted)">' + esc(t('pages.dashboard.fwActions.none')) + '</span></div>';
}
