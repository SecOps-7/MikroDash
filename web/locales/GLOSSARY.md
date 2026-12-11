# Translation glossary

The one list every translator and reviewer works from, for all nine languages: de, zh-CN, pt-BR,
es, id, ru, it, uk, pl. The catalogs are `en.json`, `en-go.json` and `public/en.json`; a
translation keeps every key, every placeholder and every piece of markup of its English string.

## Rules for every language

- **Placeholders are untouched.** `{{name}}`, `{{count}}` and the rest stay exactly as written,
  spelled the same, and appear as many times as in English. A literal `{z}` or `{x}` (a map tile
  template) is not a placeholder and also stays verbatim. Word order around them may change.
- **Plurals.** English has `_one` and `_other`. Each language fills the categories CLDR gives it
  (below). A language with one form writes it so that it reads right for any count.
- **No em dash (U+2014) anywhere.** Some English strings contain one; do not copy it. Use a hyphen
  with spaces, a comma or a colon, whichever reads best in the language.
- **Sentence case.** Keep the capitalisation style of the English string: a title stays a title,
  a sentence stays a sentence. Languages that do not capitalise nouns (everything but German) do
  not start to.
- **Keep the edges.** Leading and trailing spaces, newlines, `...` or the single ellipsis
  character, and the punctuation the English ends with are kept, in the language's own form
  (the Chinese full stop, for instance).
- **Markup, `$t(...)` nesting and special characters** in a string stay as they are.
- **Do not reuse a flag pill's meaning.** The five flag pills (below) stay in English, so a
  translated word must not read like one of them: a link that is "down" or a session that is
  "Idle" is not `inactive`, and translating both as "inactive" makes three different states look
  alike.
- **Router data is never translated** and never reaches a catalog: names, comments, log text and
  property values come from the router.
- **Never name a person.** The owner is "the operator" in any string that needs the role.

## Never translated

| Kind | Terms |
|---|---|
| Protocols and services | VLAN, DNS, NAT, DHCP, IP, IPv4, IPv6, WireGuard, OpenVPN, IPsec, PPPoE, PPP, OSPF, BGP, CAPsMAN, SNMP, NTP, SSH, TLS, HTTP, HTTPS, API, MAC, SSID, WPA, Wi-Fi, QR |
| Products | MikroTik, RouterOS, SwOS, WinBox, MikroDash, NetWatch, Torch, Telegram, Pushbullet |
| The five flag pills | `disabled`, `invalid`, `inactive`, `dynamic`, `running`, exactly as RouterOS shows them (lowercase Latin, in every language, including zh-CN, ru and uk) |
| Units | B, KB, MB, GB, TB, bps, kbps, Mbps, Gbps, Hz, MHz, GHz, dBm, ms, s, %, px, MTU, TTL (a number and its unit stay as the English writes them) |
| RouterOS menu paths and properties | `/ip/firewall/filter`, `address-list`, `src-address`, `chain`, `action` and any other word the English writes in code style or as a path |
| RouterOS names, as WinBox shows them | The name of a RouterOS menu, tab or setting used as a label: Chain, Raw, Datapath, Secrets, Script, Realm, Snooping, Mode Config. Log topics: info, debug, warning, error, critical. Protocol states RouterOS reports: the BGP states Idle, Connect, Active, OpenSent, OpenConfirm and Established. Keep them in English, with the English capitalisation, so the page matches what the operator sees in WinBox; a short explanation may follow in brackets where the English word alone would be unclear. Words around them are translated ("Regla Raw", not "Raw Rule"). |
| Account names | `admin`, `noc`, `readonly`, `mikrodash` |
| Font family names | Syne, Geist, Inter, Plus Jakarta Sans, DM Sans, Outfit, Space Grotesk, Sofia Sans, Nunito, Poppins, Montserrat, Raleway, Manrope, Roboto, Open Sans, Lato, Source Sans 3, Work Sans, Fira Sans, JetBrains Mono, Fira Code, Quicksand, Comfortaa, IBM Plex Sans, Oxanium, Orbitron |
| Palette names | Nord, Catppuccin, Mocha, Latte, Dracula, Tokyo Night, Tokyo, Night, Gruvbox, Rose Pine, Dawn, Moon, One Dark, One, Atom One Light, Solarized, Everforest, Kanagawa, Monokai, Monokai Pro, Pro, Material, Palenight, GitHub |

