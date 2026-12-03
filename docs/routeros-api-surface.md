# RouterOS API surface

**Generated from the Node source, which no longer exists - the generator was deleted
with the port-parity harness on 2026-09-01. This file is now maintained BY HAND from
the RouterOS documentation; see the mikrotik-docs skill.**

Rows added by hand cite the Go file that declares the command, not the deleted
Node one. The Packet Sniffer's eight rows were added on 2026-09-27 and were
measured against a RouterOS 7.24.4 CHR before they were written down, because two
of its facts are not in the `save` command's own documentation: the file is
PCAPNG whatever it is called, and the memory buffer drops the oldest packets so
the packet table holds fewer than the protocol table counts. The nine `/caps-man` reads below are the legacy CAPsMAN tree, added on
2026-09-13 - its property names are the half MikroTik's documentation does not
enumerate, so the three status menus are read whole and the profile menus carry
proplists checked against a live manager's own export.

Every RouterOS command MikroDash issues, derived from the source. This is the input list
for the fixture capture (plan A1), the specification for the Go client, and the checklist
for what a ported collector has to cover.

The counts below are of the tables in this file; they are maintained by hand with
the rows, since the generator that once produced them is gone.

| Kind | Count |
|---|---|
| read | 81 |
| stream | 16 |
| write | 13 |
| action | 19 |
| menu | 34 |
| distinct proplists | 75 |

## Reads

