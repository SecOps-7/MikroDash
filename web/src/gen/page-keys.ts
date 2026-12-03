// GENERATED from testdata/pages-table.json - do not edit.
// Rebuild with `node tools/pages-table-ts.js` from the committed JSON, which is frozen:
// the generator that produced it read the Node app and was deleted on 2026-09-01.

/**
 * Digit -> page: pressing 3 opens PAGE_KEYS[2].
 *
 * ORDER IS THE ENTIRE MEANING, which is why it is generated rather than typed -
 * one transposition sends two shortcuts to each other's pages and reads as
 * completely normal.
 *
 * Only the first 9 are reachable: the handler parses a SINGLE keypress,
 * and no keypress produces "10". The rest are kept because the list is the live
 * app's, and a tenth becoming reachable would be a change there, not here.
 */
export const PAGE_KEYS: readonly string[] = [
  "dashboard",
  "wan",
  "wifi-networks",
  "wifi-clients",
  "capsman",
  "interfaces",
  "dhcp",
  "dns",
  "vlans",
  "bridges",
  "vpn",
  "ppp",
  "connections",
  "routing",
  "bandwidth",
  "firewall",
  "logs",
  "packages",
  "queues",
  "users",
  "audit-trail"
];

/**
 * Every page the visibility sweep considers, in the order it considers them.
 *
 * THE ORDER IS THE FALLBACK. When the page someone is standing on is taken away
 * from them, they are sent to the first page still visible - so reordering this
 * list silently changes where a demoted user lands. Generated for that reason,
 * and pinned to the nav items that carry the same keys: an entry with no nav
 * item is a page the sweep believes it hid and did not.
 */
export const ALL_NAV_PAGES: readonly string[] = [
  "dashboard",
  "wan",
  "interfaces",
  "vlans",
  "bridges",
  "network-topology",
  "wifi-networks",
  "wifi-clients",
  "wifi-map",
  "capsman",
  "dhcp",
  "dns",
  "routing",
  "netwatch",
  "ppp",
  "vpn",
  "clients",
  "apps",
  "connections",
  "bandwidth",
  "queues",
  "security-scan",
  "firewall",
  "users",
  "logs",
  "packages",
  "tools-ping",
  "tools-traceroute",
  "tools-torch",
  "tools-btest",
  "tools-sniffer",
  "reports",
  "audit-trail",
  "backups",
  "devices",
  "config-management",
  "terminal",
  "ai-agent",
  "settings"
];