Two notes on the appearance keys. A palette name that sits beside a plain word ("Nord Dark",
"Solarized Light", "Default Dark") keeps the name and translates the plain word ("Dark", "Light",
"Default") using the language's own term for it, in the same order the language needs.
"System UI" is a description and is translated. "Oxanium (Default)" and "Default (Orbitron)"
keep the family name and translate "Default".

Relative-time phrases ("{{n}}m ago") are translated, using the language's usual short form,
because the number is the only part that is data.

## The house term, per language

Where a cell says "keep", the English word stays (as a RouterOS term the operator also sees in
WinBox). A different word in a cell is the one to use everywhere, including in compounds.

| English | de | zh-CN | pt-BR | es |
|---|---|---|---|---|
| bridge | Bridge | 网桥 | bridge | bridge |
| interface | Schnittstelle | 接口 | interface | interfaz |
| firewall | Firewall | 防火墙 | firewall | firewall |
| firewall filter | Firewall-Filter | 防火墙过滤规则 | filtro de firewall | filtro de firewall |
| mangle | Mangle | Mangle | mangle | mangle |
| address list | Adressliste | 地址列表 | lista de endereços | lista de direcciones |
| route | Route | 路由 | rota | ruta |
| lease | Lease | 租约 | lease | lease |
| peer | Peer | 对等体 | peer | peer |
| queue | Queue | 队列 | fila | cola |
| rule | Regel | 规则 | regra | regla |
| router | Router | 路由器 | roteador | router |
| client | Client | 客户端 | cliente | cliente |
| card (a dashboard card) | Karte | 卡片 | cartão | tarjeta |
| page | Seite | 页面 | página | página |

| English | id | ru | it | uk | pl |
|---|---|---|---|---|---|
| bridge | bridge | мост | bridge | міст | bridge |
| interface | antarmuka | интерфейс | interfaccia | інтерфейс | interfejs |
| firewall | firewall | Firewall | firewall | Firewall | firewall |
| firewall filter | filter firewall | фильтр Firewall | filtro firewall | фільтр Firewall | filtr firewall |
| mangle | mangle | Mangle | mangle | Mangle | mangle |
| address list | daftar alamat | список адресов | lista di indirizzi | список адрес | lista adresów |
| route | rute | маршрут | rotta | маршрут | trasa |
| lease | lease | lease | lease | lease | lease |
| peer | peer | пир | peer | пір | peer |
| queue | antrean | очередь | coda | черга | kolejka |
| rule | aturan | правило | regola | правило | reguła |
| router | router | маршрутизатор | router | маршрутизатор | router |
| client | klien | клиент | client | клієнт | klient |
| card (a dashboard card) | kartu | карточка | scheda | картка | karta |
| page | halaman | страница | pagina | сторінка | strona |

More house terms, recorded when a review settled them:

| English | de | zh-CN |
|---|---|---|
| you (formal) | Sie | 您 (never 你) |
| disable | deaktivieren | 禁用 (never 停用) |
| radio | Funkmodul | 射频 (never 无线电, except the pun "radio waves") |
| Wi-Fi | WLAN | Wi-Fi (never WiFi or wifi), except inside router data placeholders such as "Guest WiFi" |
| firewall mark (packet, connection, routing) | Markierung (Paketmarkierung, Markierungsname) | 数据包标记 |
| auto-revert | automatisches Zurücksetzen | 回滚 |
| Up / Down in a traffic graph | | 上行 / 下行 (never 上线 / 下线) |
| the VLAN names a template creates ("Home", "Guest") | stay English, quoted | stay English, quoted |

