// Where a shared page's full translations come from.
//
// A shared page mounts the app's page modules, so it needs the app's catalog,
// but it has no session and /locales/ is session-gated. The files come from
// /share/api/locales/ instead, which answers only to the link's view ticket
// (internal/server/share_read.go), and are sent without credentials, so a
// browser that is also signed in lends this page nothing.
import type { Source } from './i18n';

export function shareCatalogs(ticket: () => string): Source {
  return {
    base: '/share/api/locales/',
    stems: ['{lng}', '{lng}-go'],
    headers: () => ({ Authorization: 'Share ' + ticket() }),
    credentials: 'omit',
  };
}
