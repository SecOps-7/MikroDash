// The languages the web app is translated into, and the choice of one.
//
// English is the source and the fallback. Every other language is beta until a
// native speaker has read it.

export type LangCode = 'en' | 'pt-BR' | 'es' | 'id' | 'de' | 'ru' | 'it' | 'uk' | 'pl' | 'zh-CN';

export interface Lang { code: LangCode; native: string; english: string; beta: boolean }

export const LANGS: readonly Lang[] = [
  { code: 'en', native: 'English', english: 'English', beta: false },
  { code: 'pt-BR', native: 'Português (Brasil)', english: 'Portuguese (Brazil)', beta: true },
  { code: 'es', native: 'Español', english: 'Spanish', beta: true },
  { code: 'id', native: 'Bahasa Indonesia', english: 'Indonesian', beta: true },
  { code: 'de', native: 'Deutsch', english: 'German', beta: true },
  { code: 'ru', native: 'Русский', english: 'Russian', beta: true },
  { code: 'it', native: 'Italiano', english: 'Italian', beta: true },
  { code: 'uk', native: 'Українська', english: 'Ukrainian', beta: true },
  { code: 'pl', native: 'Polski', english: 'Polish', beta: true },
  { code: 'zh-CN', native: '简体中文', english: 'Chinese (Simplified)', beta: true },
];

/** Traditional Chinese is not shipped, so a browser asking for it must not
 *  fall into the Simplified catalog: it is skipped and the next language tried.
 *  An explicit script wins over the region (zh-Hans-HK is Simplified). */
const TRADITIONAL_REGIONS = new Set(['tw', 'hk', 'mo']);
function isTraditional(subtags: string[]): boolean {
  if (subtags.includes('hant')) return true;
  if (subtags.includes('hans')) return false;
  return subtags.some(p => TRADITIONAL_REGIONS.has(p));
}

/** One language tag to a shipped code, or null. Exact code first, then the
 *  primary subtag (so pt-PT lands on pt-BR and de-AT on de). */
function matchTag(tag: string): LangCode | null {
  const parts = tag.toLowerCase().split(/[-_]/);
  const primary = parts[0];
  if (primary === 'zh' && isTraditional(parts.slice(1))) return null;
  const exact = LANGS.find(l => l.code.toLowerCase() === parts.join('-'));
  if (exact) return exact.code;
  const byPrimary = LANGS.find(l => l.code.toLowerCase().split('-')[0] === primary);
  return byPrimary ? byPrimary.code : null;
}

/** The stored choice if it is a shipped language, else the first browser
 *  language that matches one, else English. */
export function matchLanguage(stored: string | null, browser: readonly string[]): LangCode {
  if (stored) {
    const s = LANGS.find(l => l.code === stored);
    if (s) return s.code;
  }
  for (const tag of browser) {
    const m = matchTag(tag);
    if (m) return m;
  }
  return 'en';
}
