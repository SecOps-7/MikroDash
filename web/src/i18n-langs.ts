// The languages the web app is translated into, and the choice of one.
//
// English is the source and the fallback.

export type LangCode = 'en' | 'pt-BR' | 'es' | 'id' | 'de' | 'ru' | 'it' | 'uk' | 'pl' | 'zh-CN';

export interface Lang { code: LangCode; native: string; english: string }

export const LANGS: readonly Lang[] = [
  { code: 'en', native: 'English', english: 'English' },
  { code: 'pt-BR', native: 'Português (Brasil)', english: 'Portuguese (Brazil)' },
  { code: 'es', native: 'Español', english: 'Spanish' },
  { code: 'id', native: 'Bahasa Indonesia', english: 'Indonesian' },
  { code: 'de', native: 'Deutsch', english: 'German' },
  { code: 'ru', native: 'Русский', english: 'Russian' },
  { code: 'it', native: 'Italiano', english: 'Italian' },
  { code: 'uk', native: 'Українська', english: 'Ukrainian' },
  { code: 'pl', native: 'Polski', english: 'Polish' },
  { code: 'zh-CN', native: '简体中文', english: 'Chinese (Simplified)' },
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