Notes on the table. `Firewall` in ru and uk stays in Latin script because it is the name of the
RouterOS menu and the page; the ordinary Russian and Ukrainian words (брандмауэр, брандмауер) are
not used. `lease` is kept everywhere except zh-CN because no local term is common among MikroTik
users; the Chinese 租约 is what the September drafts and most Chinese network documentation use.
Other technical words not in the table follow the same rule: use the term network administrators
of that language actually say, and keep the English when they say the English.

## Style, per language

- **de.** Formal address, "Sie" and "Ihr", as in the September draft ("ändern Sie es"). Capitalise
  nouns as German does. Compounds with an English word take a hyphen (Firewall-Filter,
  Bridge-Port). Imperative on buttons ("Speichern", "Abbrechen"). "Schnittstelle" for interface.
  "WLAN" rather than "Wi-Fi": it is the word German speakers and German software use
  (WLAN-Clients, WLAN-Karte).
- **zh-CN.** Simplified Chinese, mainland usage. Full-width punctuation (，。：；？！（）) in
  Chinese text; keep ASCII punctuation inside a Latin or numeric run. A space separates Chinese
  from a Latin word or a number (the draft's convention, common in Chinese tech UIs). Buttons are short verbs (保存, 取消). No sentence-case concern; keep
  Latin words in the case the English has them.
- **pt-BR.** Brazilian Portuguese, informal "você" (or impersonal wording where possible), never
  "tu" and never European forms ("ecrã", "ficheiro"; use "tela", "arquivo"). Imperative on buttons
  ("Salvar", "Cancelar").
- **es.** Neutral Latin American Spanish. Prefer impersonal wording and the infinitive on buttons
  ("Guardar", "Cancelar"); where a second person is unavoidable use "tú", never "vosotros" or
  "usted". Opening question and exclamation marks are required.
- **id.** Standard Indonesian (Bahasa Indonesia baku), "Anda" for "you" when a pronoun is needed,
  and often none. Buttons are bare verbs ("Simpan", "Batal"). Use "klien", "antarmuka", "berkas"
  for file, "pengaturan" for settings.
- **ru.** Formal "вы" in lowercase. Buttons are infinitives or imperatives as the English implies
  ("Сохранить", "Отмена"). Use "ё" where it is correct. The plural forms are one, few, many and
  other; every count of every string needs all four.
- **it.** Informal "tu" is avoided where the sentence can be impersonal; where a pronoun is
  needed use the formal-neutral imperative of "tu" common in software ("Salva", "Annulla"), not
  "Lei". Sentence case, not title case, for headings.
- **uk.** Formal "ви" in lowercase. Buttons are infinitives or imperatives ("Зберегти",
  "Скасувати"). Ukrainian forms and vocabulary, never Russian calques ("налаштування" for
  settings, "завантажити" for download). Four plural categories like Russian.
- **pl.** Impersonal or imperative wording, no "Pan/Pani", no "ty" unless unavoidable ("Zapisz",
  "Anuluj"). Four plural categories: one, few, many, other. Proper Polish diacritics always.

## Plural categories (as Intl.PluralRules reports them)

| Language | Categories | Keys each plural string needs |
|---|---|---|
| de | one, other | `_one`, `_other` |
| zh-CN | other | `_other` |
| pt-BR | one, many, other | `_one`, `_many`, `_other` |
| es | one, many, other | `_one`, `_many`, `_other` |
| id | other | `_other` |
| ru | one, few, many, other | `_one`, `_few`, `_many`, `_other` |
| it | one, many, other | `_one`, `_many`, `_other` |
| uk | one, few, many, other | `_one`, `_few`, `_many`, `_other` |
| pl | one, few, many, other | `_one`, `_few`, `_many`, `_other` |

For `many` in pt-BR, es and it, CLDR uses it for large round numbers (a million, a billion) and
the usual wording is the `other` text. Write it as the `other` text unless the language needs
the "de" preposition ("1 milhão de entradas", "1 millón de entradas", "1 milione di voci").
