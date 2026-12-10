/**
 * The Settings sentences that carry markup: a bold phrase or a <code> token in
 * the middle of a help line. `data-i18n` sets text only, so each of these is an
 * empty element in page-settings.html named by `data-sentence`, and this file
 * fills it. The translator keeps `{{open}}`...`{{close}}` (or `{{name}}` for a
 * code token) where the markup goes; `marks()` lets only the markup written
 * here through and escapes everything else.
 */

import { marks } from '../dom';
import { t, onLangChange } from '../i18n';

const BOLD = (n = ''): Record<string, string> => ({ ['open' + n]: '<strong>', ['close' + n]: '</strong>' });
const code = (s: string): string => '<code>' + s + '</code>';

/** `m.html(t(...))` for one sentence: `say` receives the marks and returns its text. */
function build(tags: Record<string, string>, say: (v: Record<string, string>) => string): string {
  const m = marks(tags);
  return m.html(say(m.vars));
}

const SENTENCES: Record<string, () => string> = {
  varsNote: () => build({ comment: code('{{comment}}') }, (v) => t('pages.settings.notifications.varsNote', v)),
  requireTwoFactorHelp: () => build({ command: code('mikrodash reset-2fa') }, (v) => t('pages.settings.auth.requireTwoFactorHelp', v)),
  ssoIntro: () => build(BOLD(), (v) => t('pages.settings.auth.ssoIntro', v)),
  ssoScopesHelp: () => build({ openid: code('openid') }, (v) => t('pages.settings.auth.ssoScopesHelp', v)),
  ssoRolesHelp: () => build({ roles: code('roles'), groups: code('groups') }, (v) => t('pages.settings.auth.ssoRolesHelp', v)),
  ssoMfaHelp: () => build({ amr: code('amr'), acr: code('acr'), mfa: code('mfa') }, (v) => t('pages.settings.auth.ssoMfaHelp', v)),
  ssoMappingNote: () => build(BOLD(), (v) => t('pages.settings.auth.ssoMappingNote', v)),
  aiIntro: () => build(BOLD(), (v) => t('pages.settings.ai.intro', v)),
  perClientNote: () => build({ ...BOLD('1'), ...BOLD('2') }, (v) => t('pages.settings.ai.perClientNote', v)),
  tlsPinHelp: () => build({ ...BOLD('1'), ...BOLD('2') }, (v) => t('pages.settings.ai.tlsPinHelp', v)),
  confirmWritesHelp: () => build(BOLD(), (v) => t('pages.settings.ai.confirmWritesHelp', v)),
  rawCommandsHelp: () => build(BOLD(), (v) => t('pages.settings.ai.rawCommandsHelp', v)),
  promptIntro: () => build(BOLD(), (v) => t('pages.settings.ai.promptIntro', v)),
  provisioningIntro: () => build(BOLD(), (v) => t('pages.settings.provisioning.intro', v)),
  genericIntro: () => build(BOLD(), (v) => t('pages.settings.provisioning.genericIntro', v)),
};

/** Fills every `data-sentence` element in `root`. */
export function renderSentences(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-sentence]').forEach((n) => {
    const say = SENTENCES[n.dataset.sentence ?? ''];
    if (say) n.innerHTML = say();
  });
}

/** Once, at start: draw them, and draw them again when the language changes. */
export function mountSentences(): void {
  renderSentences();
  onLangChange(() => renderSentences());
}
