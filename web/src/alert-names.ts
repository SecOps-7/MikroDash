// An alert type's display name in the language in force.
//
// The server names a stored alert type once (`LabelFor`, a function of the type
// alone) and sends the name beside the raw type. `alert.<type>.name` in the Go
// catalog holds the same name for every type the app raises, so the browser can
// translate it by the type; a type the catalog does not know shows the English
// it was sent. The type is never shown translated when there is no name: it is
// a database key, and only the fallback below prints it.

import { tGo } from './i18n';

export function alertName(alertType: string | undefined | null, label: string | undefined | null): string {
  if (!label) return alertType || '';
  return alertType ? tGo('alert.' + alertType + '.name', label) : label;
}