| Command | Used by |
|---|---|
| `/caps-man/channel/print` | internal/collect/capsman.go, wifi.go, wireless.go |
| `/caps-man/configuration/print` | internal/collect/capsman.go, wifi.go, wireless.go |
| `/caps-man/datapath/print` | internal/collect/capsman.go, wifi.go |
| `/caps-man/interface/print` | internal/collect/capsman.go, wifi.go, wireless.go |
| `/caps-man/manager/print` | internal/collect/capsman.go |
| `/caps-man/provisioning/print` | internal/collect/capsman.go |
| `/caps-man/radio/print` | internal/collect/capsman.go |
| `/caps-man/registration-table/print` | internal/collect/capsman.go, wifi.go, wireless.go |
| `/caps-man/remote-cap/print` | internal/collect/capsman.go |
| `/caps-man/security/print` | internal/collect/capsman.go, wifi.go |
| `/file/print` | src/backups/runner.js |
| `/interface/bridge/host/print` | src/collectors/bridges.js, src/collectors/topology.js |
| `/interface/bridge/port/print` | src/collectors/bridges.js, src/collectors/vlans.js |
| `/interface/bridge/print` | src/collectors/bridges.js |
| `/interface/bridge/vlan/print` | src/collectors/vlans.js |
| `/interface/detect-internet/state/print` | src/collectors/dhcpNetworks.js, src/collectors/wan.js |
| `/interface/ethernet/print` | src/collectors/interfaceStatus.js |
| `/interface/pppoe-server/server/print` | src/collectors/ppp.js |
| `/interface/print` | src/collectors/interfaceStatus.js, src/collectors/interfaces.js, src/collectors/wan.js |
| `/interface/vlan/print` | src/collectors/dhcpLeases.js, src/collectors/topology.js, src/collectors/vlans.js |
| `/interface/wifi/cap/print` | src/collectors/capsman.js |
| `/interface/wifi/capsman/print` | src/collectors/capsman.js |
| `/interface/wifi/capsman/remote-cap/print` | src/collectors/capsman.js, src/collectors/topology.js, src/index.js |
| `/interface/wifi/channel/print` | src/routeros/wifiMenus.js |
| `/interface/wifi/configuration/print` | src/routeros/wifiMenus.js |
| `/interface/wifi/datapath/print` | src/routeros/wifiMenus.js |
| `/interface/wifi/monitor` | src/index.js |
| `/interface/wifi/print` | src/collectors/capsman.js, src/collectors/topology.js, src/collectors/wifi.js, src/collectors/wireless.js |
| `/interface/wifi/provisioning/print` | src/collectors/capsman.js, src/routeros/wifiMenus.js |
| `/interface/wifi/radio/print` | src/collectors/capsman.js, src/collectors/wifi.js |
| `/interface/wifi/registration-table/print` | src/collectors/capsman.js, src/collectors/topology.js, src/collectors/wifi.js, src/collectors/wireless.js |
| `/interface/wifi/security/print` | src/routeros/wifiMenus.js |
| `/interface/wireguard/peers/print` | src/collectors/vpn.js |
| `/interface/wireless/print` | src/collectors/topology.js, src/collectors/wifi.js, src/collectors/wireless.js |
| `/interface/wireless/registration-table/print` | src/collectors/topology.js, src/collectors/wifi.js, src/collectors/wireless.js |
| `/interface/wireless/security-profiles/print` | src/collectors/wifi.js |
| `/ip/address/print` | src/collectors/dhcpNetworks.js, src/collectors/interfaceStatus.js, src/collectors/wan.js, src/index.js |
| `/ip/arp/print` | src/collectors/arp.js |
| `/ip/cloud/print` | internal/collect/system.go (the router's public address, every 10 minutes) |
| `/ip/dhcp-client/print` | src/collectors/wan.js, src/index.js |
| `/ip/dhcp-server/lease/print` | src/collectors/dhcpLeases.js |
| `/ip/dhcp-server/network/print` | src/collectors/dhcpNetworks.js |
| `/ip/dhcp-server/print` | src/collectors/dhcpLeases.js |
| `/ip/dns/adlist/print` | internal/collect/dns.go |
| `/ip/dns/forwarders/print` | internal/collect/dns.go |
| `/ip/dns/print` | src/collectors/dns.js |
| `/ip/dns/static/print` | internal/collect/dns.go, internal/server/dnsfleet_api.go |
| `/ip/firewall/connection/print` | src/collectors/connections.js |
| `/ipv6/firewall/connection/print` | internal/collect/conns6.go (#172): the IPv4 read's field list, polled through the read cache while Connections, Bandwidth or Apps Usage is open, or while Apps Usage records the router (Reporting on); with `/ipv6/address/print`, `/ipv6/dhcp-client/print` and `/ip/dhcp-client/print` (`=.proplist=interface`) once a minute for the IPv6 LAN prefixes |
| `/ipv6/neighbor/print` | internal/collect/apps.go (#173): `=.proplist=address,mac-address`, once a minute while Apps Usage records a router's per-client history and reads its IPv6 half, so an IPv6 client is keyed by its MAC |
| `/ip/firewall/filter/print` | src/collectors/firewall.js |
| `/ip/firewall/mangle/print` | src/collectors/firewall.js |
| `/ip/firewall/nat/print` | src/collectors/firewall.js |
| `/ip/firewall/raw/print` | src/collectors/firewall.js |
| `/ip/ipsec/active-peers/print` | src/collectors/vpn.js |
| `/ip/ipsec/installed-sa/print` | src/collectors/vpn.js |
| `/ip/kid-control/device/print` | src/collectors/talkers.js |
| `/ip/neighbor/discovery-settings/print` | src/collectors/topology.js |
| `/ip/neighbor/print` | src/collectors/topology.js |
| `/ip/pool/print` | src/collectors/dhcpNetworks.js |
| `/ip/route/print` | src/collectors/routing.js, src/collectors/wan.js, src/index.js |
| `/ipv6/route/print` | src/collectors/routing.js |
| `/log/print` | src/collectors/logs.js |
| `/ppp/active/print` | src/collectors/ppp.js, src/collectors/vpn.js |
| `/ppp/profile/print` | src/collectors/ppp.js |
| `/queue/simple/print` | src/collectors/queues.js |
| `/queue/tree/print` | src/collectors/queues.js |
| `/routing/bgp/session/print` | src/collectors/routing.js |
| `/system/health/print` | src/collectors/system.js |
| `/system/identity/print` | internal/server/routers_identity.go |
| `/system/license/print` | src/collectors/system.js |
| `/system/package/print` | src/collectors/packages.js |
| `/system/package/update/print` | src/collectors/packages.js, src/collectors/system.js, src/index.js |
| `/system/resource/print` | src/backups/runner.js, src/collectors/system.js, src/index.js |
| `/system/routerboard/print` | src/backups/runner.js, src/collectors/packages.js, src/collectors/system.js, src/index.js |
| `/system/routerboard/settings/print` | internal/collect/packages.go, internal/server/packages.go |
| `/tool/netwatch/print` | src/collectors/netwatch.js |
| `/tool/sniffer/print` | internal/server/sniffer.go (Packet Sniffer page - `running`) |
| `/tool/sniffer/packet/print` | internal/server/sniffer.go (Packet Sniffer page - `data`, the per-packet hex dump, is deliberately NOT in the proplist) |
| `/tool/sniffer/protocol/print` | internal/server/sniffer.go (Packet Sniffer page - nests three levels; only the top-level rows partition the capture) |
| `/tool/sniffer/host/print` | internal/server/sniffer.go (Packet Sniffer page - `rate`, `peak-rate` and `total` are each formatted `rx/tx`) |
| `/user/active/print` | src/collectors/rosusers.js, src/index.js |
| `/user/group/print` | src/collectors/rosusers.js, src/index.js |
| `/user/print` | src/collectors/rosusers.js, src/index.js |
| `/user/settings/print` | src/collectors/rosusers.js |

## Streams (`/listen`)

| Command | Used by |
|---|---|
| `/interface/bridge/port/listen` | src/collectors/bridges.js, src/collectors/util.js |
| `/interface/vlan/listen` | src/collectors/vlans.js |
| `/interface/wifi/capsman/remote-cap/listen` | src/collectors/capsman.js |
| `/interface/wifi/listen` | src/collectors/wifi.js |
| `/interface/wireguard/peers/listen` | src/collectors/vpn.js |
| `/interface/wireless/listen` | src/collectors/wifi.js |
| `/ip/arp/listen` | src/collectors/arp.js |
| `/ip/dhcp-server/lease/listen` | src/collectors/dhcpLeases.js |
| `/ip/route/listen` | src/collectors/routing.js, src/collectors/wan.js |
| `/ipv6/route/listen` | src/collectors/routing.js |
| `/log/listen` | src/collectors/logs.js |
| `/ppp/active/listen` | src/collectors/ppp.js |
| `/queue/simple/listen` | src/collectors/queues.js |
| `/queue/tree/listen` | src/collectors/queues.js |
| `/routing/bgp/session/listen` | src/collectors/routing.js |
| `/tool/netwatch/listen` | src/collectors/netwatch.js |

## Actions

| Command | Used by |
|---|---|
| `/file/read` | src/backups/runner.js |
| `/interface/wifi/frequency-scan` | src/wifiScan.js |
| `/ip/dhcp-client/release` | src/index.js |
| `/ip/dhcp-client/renew` | src/index.js |
| `/system/backup/load` | src/index.js |
| `/system/backup/save` | src/backups/runner.js |
| `/system/package/apply-changes` | src/index.js |
| `/system/package/update/check-for-updates` | src/collectors/system.js, src/index.js |
| `/system/package/update/install` | src/index.js |
| `/system/reboot` | internal/server/packages.go |
| `/system/routerboard/upgrade` | internal/server/packages.go |
| `/tool/bandwidth-test` | internal/diag/btest.go (Tools page) |
| `/tool/fetch` | src/index.js, internal/server/files.go (an http(s) GET into a file MikroDash names) |
| `/tool/ping` | src/collectors/ping.js, src/collectors/topology.js, internal/diag/ping.go (Tools page) |
| `/tool/sniffer/save` | internal/server/sniffer.go (Packet Sniffer page - writes the capture to `file-name` exactly, with no extension appended; RouterOS 7.20 and later write PCAPNG whatever the name) |
| `/tool/sniffer/start` | internal/server/sniffer.go (Packet Sniffer page - refused with "not allowed by device-mode" when `/system/device-mode`'s `sniffer` is false) |
| `/tool/sniffer/stop` | internal/server/sniffer.go (Packet Sniffer page) |
| `/tool/torch` | internal/diag/torch.go (Tools page) |
| `/tool/traceroute` | internal/diag/traceroute.go (Tools page) |

## Writes issued from a literal path

| Command | Used by |
|---|---|
| `/file/remove` | src/backups/runner.js |
| `/queue/simple/move` | src/index.js |
| `/system/identity/set` | internal/server/routers_identity.go |
| `/system/package/disable` | src/index.js |
| `/system/package/enable` | src/index.js |
| `/system/routerboard/settings/set` | internal/server/packages.go |
| `/tool/sniffer/set` | internal/diag/sniffer.go (Packet Sniffer page - writes EVERY filter entry, the offered ones with their values and the rest empty, so nothing left on the router narrows a capture silently) |
| `/user/active/remove` | src/index.js |
| `/user/add` | src/index.js |
| `/user/group/add` | src/index.js |
| `/user/group/remove` | src/index.js |
| `/user/group/set` | src/index.js |
| `/user/remove` | src/index.js |
| `/user/set` | src/index.js |

## Bare menus (a verb is appended at runtime)

| Command | Used by |
|---|---|
| `/interface` | src/routeros/resources.js |
| `/interface/bridge` | src/routeros/resources.js |
| `/interface/bridge/port` | src/routeros/resources.js |
| `/interface/monitor-traffic` | src/collectors/interfaceStatus.js, src/collectors/traffic.js |
| `/interface/veth` | src/routeros/resources.js |
| `/interface/vlan` | src/routeros/resources.js |
| `/interface/wifi` | src/routeros/resources.js |
| `/interface/wifi/channel` | src/routeros/resources.js |
| `/interface/wifi/configuration` | src/routeros/resources.js |
| `/interface/wifi/datapath` | src/routeros/resources.js |
| `/interface/wifi/provisioning` | src/routeros/resources.js |
| `/interface/wifi/security` | src/routeros/resources.js |
| `/interface/wireguard` | src/routeros/resources.js |
| `/interface/wireguard/peers` | src/routeros/resources.js |
| `/interface/wireless` | src/routeros/resources.js |
| `/interface/wireless/security-profiles` | src/routeros/resources.js |
| `/ip/dhcp-server` | src/routeros/resources.js |
| `/ip/dhcp-server/lease` | src/routeros/resources.js |
| `/ip/dns/static` | src/routeros/resources.js |
| `/ip/firewall/filter` | src/routeros/fwGuard.js, src/routeros/resources.js |
| `/ip/firewall/mangle` | src/routeros/resources.js |
| `/ip/firewall/nat` | src/routeros/resources.js |
| `/ip/firewall/raw` | src/routeros/fwGuard.js, src/routeros/resources.js |
| `/ip/route` | src/routeros/resources.js |
| `/ipv6/route` | src/routeros/resources.js |
| `/login` | src/index.js |
| `/login.html` | src/index.js |
| `/login.js` | src/index.js |
| `/logo.png` | src/index.js |
| `/queue/simple` | src/index.js |
| `/queue/tree` | src/index.js |
| `/routing/table` | src/routeros/resources.js |
| `/system/package/uninstall` | src/index.js |
| `/system/package/unschedule` | src/index.js |

## Composed at runtime - the resource engine

These menus never appear as a complete command in the source: `res:save` and friends
build `<menu>/<verb>` from the registry. Listed from `src/routeros/resources.js` so the
surface stays complete.

Every write reads the one row it is about, by id, before and after it (`<menu>/print
?.id=<id>`, `readRow` in `internal/server/resource.go`); a create learns its row's id
from the add's `!done =ret=`. Only a settings menu (no id), a reorder and the Wi-Fi
inherit guard read the whole menu. Before 2026-09-18 every write read the whole menu
twice, 37,111 rows each way for one address-list entry on a synced blocklist.

A form's pickers read each menu they name once per form open, asking only for the
property they take (`print =.proplist=<property>`, `resOptions`): a whole `/file` row
carries a small file's contents.

| Menu | Resource | Page | Verbs |
|---|---|---|---|
| `/certificate` | certificate | certificates | add, set, remove, sign (self-signs: `sign =.id=` measured on the CHR, 7.24.4) |
| `/snmp` | snmp | snmp | set |
| `/snmp/community` | snmpCommunity | snmp | add, set, remove |
| `/system/clock` | clock | clock | set (the page: the time zone only; the AI Agent's `clock_set`: `date=YYYY-MM-DD time=HH:MM:SS`, measured on the CHR, 7.24.4, where a time out of range is wrapped into the next day rather than refused) |
| `/system/logging` | logRule | logging | add, set, remove |
| `/system/logging/action` | logAction | logging | add, set, remove |
| `/system/ntp/client` | ntpClient | ntp-client | set |
| `/system/ntp/client/servers` | ntpServer | ntp-client | add, set, remove |
| `/system/scheduler` | scheduler | scheduler | add, set, remove |
| `/system/script` | script | scripts | add, set, remove, run |
| `/file` | file | files | remove |
| `/interface` | iface | interfaces | set (comment, disabled) |
| `/interface/bridge` | bridge | bridges | add, set, remove |
| `/interface/bridge/port` | bridgePort | bridges | add, set, remove |
| `/interface/list` | ifList | interface-lists | add, set, remove |
| `/interface/list/member` | ifListMember | interface-lists | add, set, remove |
| `/interface/veth` | veth | interfaces | add, set, remove |
| `/interface/vlan` | vlan | vlans | add, set, remove |
| `/interface/wifi` | wifiNet | wifi | add, set, remove, enable, disable |
| `/interface/wifi/channel` | capsChannel | capsman | add, set, remove |
| `/interface/wifi/configuration` | capsConfig | capsman | add, set, remove |
| `/interface/wifi/datapath` | capsDatapath | capsman | add, set, remove |
| `/interface/wifi/provisioning` | capsProvisioning | capsman | add, set, remove, move, enable, disable |
| `/interface/wifi/security` | capsSecurity | capsman | add, set, remove |
| `/interface/ovpn-server/server` | ovpnServer | openvpn | add, set, remove |
| `/interface/ovpn-client` | ovpnClient | openvpn | add, set, remove (selfPath, tunnelDefault; password never read) |
| `/interface/pppoe-client` | pppoeClient | pppoe-clients | add, set, remove (selfPath, tunnelDefault; password never read) |
| `/container` | container | containers | add, set, remove, start, stop (codeGate on image, cmd, entrypoint) |
| `/container/envs` | containerEnv | containers | add, set, remove (value never read) |
| `/container/mounts` | containerMount | containers | add, set, remove |
| `/container/config` | containerConfig | containers | set (singleton; password never read) |
| `/interface/veth` | veth | containers | add, set, remove (selfPath) |
| `/interface/vrrp` | vrrp | vrrp | add, set, remove (selfPath, codeGate on the scripts; password never read) |
| `/interface/wireguard/peers/show-client-config` | - | wireguard | read (the client config and its QR; `.id` not `numbers`; `show-sensitive` draws the QR) |
| `/interface/wireguard` | wgInterface | wireguard | add, set, remove (selfPath; private-key never read) |
| `/interface/wireguard/peers` | wgPeer | wireguard | add, set, remove (private-key and preshared-key never read) |
| `/interface/wireless` | wlNet | wifi | add, set, remove, enable, disable |
| `/interface/wireless/security-profiles` | wlSecProfile | wifi | add, set, remove |
| `/ip/dhcp-client` | dhcpClient | dhcp-clients | add, set, remove (dhcpClientPath, tunnelDefault, codeGate on the script) |
| `/ip/dhcp-server` | dhcpServer | dhcp-servers | add, set, remove (codeGate on the lease script) |
| `/ip/dhcp-server/network` | dhcpNetwork | dhcp-servers | add, set, remove |
| `/ip/dhcp-server/lease` | dhcpLease | dhcp | add, set, remove, make-static |
| `/ip/address` | ipAddress | ip-addresses | add, set, remove |
| `/ip/ipsec/peer` | ipsecPeer | ipsec | add, set, remove (guarded by ipsecPath; ppk-secret never read) |
| `/ip/ipsec/identity` | ipsecIdentity | ipsec | add, set, remove (guarded by ipsecPath; secret and password never read) |
| `/ip/ipsec/policy` | ipsecPolicy | ipsec | add, set, remove, move (guarded by ipsecPath) |
| `/ip/pool` | ipPool | ip-pools | add, set, remove |
| `/ip/arp` | arp | arp | add, set, remove (dynamic rows read-only) |
| `/ip/dns` | dnsSettings | dns | set; `cache/flush` and `adlist/reload` as actions, sent as `/ip/dns/cache/flush` and `/ip/dns/adlist/reload` with no id |
| `/ip/dns/forwarders` | dnsForwarder | dns | add, set, remove |
| `/ip/dns/adlist` | dnsAdlist | dns | add, set, remove (`url` and `file` set on add only) |
| `/ip/service` | ipService | ip-services | set |
| `/ip/dns/static` | dnsStatic | dns | add, set, remove (dynamic rows read-only; `forward-to` and `address-list` clear with `!`); the fleet copy checks for the record first: `print =.proplist=.id,name,regexp,type,address,cname,forward-to,mx-exchange,ns,srv-target,text`, with `?regexp=<regexp>` for a regexp entry (names are compared without case, which `?name=` cannot do); `name` and `regexp` clear with an empty value |
| `/ip/firewall/address-list` | addressList | address-lists | add, set, remove; the page polls `print =.proplist=list`, then the same with `?dynamic=true` and with `?disabled=true`, for its per-list summary and reads one list with `print ?list=<name>` when it is opened; the assistant's `list_addressList` reads the same two ways |
| `/ip/firewall/filter` | fwFilter | firewall | add, set, remove, move, enable, disable |
| `/ip/firewall/mangle` | fwMangle | firewall | add, set, remove, move, enable, disable |
| `/ip/firewall/nat` | fwNat | firewall | add, set, remove, move, enable, disable |
| `/ip/firewall/raw` | fwRaw | firewall | add, set, remove, move, enable, disable |
| `/ip/route` | route | routing | add, set, remove |
| `/routing/ospf/instance` | ospfInstance | ospf | add, set, remove |
| `/routing/ospf/area` | ospfArea | ospf | add, set, remove (no-summaries is a presence flag) |
| `/routing/ospf/interface-template` | ospfTemplate | ospf | add, set, remove, move (passive is a presence flag; auth-key never read) |
| `/routing/ospf/neighbor` | ospfNeighbor | ospf | read only |
| `/routing/rule` | routingRule | routing-rules | add, set, remove, move (guarded by rulePath) |
| `/routing/table` | routingTable | routing-tables | add, set, remove (fib is a presence flag, cleared with `!fib`; tableInUse reads `/routing/rule` before a remove, disable or FIB unset) |
| `/tool/netwatch` | netwatch | netwatch | add, set, remove (no scripts, no DNS record type) |
| `/ipv6/address` | ipv6Address | ip-addresses | add, set, remove |
| `/ipv6/route` | route6 | routing | add, set, remove |
| `/ipv6/firewall/filter` | fwFilter6 | firewall | add, set, remove, move, enable, disable |
| `/ipv6/firewall/mangle` | fwMangle6 | firewall | add, set, remove, move, enable, disable |
| `/ipv6/firewall/nat` | fwNat6 | firewall | add, set, remove, move, enable, disable |
| `/ipv6/firewall/raw` | fwRaw6 | firewall | add, set, remove, move, enable, disable |
| `/ipv6/pool` | ipv6Pool | ip-pools | add, set, remove (#172; dynamic rows read-only) |
| `/ipv6/pool/used` | ipv6PoolUsed | ip-pools | read only (#172) |
| `/ipv6/neighbor` | ipv6Neighbor | arp (Neighbors) | read only (#172) |
| `/ipv6/nd` | ipv6Nd | ip-addresses | add, set, remove (#172; guarded by slaacPath) |
| `/ipv6/nd/prefix` | ipv6NdPrefix | ip-addresses | add, set, remove (#172; guarded by slaacPath) |
| `/ipv6/dhcp-server` | dhcpv6Server | dhcp-servers | read only (#172) |
| `/ipv6/dhcp-server/binding` | dhcpv6Binding | dhcp-servers | read only (#172) |
| `/ipv6/dhcp-client` | dhcpv6Client | dhcp-clients | add, set, remove (#172; guarded by dhcpv6ClientPath and tunnelDefault; no script) |
| `/ipv6/firewall/address-list` | addressList6 | address-lists | read only (#172); read per list like the IPv4 list: the same three summary reads, `print ?list=<name>` when one is opened |

Every `/ipv6` menu above is skipped on a router whose `/ipv6/settings disable-ipv6` is `yes`: that
one read (`/ipv6/settings/print =.proplist=disable-ipv6`) is made once per connection, by the
Firewall page and by the generated pages, because an `/ipv6` menu answers an empty table rather than
an error when IPv6 is off.


## The Security Scan's reads (internal/secscan)

Added by hand on 2026-09-19, and kept out of the counts above, which describe the
Node-era surface. The Security Scan page reads these once per scan, on demand, one
at a time (`internal/server/secscan.go`), each with the proplist below, which names
no credential. Every path and property was read off CHR Test and hAP AC2 (RouterOS
7.24.3) before it was written here. A menu the router does not have (no wireless
package, no RouterBOARD on a CHR) answers "no such command" and its checks report
unknown. Only the firewall tables are read whole: a rule's matchers are the
question, and any property can be one.

The Dashboard's Security Score card and the assistant's `security_scan` tool run
the same scan through the same path (`runClaimedScan`), so they read exactly these
menus, with these proplists. The card scans only when its router has no report;
the tool scans on every call, or waits for a scan already running.

| Command | Proplist |
|---|---|
| `/ip/service/print` | `=.proplist=name,port,disabled,dynamic,available-from,address,certificate` |
| `/tool/mac-server/print` | `=.proplist=allowed-interface-list` |
| `/tool/mac-server/mac-winbox/print` | `=.proplist=allowed-interface-list` |
| `/tool/mac-server/ping/print` | `=.proplist=enabled` |
| `/ip/neighbor/discovery-settings/print` | `=.proplist=discover-interface-list` |
| `/tool/romon/print` | `=.proplist=enabled` |
| `/tool/bandwidth-server/print` | `=.proplist=enabled,authenticate` |
| `/ip/ssh/print` | `=.proplist=strong-crypto,forwarding-enabled` |
| `/ip/firewall/filter/print` | (whole row) |
| `/ipv6/firewall/filter/print` | (whole row) |
| `/ipv6/settings/print` | `=.proplist=disable-ipv6` |
| `/ip/settings/print` | `=.proplist=rp-filter,tcp-syncookies` |
| `/ip/dns/print` | `=.proplist=allow-remote-requests` |
| `/interface/list/member/print` | `=.proplist=interface,list,disabled` |
| `/ip/upnp/print` | `=.proplist=enabled` |
| `/ip/socks/print` | `=.proplist=enabled,auth-method` |
| `/ip/proxy/print` | `=.proplist=enabled` |
| `/ip/smb/print` | `=.proplist=enabled,status` |
| `/interface/pptp-server/server/print` | `=.proplist=enabled` |
| `/interface/l2tp-server/server/print` | `=.proplist=enabled,use-ipsec` |
| `/snmp/print` | `=.proplist=enabled` |
| `/snmp/community/print` | `=.proplist=name,addresses,security,write-access,disabled` |
| `/ip/cloud/print` | `=.proplist=ddns-enabled` |
| `/user/print` | `=.proplist=name,group,address,disabled` |
| `/user/group/print` | `=.proplist=name,policy` |
| `/user/settings/print` | `=.proplist=minimum-password-length` |
| `/user/active/print` | `=.proplist=name,via` |
| `/system/package/update/print` | `=.proplist=installed-version,latest-version,status` |
| `/system/routerboard/print` | `=.proplist=routerboard,current-firmware,upgrade-firmware` |
| `/system/ntp/client/print` | `=.proplist=enabled` |
| `/system/logging/print` | `=.proplist=action,disabled` |
| `/system/logging/action/print` | `=.proplist=name,target,remote` |
| `/system/script/print` | `=.proplist=name,dont-require-permissions` |
| `/system/device-mode/print` | `=.proplist=mode` |
| `/interface/wifi/security/print` | `=.proplist=name,authentication-types,encryption,wps` |
| `/interface/wireless/security-profiles/print` | `=.proplist=name,mode,authentication-types,unicast-ciphers` |
| `/certificate/print` | `=.proplist=name,invalid-after` |

## The Containers page's app store (internal/server/apps.go)

Added by hand on 2026-09-19, and kept out of the counts above, like the Security
Scan's. RouterOS 7.21 and later; read and written on CHR Test (7.24.3) before it
was written here. The store is read when the Apps tab is shown, never polled; an
change then reads that one app's row every 2 s until it reaches its goal
(running, stopped, or removed for a cleanup), fails or 10 minutes pass. Stopped and
not installed are told apart by `interface` (`none` when not installed): 7.24.3
keeps a cleaned-up app's `app-size`, although the docs say cleanup empties it. The `/app` rows also carry `secrets` and the compose
`yaml`, and no proplist here names either (`TestTheAppStoreReadsNoSecret`).
`default-credentials` is the catalog's published first login, the same on every
router. A router with no `/app` answers "no such command" and the tab says the
store is not available.

| Command | Proplist or arguments |
|---|---|
| `/app/print` | `=.proplist=.id,name,category,description,project-page,default-credentials,default-network,firewall-redirects,disabled,running,status,ui-url,interface,app-size,data-size,memory-current,cpu-usage,custom` |
| `/app/print` (the target, before a change) | `=.proplist=.id,name ?name=<app>` |
| `/app/print` (following a change) | `=.proplist=name,disabled,running,status,ui-url,interface ?name=<app>` |
| `/app/settings/print` | `=.proplist=disk,lan-bridge,assumed-lan-bridge,router-ip,assumed-router-ip` |
| `/disk/print` | `=.proplist=slot,fs,mounted,free,size` |
| `/interface/bridge/print` | `=.proplist=name` |
| `/ip/cloud/print` | `=.proplist=dns-name` |
| `/app/set` (before an install) | `=numbers=<id> =use-https=yes\|no`: yes only when IP Cloud has a DNS name, since without one the app waits for a reverse proxy that never comes |
| `/app/enable` | `=numbers=<id>`: install (download, network, firewall, start) or start |
| `/app/disable` | `=numbers=<id>`: stop |
| `/app/restart` | `=numbers=<id>` |
| `/app/cleanup` | `=numbers=<id>`: remove, deleting the app's data; needs the name typed |
| `/app/settings/set` | `=disk=<slot>` and `=lan-bridge=<bridge>`, each one the router offered |

## Config Management's import path (measured by cmd/importprobe)

Added by hand on 2026-09-21, and kept out of the counts above. Nothing in the app
issues these yet: they were MEASURED on CHR Test (7.24.4) before any deploy code
was written, because the documentation contradicts itself on two of them. The raw
sentences are in `testdata/fixtures/import/probe-7.24.4.json` and
`oversize-write-7.24.4.json`.

| Command | Arguments, and what was measured |
|---|---|
| `/file/add` | `=name=<n> =type=file`. `!done` carries the new file's id in `ret` |
| `/file/set` | `=.id=<id> =contents=<text>`. **60416 bytes accepted; 61440 refused** with the clean trap `failure: contents too long`. **102400 bytes gets NO trap: the router closes the API connection** (EOF) and every later command on it fails. The cap must be enforced before sending, and a template larger than it is split |
| `/file/print` | `?name=<n>`, for the id and `size` |
| `/file/remove` | `=.id=<id>`, or `=numbers=<name>`: removing by NAME works over the API (no trap, file gone; `m10`, 7.24.4). `backups.Sweep` removes that way, and Config Management's sweep shares it |
| `/import` | `=file-name=<n>`. **The real run is `verbose=no`.** It returns when finished, not before (600 lines, 266 ms, all applied at return). A **runtime** error stops the file at that line with the lines before it applied, and the trap names the line and the command: `input does not match any value of list (/interface/list/member/add (list); line 5)`. `verbose=yes` stops at the same line but its trap drops the line number. A **syntax** error applies nothing: the whole file is parsed first, and the trap is `expected name value (line 7 column 1)` |
| `/import` (dry-run) | `=file-name=<n> =verbose=yes =dry-run=`, or `=dry-run=yes` - both accepted over the API. **Returns no text over the API**: success is `!done` `ret=true`, a syntax error is the trap `found 1 error(s) in import file` with no line. It checks **syntax only** - a reference to a list that does not exist passes - so it cannot see whether an earlier line creates what a later one uses |
| `/execute` | `=script=/import file-name=<n> verbose=yes dry-run =file=<out>`: the ONLY way to get the dry-run's own words back. Writes the console report to `<out>.txt` (CRLF line endings) with `#line N` markers and the error with its line and column. **Console syntax, not API syntax**: in this string `dry-run` is a bare flag, and `dry-run=yes` is "expected end of command" |
| (tag cancel) | Cancelling `/import`'s API tag **stops it mid-file and leaves it half-applied**: 180 of 950 lines after an 80 ms cancel, stable thereafter. A real import is never cancelled on a short timer, and a timeout is recorded as a partial outcome |
| (firewall settle) | Measured by `m14` (7.24.4, `probe-7.24.4-m14.json`): an `/import` that **removes a filter rule and adds its replacement returns before the new rule is in force**. New logins from the address it drops got in at 0, 300 and 700 ms and were dropped from 1 s on, three runs alike; a plain add (the control) is in force at once. A deploy's fresh login therefore waits `firewallSettle` (5 s) after the import: every canned lock-class template opens with exactly that remove, and a login inside the hole disarmed a dead-man over a real lockout |
| `/system/scheduler/add` | `=name=<n> =interval=15s =on-event=/import file-name=<undo>`: the dead-man revert. **First fires after one interval, not at creation** (15 s), and its `/import` of the undo file ran with the API user's rights |
| `/system/scheduler/add` (backup load) | `=interval=20s =on-event=/system backup load name=<n>.backup password=<one-time>`: a dead-man that reverts by loading a backup taken just before the change (`m11`, 7.24.4, destructive). **It runs from a scheduler with no prompt to answer**: fired at 20 s, the router was back at 35 s holding the pre-change state (a marker made before the backup present, one made after gone), and **the scheduler was gone**, because it was added after the backup. The backup file itself remains and must be swept |
| (run-after-reset bootstrap) | Measured by `m12` (7.24.4, destructive): each line wrapped in `:do { <cmd> } on-error={ :log warning "<prefix>bootstrap: line N failed" }` **survives a failing line and logs which one** (the DHCP client a CHR keeps through a reset failed on purpose, and every later line ran); `/certificate add`, `/certificate sign` and `/ip service set api-ssl certificate=` **work inside the script**, so the router came back over api-ssl in 25 s; a closing `:log info "<prefix>bootstrap: done"` marks that the script reached its end. Reset with `no-defaults=yes skip-backup=yes keep-users=yes` |
| `/user/active/print` | Rows carry `address`, `via`, `group`, `name`, `radius`, `when`: `address` is where MikroDash arrives from, as the router sees it |
| `/system/reset-configuration` | `=no-defaults=yes =skip-backup=yes =keep-users=yes =run-after-reset=<file>` (`export-reset-7.24.4.json`). The connection drops; the CHR was back in 20 s. **`keep-users=yes` keeps MikroDash's login, password and all**, so a credential never has to be written into the script. The script **may remove its own file on its first line** - it is loaded before it runs. **A reset destroys certificates**: api-ssl came back enabled with `certificate=none`, and TLS clients got `ssl: no common ciphers`. **The first runtime error aborts the rest of the script**, and nothing reports it at the time: it is only in `/log` afterwards, `system,error,critical: error while running run-after-reset script: <msg> (<cmd>; line N)`. On a CHR a DHCP client on ether1 survives a `no-defaults` reset, so a script adding one fails at that line |
| `/system/backup/save` | `=name=<n> =dont-encrypt=yes` (lab only) - the way back before a reset |
| `/system/backup/load` | `=name=<n>.backup =password=`: restored the lab in 10 s, original certificate included |

## Zero-touch provisioning's bootstrap (measured by cmd/ztpprobe)

RouterOS 7.24.4 on the lab CHR, 2026-09-22. What the call-home script depends on, measured before it was written. The run's sentences stay out of the repository: they carry the CHR's system ID.

| Command | Measured |
|---|---|
| `/system/routerboard/print` | **Absent on a CHR**: the trap is `no such command or directory (routerboard)`. A RouterBOARD answers `serial-number` |
| `/system/license/print` | On a CHR the row has `system-id` and `level`. In script, `[/system routerboard get serial-number]` inside `:do {} on-error={}`, falling back to `[/system license get system-id]`, identifies either kind of device |
| `:rndstr` | `[:rndstr length=24 from="<alphabet>"]` returns 24 characters, and two calls differ: the router makes its own API password |
| `/tool/fetch` (POST) | `url=… http-method=post http-header-field="Content-Type: application/json" http-data="<json>" output=user as-value` sends the body as given and **returns the reply to the script**: `($r->"status")` is `finished`, `($r->"data")` the body. Without the header the body goes as `application/x-www-form-urlencoded`. **An HTTP error raises a script error**, `failure: Status 403, Forbidden (/tool/fetch; line 1)`, catchable with `:onerror` |
| `:deserialize` | `[:deserialize from=json value=($r->"data")]` reads the reply; `($j->"address")` and `($j->"ok")` come back as sent |
| `/interface/wireguard/add` | `=private-key=<base64>` **takes a key MikroDash made**, and the router's `public-key` equals the one Go's `crypto/ecdh.X25519` derives from it. Without `private-key` the router makes one, and a script reads it with `[/interface wireguard get [find name=<n>] public-key]` |
| `/interface/wireguard/peers/add` | `=interface= =public-key= =endpoint-address= =endpoint-port= =allowed-address=<ip>/32 =persistent-keepalive=25s` |
| `/interface/wireguard/add` (listen port) | **A `listen-port` another WireGuard interface already holds makes RouterOS create the interface DISABLED**, with `.about: Listen port already used`; it sends nothing (peer tx 0) and nothing says so unless `.about` is read. Given **no** `listen-port`, RouterOS picks a free one (53513 here) and the interface runs. The bootstrap never names a port: the router only calls out |
| (the tunnel itself, `z8`) | Against `internal/ztp`'s userspace engine, through the CHR's NAT: the handshake completed (the engine saw the router from its translated address), the router's `/tool/fetch` to the server's tunnel address got the reply, the engine saw it from the router's tunnel address, and MikroDash's TCP connects to the API on 8728 and 8729 through the tunnel both succeeded |
| `/ip/service` (several entries) | A router can hold **several entries of one service** (the lab CHR had three `api-ssl`, e.g. per VRF), and `get [find name=api-ssl] address` then fails the whole import: `invalid internal item number (/ip/service/get; line 20)`. The bootstrap walks `[find where …]` ids one at a time |
| (a generated bootstrap, `z10`) | `ztp.RemoteScript`, `/import`ed on the CHR: the import returned `ret=true`; the router enrolled through the tunnel with its identity, model, version, system ID, the token and a 32-character password it made itself; MikroDash then **signed in through the tunnel on 8728 and on 8729 (TLS)** with that password; the enrolment script and its scheduler removed themselves; and the same login from outside the tunnel was refused (`not allowed to login from this address`) |
| `:serialize to=json` | `[:serialize to=json value={"token"="t0k";"serial"=$id;"n"=3}]` gives `{"n":3,"serial":"AB12\"x","token":"t0k"}`: an associative array becomes JSON and quotes in values are escaped. But a value that READS as a number is written as a JSON number, not a string: a serial matching `^[0-9]+E[0-9]+$` (MikroTik serials are hexadecimal, so an `E` between digit runs is ordinary) is read as scientific notation, and a large exponent overflows to `inf`, which is not JSON at all; an all-digits value such as `12345` becomes a bare number the server will not decode into a string. So the enrolment body serializes ONE value at a time through a helper that prefixes a letter to keep it non-numeric, cuts from that letter and drops the fixed `"}` tail (`ztp.jsonValue`); it is still RouterOS doing the escaping, just guarded per value. `options=json.no-string-conversion` keeps every string a string in one call, but it arrived in RouterOS 7.17 and the bootstrap must work on 7.13+ (`:serialize` itself), so the body is guarded value by value. The coercion is recorded by `cmd/ztpprobe` z9; the guard was measured on a RouterOS 7.24.3 unit by running the enrolment script this generator emits with its POST diverted to `/system/note` (exact serial, an empty value, and one carrying a quote and a backslash). `cmd/ztpprobe` z10 imports the generated bootstrap end to end |
| `/system/script/add` + scheduler | A stored multi-line script run by a scheduler **by name** (`on-event=<script>`) ran, then removed its scheduler and **itself**, both gone within 12 s |
| (a quoted `source=`) | A line `/system script add name=… source=<cfgtpl.QuoteROS(text)>` stores the text **exactly** (`\0A` becomes a newline, `\$` and `\"` their characters, `\5B`/`\5D` the brackets) and running it gives the expected output. The generator embeds the enrolment script this way |
| `/user/add` | `=address=<ip>/32` **refuses a login from anywhere else**: `not allowed to login from this address (9)`. Widened to `0.0.0.0/0`, the same login succeeds (the control) |
| `/ip/firewall/filter/add` (script) | `place-before=[:pick [find] 0]` puts the rule first (position 0 of 3); with no rules at all, a plain `add` |
| `/system/scheduler/add` | `=interval=5s =on-event=/system scheduler remove [find name=<n>]`: **a scheduler can remove itself**, gone within 12 s. The bootstrap's enrolment retry ends that way once it succeeds |

## The optional features (Settings -> Features)

Added by hand, and kept out of the counts above, like the sections before it.
Each command runs only while its feature is switched on, and only when somebody
asks or a domain list's interval comes round. Every write command a job sends
spends one of the user's twenty job writes a minute on that router, apart from
the thirty a minute the forms have (#97), and a job that runs out waits for the
next minute.

Domain routing is the one that reads on its own, from the feature loop. The
Wi-Fi history and the watch list read nothing themselves: they read the wireless,
lease and ARP collectors' payloads, which their holds keep running only on the
routers that use them (`internal/server/fleet_holds.go`). Paths are from the RouterOS manual's CLI reference (v7.26). The trace reads
the address list, mangle and route menus only for a viewer granted the Address
Lists, Firewall and Routing pages on that router. It follows A answers through the
`/ip` menus and AAAA answers through the `/ipv6` ones, each family only when the cache
holds an answer of it: a static entry's `address-list` puts a client's AAAA answers on
`/ipv6/firewall/address-list` under the same list name, as `<addr>/128` (measured on
RouterOS 7.25.2, #172; the router's own `:resolve` adds nothing to either list).

| Command | Proplist or arguments | Used by |
|---|---|---|
| `/ip/dns/static/set` | `=.id=*1,*2,...` (up to 100) and the changed properties | bulk edit, fleet sync, domain lists (`internal/server/dnsbulk_api.go`) |
| `/ip/dns/static/remove` | `=.id=*1,*2,...` (up to 100) | the same |
| `/ip/dns/static/add` | one entry a command | the same |
| `/ip/dns/cache/print` | `=.proplist=name,type,data,ttl`, and `?name=<name>` for a trace | cache browser (administrators), route trace (`internal/server/dnstools_api.go`) |
| `/ip/dns/static/print` | the dnsStatic resource's fields | route trace; before a bulk job, a fleet sync (`dnsfleetsync_api.go`) or a domain list's sync (`dnslists_api.go`), and once after a job to confirm it |
| `/ip/firewall/address-list/print` | `=.proplist=.id,list,address,timeout,dynamic,disabled,comment` `?list=<list>` `?address=<addr>` | route trace |
| `/ip/firewall/mangle/print` | `=.proplist=.id,chain,action,dst-address-list,new-routing-mark,passthrough,packets,bytes,disabled,comment` `?dst-address-list=<list>` | route trace, domain routing |
| `/ip/route/print` | `=.proplist=.id,dst-address,gateway,distance,active,disabled,routing-table` `?routing-table=<mark>` | route trace; domain routing, once a minute on a router that feeds the list (`dnsrouting_api.go`) |
| `/ipv6/firewall/address-list/print` | the IPv4 proplist, `?list=<list>` `?address=<addr>` `?address=<addr>/128` `?#\|` `?#&` | route trace, AAAA answers |
| `/ipv6/firewall/mangle/print` | the IPv4 proplist, `?dst-address-list=<list>` | route trace, AAAA answers |
| `/ipv6/route/print` | the IPv4 proplist, `?routing-table=<mark>` | route trace, AAAA answers |
| `/ip/dns/static/print` | `=count-only=` `?address-list=<list>` | domain routing: whether the router feeds the list, every half hour |
| `/ip/firewall/address-list/print` | `=count-only=` `?list=<list>` | domain routing, the list's size |
| `/interface/wifi/capsman/remote-cap/print` | `=.proplist=.id,identity` `?identity=<cap>` | CAP upgrade (`capversions_api.go`) |
| `/interface/wifi/capsman/remote-cap/upgrade` | `=.id=<id>` | CAP upgrade |
| `/caps-man/remote-cap/print` | `=.proplist=.id,identity` `?identity=<cap>` | CAP upgrade, legacy tree |
| `/caps-man/remote-cap/upgrade` | `=.id=<id>` | CAP upgrade, legacy tree |

## Proplists

A proplist is the only thing keeping a credential out of a payload - see
`src/routeros/wifiMenus.js`. Every one of these is part of the port contract.

| Proplist | Used by |
|---|---|
| `=.proplist=.id` | src/index.js |
| `=.proplist=.id,num,interface,direction,src-mac,dst-mac,src-address,dst-address,protocol,ip-protocol,size,tcp-flags,time` | internal/diag/sniffer.go (the sniffer's packet table, without `data`) |
| `=.proplist=running` | internal/server/sniffer.go (the sniffer's own state, so `running` on a frame is the router's answer) |
| `=.proplist=sniffer` | internal/server/sniffer.go (`/system/device-mode`, the gate this app does not own) |
| `=.proplist=.id,.dead,address,active-address,mac-address,active-mac-address,status,comment,host-name,server,dynamic` | src/collectors/dhcpLeases.js |
| `=.proplist=.id,address,identity,board-name,serial,version,base-mac,common-name,state,connected-time,uptime` | src/collectors/capsman.js |
| `=.proplist=.id,bridge,interface,pvid,frame-types,disabled` | src/collectors/vlans.js |
| `=.proplist=.id,bridge,interface,pvid,role,edge,learn,horizon,path-cost,frame-types,disabled,inactive,dynamic` | src/collectors/bridges.js |
| `=.proplist=.id,bridge,vlan-ids,tagged,untagged,current-tagged,dynamic,disabled` | src/collectors/vlans.js |
| `=.proplist=.id,disabled,dynamic,chain,action,comment,src-address,dst-address,protocol,dst-port,in-interface,packets,bytes` | src/collectors/firewall.js |
| `=.proplist=.id,dst-address,gateway,distance,active,dynamic` | src/collectors/wan.js |
| `=.proplist=.id,dst-address,gateway,distance,comment,.flags,active,static,dynamic,connect,bgp,ospf,disabled` | src/collectors/routing.js |
| `=.proplist=.id,interface,status,address,gateway,primary-dns,secondary-dns,expires-after,dhcp-server,disabled,invalid` | src/collectors/wan.js |
| `=.proplist=.id,name,regexp,type,address,cname,forward-to,text,mx-exchange,mx-preference,ns,srv-target,srv-port,srv-priority,srv-weight,address-list,ttl,match-subdomain,comment,disabled,dynamic` | internal/collect/dns.go (the dnsStatic resource's fields) |
| `=.proplist=.id,name,dns-servers,doh-servers,verify-doh-cert,comment,disabled` | internal/collect/dns.go (the dnsForwarder resource's fields) |
| `=.proplist=.id,url,file,ssl-verify,comment,disabled,name-count,match-count` | internal/collect/dns.go (the dnsAdlist resource's fields) |
| `=.proplist=.id,name,authentication-types,wps,ft,ft-over-ds,connect-priority,disabled,comment` | src/routeros/wifiMenus.js |
| `=.proplist=.id,name,band,frequency,width,secondary-frequency,skip-dfs-channels,disabled,comment` | src/routeros/wifiMenus.js |
| `=.proplist=.id,name,bridge,vlan-id,client-isolation,local-forwarding,traffic-processing,disabled,comment` | src/routeros/wifiMenus.js |
| `=.proplist=.id,name,default-name,disabled,running,master-interface,radio-mac,mac-address,configuration,configuration.ssid,configuration.mode,configuration.hide-ssid,configuration.country,configuration.manager,security,security.authentication-types,channel,channel.band,channel.frequency,channel.width,datapath,datapath.bridge,datapath.vlan-id,comment,dynamic` | src/collectors/wifi.js |
| `=.proplist=.id,name,default-name,disabled,running,ssid,mode,band,frequency,channel-width,security-profile,master-interface,hide-ssid,vlan-id,vlan-mode,mac-address,comment,dynamic` | src/collectors/wifi.js |
| `=.proplist=.id,name,group,address,comment,disabled,expired,last-logged-in,inactivity-timeout,inactivity-policy` | src/collectors/rosusers.js |
| `=.proplist=.id,name,local-address,remote-address,rate-limit,only-one,use-encryption` | src/collectors/ppp.js |
| `=.proplist=.id,name,mode,authentication-types,default` | src/collectors/wifi.js |
| `=.proplist=.id,name,policy,skin,comment` | src/collectors/rosusers.js |
| `=.proplist=.id,name,protocol-mode,vlan-filtering,igmp-snooping,dhcp-snooping,fast-forward,priority,ageing-time,mac-address,actual-mtu,mtu,running,disabled,comment` | src/collectors/bridges.js |
| `=.proplist=.id,name,service,caller-id,address,uptime,encoding,session-id,limit-bytes-in,limit-bytes-out,bytes-in,bytes-out` | src/collectors/ppp.js |
| `=.proplist=.id,name,ssid,mode,country,hide-ssid,security,channel,datapath,manager,disabled,comment` | src/routeros/wifiMenus.js |
| `=.proplist=.id,name,state,state-change-time` | src/collectors/wan.js |
| `=.proplist=.id,name,type,running,disabled` | src/collectors/interfaces.js |
| `=.proplist=.id,name,version,build-time,scheduled,size,available,disabled` | src/collectors/packages.js |
| `=.proplist=.id,name,vlan-id,interface,mtu,running,disabled,comment` | src/collectors/vlans.js |
| `=.proplist=.id,packets,bytes` | src/collectors/firewall.js |
| `=.proplist=.id,service-name,interface,disabled,max-sessions,authentication` | src/collectors/ppp.js |
| `=.proplist=.id,src-address,dst-address,protocol,dst-port,orig-bytes,repl-bytes,tcp-state` | internal/collect/connections.go (shared by bandwidth.go); `tcp-state` feeds the Connections List's state pill |
| `=.proplist=.id,supported-bands,action,master-configuration,slave-configurations,name-format,radio-mac,identity-regexp,comment,disabled` | src/collectors/capsman.js, src/routeros/wifiMenus.js |
| `=.proplist=.id,when,name,address,via,group,radius` | src/collectors/rosusers.js |
| `=.proplist=address,gateway,dns-server` | src/collectors/dhcpNetworks.js |
| `=.proplist=address,interface,disabled` | src/collectors/dhcpNetworks.js, src/collectors/wan.js, src/index.js |
| `=.proplist=address,mac-address,interface,status,dynamic,dhcp` | src/collectors/arp.js |
| `=.proplist=board-name,version` | src/index.js |
| `=.proplist=board-name,version,free-hdd-space,total-hdd-space` | src/backups/runner.js |
| `=.proplist=channel,networks,load,nf,max-signal,min-signal` | src/wifiScan.js |
| `=.proplist=cpu-load,total-memory,free-memory,total-hdd-space,free-hdd-space,version,board-name,platform,cpu-count,cpu-frequency,uptime,architecture-name` | src/collectors/system.js |
| `=.proplist=dst-address,gateway,distance,active` | src/index.js |
| `=.proplist=identity,address,board-name,state` | src/collectors/topology.js |
| `=.proplist=interface,address` | src/collectors/interfaceStatus.js |
| `=.proplist=interface,mac-address,uptime,signal,ssid` | src/collectors/capsman.js |
| `=.proplist=interface,ssid` | src/collectors/wifi.js |
| `=.proplist=mac-address,interface,signal-strength,uptime` | src/collectors/topology.js |
| `=.proplist=mac-address,interface,ssid,signal,uptime` | src/collectors/topology.js |
| `=.proplist=mac-address,on-interface,bridge,vid` | src/collectors/topology.js |
| `=.proplist=mac-address,on-interface,bridge,vid,dynamic,local,external,age` | src/collectors/bridges.js |
| `=.proplist=name` | src/backups/runner.js |
| `=.proplist=name,interface` | src/collectors/dhcpLeases.js |
| `=.proplist=name,interface,state` | src/collectors/dhcpNetworks.js |
| `=.proplist=name,mac-address,master-interface,disabled` | src/collectors/topology.js |
| `=.proplist=name,mac-address,rate-up,rate-down` | src/collectors/talkers.js |
| `=.proplist=name,radio-mac,master-interface,cap,disabled,inactive` | src/collectors/capsman.js |
| `=.proplist=name,radio-mac,master-interface,disabled` | src/collectors/topology.js |
| `=.proplist=name,ranges` | src/collectors/dhcpNetworks.js |
| `=.proplist=name,remote-address,remote-as,state,uptime,prefix-count,updates-sent,updates-received,last-error` | src/collectors/routing.js |
| `=.proplist=name,remote.address,remote-address,remote.as,remote-as,comment` | src/collectors/routing.js |
| `=.proplist=name,remote.address,remote.as,local.role,established,uptime,prefix-count,updates-sent,updates-received,state,last-notification,inactive-reason,hold-time,keepalive-time` | src/collectors/routing.js |
| `=.proplist=name,rx-bits-per-second,tx-bits-per-second` | src/collectors/interfaceStatus.js |
| `=.proplist=name,rx-bits-per-second,tx-bits-per-second,running,disabled` | src/collectors/traffic.js |
| `=.proplist=name,size` | src/backups/runner.js |
| `=.proplist=name,type,running` | src/collectors/wan.js |
| `=.proplist=name,vlan-id` | src/collectors/dhcpLeases.js, src/collectors/topology.js |
| `=.proplist=public-address` | internal/collect/system.go (IP Cloud: the whole row carries the Back To Home WireGuard private key) |
| `=.proplist=radio-mac,interface,cap,disabled` | src/collectors/capsman.js, src/collectors/wifi.js |
| `=.proplist=routerboard,board-name,model,serial-number,firmware-type,current-firmware,upgrade-firmware,minimum-firmware` | src/collectors/packages.js |
| `=.proplist=serial-number` | src/backups/runner.js, src/index.js |
| `=.proplist=time,response-time,status,min-rtt,max-rtt` | src/collectors/ping.js |
| `=.proplist=time,topics,message` | src/collectors/logs.js |
| `=.proplist=version` | src/index.js |
