# Changelog

All user-visible changes. The format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added
- Docs site: an "On this page" list on the right of a wide screen, marking the section in view. On
  a widget's page every `###` section folds (a setup step per service, the keys of a list
  option), and the example images of its views stand side by side.
- A calendar integration of a service on the dashboard needs only its type: `- type: sonarr`
  takes the one service with a sonarr widget (widget.yaml `services: true` on the list option).
  `service_name` alone picks one of several; the service's `href` comes along for links.
- `provider: <name>` on an entry of a list option, such as a calendar integration
  (`- type: icloud-calendar` with `provider: icloud`): the provider fills the keys the entry leaves out,
  on the server only.
- Docs site: a widget page shows a table of a list option's entry keys (widget.yaml `items:`
  under the option), and an image per `docsImages` entry (the README example with other
  options, such as another `view`) below the first.
- Docs site: a widget's own images (setup screenshots) in `widgets/<id>/docs/` of a widget package
  are published next to its page; the README links them as `![...](docs/<file>.png)`.

### Fixed
- A widget's changed `client.js` reaches the browser at once: the page loads it with a hash of
  the file in its address instead of the widget's version, which a develop checkout keeps while
  the file changes.
- Docs: the providers page no longer says a discovered service takes a provider through a
  label or annotation; it is dropped with a message, as the Docker page says.
- An empty value under settings.yaml `providers` (a placeholder such as `key: ""`) no longer
  keeps every text option from the page: buttons lost their text. Values shorter than three
  characters are no secrets, as error messages already treated them.

### Changed
- A card with a container (or a Proxmox VM, Kubernetes pods) and a `siteMonitor` or `ping` shows
  one status label instead of two: the container state while every check is fine, otherwise the
  worst one ("down" when the site does not answer). Its tooltip lists every check, and a click
  shows the response time of the `siteMonitor` or `ping` after the container's CPU and memory.

## [0.29.0] - 2026-12-14

### Added
- Widget API (API 2): `connection: docker` on an option gives a widget the connection of a docker.yaml
  server (by name, else the service's `server:`, else the only server), as `container:` uses
  it; it stays on the server. The widgets collection's `docker-logs` uses it, so it needs no
  `url` of its own.

### Security
- Wrong passwords behind a reverse proxy are counted per visitor, by the address in
  `X-Forwarded-For` (read from the right, from a private address or settings.yaml
  `trustedProxies`), instead of one count for everyone through the proxy; IPv6 by its /64.
- A limit for all addresses together: after 30 wrong passwords (or codes) within an hour every
  browser that is not known waits, so many addresses gain nothing.
- Known browsers: one that once gave the right password gets a `dash_known` cookie and has a count
  of its own, so someone guessing cannot lock the owner out.
- Wrong tries are forgotten after a day without one.

## [0.28.0] - 2026-11-15

### Added
- Forgot the admin password: **Forgot the password?** on the login page and in the settings page's
  unlock form has the dashboard write a one-time code into its log (15 minutes, once), which sets a
  new password. Every login session and unlocked browser ends; passkeys stay.
- Docs: [First start](https://getdashboard.dev/configuration/first-start.html), the setup wizard
  step by step with screenshots, and what to do without an admin password or when a step fails.

### Fixed
- On a phone, the settings page could be zoomed out and the password forms scrolled sideways: the
  pages are never wider than the window, and fields on touch screens use 16 px text, so iOS no
  longer zooms in when one is tapped.
- On an iPhone, the login page scrolled although it fits, and the page showed between the settings
  page's save bar and Safari's toolbar: on a narrow screen the save bar now has a background
  of its own over the full width, whose colour Safari carries on behind its toolbar.
- A config file saved by the settings page (or by an editor that replaces the file as a whole) was
  no longer watched: later changes to it were not picked up until a restart. Each folder has a
  watcher of its own now.
- Setup wizard: it opens by any host name (it was refused, as no allowed hosts were set yet), and
  the security step fills in that name as the first allowed host. The setup code field shows its
  form, XXXX-XXXX.
- Setup wizard, security step: leaving the password field for the other one no longer swallows the
  click and what is typed next (the step drew itself again under the pointer).

### Security
- Without an admin password yet, the settings page and the setup wizard ask for the setup code
  from the dashboard's log, also on the local network. Before, a private address was enough, and
  a reverse proxy, tunnel or Docker port forwarding that does not pass the visitor's address on
  made a visitor from the internet look local: such a visitor could set the first admin password.

### Changed
- The documentation site has two parts with their own releases and version menus: the
  dashboard's docs (getdashboard.dev, develop at /develop/) and the widgets (getdashboard.dev/widgets/,
  develop at /widgets/develop/). The widgets' home page and the catalogue moved to the widgets
  collection's repository.

## [0.27.0] - 2026-11-14

### Added
- Tabs, more of them: `tabs:` in settings.yaml sets the tab bar's order, an icon per tab and the
  tab that opens without a `#` (`default: true`). Header widgets take `tab:` (a name or a list)
  and show on those tabs only. A `tab` label or annotation puts a discovered group on a tab.
  See [Tabs](https://getdashboard.dev/configuration/tabs.html).
- Settings page: a Tabs section to add, rename, reorder and remove tabs, with their icon and the
  one that opens first. A rename or removal follows into the groups and the header widgets. A
  group's tab is now chosen from the tabs, and a header widget gets "Shown on" boxes.
- The documentation site has a version menu: the release at getdashboard.dev, and what is on
  develop at getdashboard.dev/develop/. It is published by its own repository, dashboard-site.

### Changed
- Widgets on a tab that is not shown no longer ask for data; they do once their tab opens.
- `/api/layout`: `tabs` is a list of `{ name, icon, default }` instead of names (for `custom.js`
  that reads it).

## [0.26.0] - 2026-11-12

### Added
- Settings page, the file editor: keyboard shortcuts. Cmd+/ (Ctrl+/ elsewhere) comments the
  selected lines out or back in (`#` in YAML, `//` in `custom.js`, `/* */` in `custom.css`), Tab and
  Shift+Tab or Cmd/Ctrl+] and Cmd/Ctrl+[ move them right and left, Cmd/Ctrl+S saves. Escape, then Tab, leaves the editor.

### Changed
- Settings page: "Edit as text" on Services, Header widgets, Bookmarks, Docker, Kubernetes and
  Proxmox is now "Advanced edit", which opens the file under Advanced (as do the links to an
  included file) instead of a text view inside the section.

## [0.25.0] - 2026-11-11

### Added
- Settings page, the file editor (Advanced and Edit as text): YAML in colour, and checked while you
  type, as a save would check it, without saving: each problem with its line (a click selects it),
  the line marked in the editor.

### Changed
- Settings page, Advanced: every config file can be chosen and edited as text (all YAML files,
  the files they include, `custom.css` and `custom.js`), not only `settings.yaml`. Download sits
  next to the choice of file instead of in the save bar.
- The icon name `dashboard` is no longer built in: Dashboard's icon is published on Dashboard Icons
  ([dashboardicons.com/icons/dashboard](https://dashboardicons.com/icons/dashboard)), so `dashboard`,
  `dashboard.svg` and `dashboard.webp` load from there like any other name (a bare `dashboard` is
  the png). Without `favicon:` the favicon and app icon are now `dashboard.svg` from there.
- New look for the settings page, the setup wizard and the login page, one design across the three:
  the settings sections in a sidebar (one list to choose from on a narrow screen), lists of entries
  in one frame with hairlines between them, icons to move or remove an entry (named in a tooltip and
  for screen readers), quieter fields and buttons, and the wizard's steps as
  numbered marks on a line.
- The fonts (Manrope, and IBM Plex Mono for `font: plex`) come from the dashboard itself instead
  of Google Fonts: no page loads anything from outside, and they work without internet access.
- Settings page: every section is built the same way: one panel with the section's name and
  what it holds, its entries as cards in it, "No … yet." when there are none, the button to add
  one at the bottom of that panel, and one save bar. Services and Bookmarks no longer spread
  their groups over separate panels.
- Settings page, Widgets: the line "Always installed: …" is gone (the package is listed under
  Installed), the intro no longer repeats how to pin a version (the field's hint says it), and
  the save bar no longer says "Saving installs what is new."
- Settings page: the sections are grouped (Look, Content, Sources, System), with room between
  the groups; on a narrow screen one list, with those group names, replaces the row of buttons.
- Settings and setup pages: buttons, fields and colour swatches are 44 px on touch screens; a
  finished wizard step gets a ✓; a save refused for one field says so next to that field.

### Fixed
- Settings, setup and login pages: with a coloured palette (yellow, amber, lime, green, …) labels,
  links, buttons and status texts fell far below readable contrast (down to 1.9:1), and the edges
  of fields were hardly visible. Text, field edges, the accent and the status colours now take
  the first shade of the palette that is readable in both appearances; the palette still tints
  the page.
- Settings, setup and login pages opened dark for a moment on a light system; they now follow the
  system's appearance from the start.
- Setup wizard: a too short or different admin password was said only after Next; it is now said
  when the field is left.
- Settings and setup pages: choosing a colour, ticking a service or changing a select moved the
  keyboard focus to the top of the page, and a screen reader read the whole section again after
  every change; the focus now stays where it was.
- Import on the settings page ignored homepage files named `.yml`; they count as `.yaml`, as in the
  setup wizard.
- Settings page, Advanced: a file settings.yaml includes could change the admin password, which
  otherwise only changes under Security with the current one; and a settings.yaml with a syntax
  error got "internal error" instead of the error with its line.
- Settings page: General, Groups and Widgets saved over a settings.yaml changed since the page was
  opened (in another tab, the text editor or by hand); such a save is now refused, as the other
  forms already did.
- Settings page: a duration below its minimum (Discovery interval under 5s, Remember login or the
  plugin update check under 1m) is refused with that minimum; before, it was saved and then raised
  with a warning when the dashboard loaded it.
- Settings page, Kubernetes: saving any field of a kubernetes.yaml without `mode:` wrote
  `mode: disabled` into it; the default now stays out of the file, as elsewhere.
- Settings page: the hint under "Stay logged in for" offered 0 ("asks every time"), which the
  dashboard never took; it now gives the minimum, 1m.
- Settings page: a settings.yaml with homepage's `language: zh-CN` showed English, while the
  dashboard uses Simplified Chinese.
- After an import on the settings page, the Services, Header widgets, Bookmarks and server forms
  still showed the files from before, and a save there was refused as a conflict.
- A "Saved" on the settings page no longer stays on when another section is opened.
- An installed widget's `fetch` got `ctx.configDir` as null in the widget worker (only its
  `action` got the config folder); both get it now, as built-in widgets always did.
- settings.yaml: an unknown `language`, `color` or `target` gets a warning and the default, as
  `theme` already did; before, it was passed to the page as it was.
- On the settings page, a `{{DASHBOARD_VAR_…}}` with lowercase letters counted as a variable (shown,
  not hidden), although the dashboard never fills it in; it is now treated as the value it is.
- A `target: hidden-iframe` webhook without an admin password now gets the same warning as an action
  widget: anyone who can open the page can run it.
- A failed check for plugin updates is logged; before, it was silent.
- The widget test in the setup wizard and on the settings page ran an installed widget in the
  dashboard's own process; it now runs in the widget worker, with its time and memory limits.
- settings.yaml `discovery.interval`: a value that is no duration (such as `0`) stopped discovery
  and the page's rebuild; it now gets a warning and 30s, and at least 5s is used.

## [0.24.1] - 2026-11-06

### Docs
- Screenshots of the settings page (General, Services, Groups) in the configuration docs.

## [0.24.0] - 2026-11-06

### Changed (breaking)
- **Docker labels and Kubernetes annotations no longer fill in variables by themselves.** A label
  with `{{DASHBOARD_VAR_*}}` / `{{HOMEPAGE_VAR_*}}` (or `_FILE_`) leaves its service out, with a
  message, unless the server in docker.yaml (or kubernetes.yaml) lists the variable under
  `allowVariables:` (`true`: all). A label could otherwise send any of the dashboard's secrets to
  a server of its own. To keep the old behaviour: `allowVariables: true`.
- **Discovered services cannot run or frame anything.** Options marked `discoverable: false` in
  widget.yaml (the button's `script`, `command`, `user` and `inheritEnv`, with the collection's
  next release), framed options (the iframe's `src`), `provider:` and `service_group` /
  `service_name` are dropped from a label, with a message, and `target: hidden-iframe` opens as a
  link. Put such services in services.yaml.
- **The widget worker's environment leaves out `DASHBOARD_VAR_*` and `DASHBOARD_FILE_*`** (and
  `HOMEPAGE_`): an installed widget could read them all before. A button with `inheritEnv: true`
  no longer passes them to its script; put the value in its command
  (`command: TOKEN={{DASHBOARD_VAR_TOKEN}} scripts/deploy.sh`), or run widgets in the process with
  `DASHBOARD_WIDGET_ISOLATION=off`.

### Added
- **Every config file on the settings page**: sections for services, header widgets, bookmarks,
  Docker, Kubernetes, Proxmox and `settings.yaml` (Advanced) show the file as text, also the files
  it includes, and save it checked, with earlier versions to go back to. Forms follow.
- The settings page has fields for the rest of settings.yaml: description, favicon, start URL,
  base, instance name, header/card/block/font/icon/bookmark styles, the background and frosted
  cards, layout switches and columns, quick launch, app icons and shortcuts, the plugin and
  discovery intervals and the log folder; Security is a section of its own. A save writes only
  what changed. `providers` and `blockHighlights` are edited under Advanced.
- **Groups on the settings page**: the `layout` block per group (arrangement, columns, tab, icon,
  title, folding, equal heights, icons only; nested groups too) and the order of the groups.
- **Widget packages on the settings page**: the `plugins` list (git, npm or a folder, with subdir
  and only), what each is pinned to, the widgets collection it extends, and buttons to install
  again or update to the newest.
- **Services as a form on the settings page**: groups, nested groups and services, renamed,
  moved, added and removed, with every service key; comments, widgets and `!include`s stay as
  written. Discovered services are listed.
- A service's widgets on the settings page: a form per widget from its `options:` in widget.yaml,
  with a test button that runs it as the dashboard would; secret options stay hidden.
- **Header widgets as a form on the settings page**, with the same widget forms.
- **Bookmarks as a form on the settings page**: groups and bookmarks, moved, added and removed.
- **Docker, Kubernetes and Proxmox as forms on the settings page**, each with a connection test
  (Kubernetes also counts the services discovery finds); the Proxmox token secret stays hidden.
- `custom.css` and `custom.js` can be edited under Advanced on the settings page.
- Icon fields on the settings page show a preview and suggest the files in `config/icons` and the
  icons already in use.
- **homepage's files can be imported from the settings page** (Advanced), checked first; the admin
  password, login and allowed hosts stay. Each text editor downloads its text.
- The settings API reads and saves the config files (`/api/settings/files`), behind the admin
  password: secrets as tokens, every save checked first, refused when the file changed since.
- The settings page keeps the previous version of a file it saves, under `.history/` in the
  config folder (the last ten per file).
- `discoverable: false` for an option in widget.yaml: taken from the YAML config only.
- The log warns when `allowedHosts` is `"*"`: DNS rebinding is then no longer stopped.
- A widget instance runs at most 30 new sets of params a minute (a weather widget's coordinates
  from the page); more get an error until the minute is over, so a visitor cannot make unlimited
  calls on an API key.
- At most 500 open event streams (`/api/events`), 50 per address; more get a 503. The server
  sets its header and request timeouts explicitly (20 s and 30 s).
- A symlink in a widget's `assets/` or in the config's `icons/` that points outside that folder
  is no longer served.
- The page's CSP no longer allows `'unsafe-inline'` scripts: its own script runs by a nonce. A
  `custom.js` that adds inline `<script>` elements or `onclick="..."` attributes has to use
  `addEventListener` (or a file) instead.

## [0.23.0] - 2026-11-06

### Changed (breaking)
- **`DASHBOARD_ALLOWED_HOSTS` (and `HOMEPAGE_ALLOWED_HOSTS`) are no longer read.** Put the names
  under Allowed hosts on the settings page (open it by the IP address to get there), or in
  `allowedHosts` in settings.yaml; the log says so while the variable is still set.
- **The action password is the admin password, in settings.yaml only.** `DASHBOARD_ACTION_PASSWORD`
  and `DASHBOARD_ACTION_PASSWORD_FILE` (0.22.0) are no longer read, nor is any other variable for
  it: the password is `adminPassword` in settings.yaml, as a scrypt hash only. Set it on the
  settings page (from the local network while there is none yet), in the setup wizard, or with
  `node src/hash-password.mjs`; the log says so while a variable is still set.

### Added
- **A login page:** `login: true` in settings.yaml asks for the admin password before the page
  opens. A session lasts a week (`login: { remember }`) and each visit moves its end on; sessions
  live on the server (`.sessions.json`, hashes only), last through a restart, and end with a logout
  (in the footer) or a new admin password. Logged in, buttons ask nothing more but those with
  `confirm: always`.
- **A settings page** (the gear in the footer): settings.yaml's look, security and switches, and
  the admin password (a new one needs the current one). It keeps the file's comments and other
  keys. It opens with the admin password (a login counts); without one yet, the local network sets
  one first.
- **Passkeys** next to the admin password, over HTTPS: add them on the settings page; they log in,
  open the settings and confirm buttons. Bound to the host name they were made on; stored in
  `.passkeys.json` (public keys only). The texts now say "authentication" where a passkey works too.
- Durations take days too: `7d`.

- **`allowedHosts` in settings.yaml**: the host names the dashboard answers; the settings page
  adds and removes them. A change counts at once; the page for a refused host names the line to add.
- The setup wizard's security step sets all three: the admin password (required; only its hash is
  written), the login page or only some presses, and the allowed hosts. Its Docker part is gone
  (the Docker step covers it).
- **Setup wizard on a first start.** An empty `/config` no longer gets the example config with
  services that do not exist: the page opens a wizard that asks for a title, language, theme and
  colour; checks the Docker servers it can reach (with the error, and servers or socket proxies to
  add); lists the running containers with the widget that fits each image and its address
  (with a Test button), and takes over homepage's files; shows the security settings with the lines
  to add (and makes the action password's hash); and then writes the YAML files. It answers the
  local network straight away and anyone else after the code in the log. Widget API 2 gets
  `images` in widget.yaml for images whose name differs from the widget's id.
- **Develop builds:** every change on the `develop` branch is published as
  `ghcr.io/stefanrenne/dashboard:develop` (version `develop-<sha>`), which installs the widgets
  collection from its `develop` branch. `latest` and the version tags stay on releases, which are
  tagged on `main` only.

### Changed
- The footer in three parts: the appearance on the left; hidden cards, the version and refresh in
  the middle (a row of its own on a phone); lock or log out and settings on the right.

### Removed
- The colour picker in the footer: the settings page sets the colour, in settings.yaml. A colour
  picked there in a browser before no longer counts.

## [0.22.0] - 2026-11-04

### Added
- After a button's action the other widgets and status labels on its card ask again, dimmed
  until they answer: right away, and after 5 and 30 seconds. A button that updates containers
  next to a widget that counts updates shows the new count at once, not after its refresh.
- **Action password:** with `DASHBOARD_ACTION_PASSWORD` (or `DASHBOARD_ACTION_PASSWORD_FILE`;
  plain text or a `scrypt:` hash from `node src/hash-password.mjs`), presses that run something ask
  for it first: buttons with `user: root` (`confirm: none` turns it off), entries with
  `confirm: password` or `confirm: always`, `target: hidden-iframe` webhooks and
  `POST /api/plugins/sync`. A correct password unlocks that browser for 15 minutes
  (`actions: { remember }` in settings.yaml) through an HttpOnly cookie; the lock in the footer
  locks it again. The dialog is filled by password managers. Five wrong tries from one address
  start a wait of 30 s, doubled each time. Scripts inside the container (127.0.0.1 without a
  proxy header) are not asked. Without the variable nothing changes, and the configuration
  messages name the buttons that would ask. Widget API 2 gets `confirmWhen` in widget.yaml.

### Removed (breaking)
- Widget API 1. A widget with `apiVersion: 1` is no longer loaded; the configuration messages
  name it and what to change: `apiVersion: 2`, and `hd-` to `dash-` in its `client.js` (element,
  events, `--hd-*` properties, `#hd-mask`). Every widget of the collection is on API 2 since its
  0.13.0, as is the widget example.

## [0.21.0] - 2026-11-04

### Changed (breaking)
- **Security:** host names are checked by default. Without `DASHBOARD_ALLOWED_HOSTS` the dashboard
  answers `localhost` and IP addresses only; a host name (also the one a reverse proxy passes
  on) gets a page that says which line to add. Set `DASHBOARD_ALLOWED_HOSTS` to the names you open
  it by, or `*` for the old behaviour. This stops DNS rebinding, which could otherwise press the
  dashboard's buttons through a viewer's browser.

## [0.20.1] - 2026-11-04

### Fixed
- **Security:** a request with a broken path (`/%E0%A4%A`) or a request target that is no URL
  ended the dashboard's process, so anyone who could reach it could take it down. Such a request
  is now a 400, and no failing request can end the process any more.

## [0.20.0] - 2026-11-04

### Added
- The icon name `dashboard` shows Dashboard's own mark, built in: for a service, a bookmark, a
  group, `favicon` or a widget's icon option.

### Changed
- The docs' Migration section is replaced by a guide for moving from homepage, From homepage under
  Configuration; what changed per version stays in this file.

## [0.19.0] - 2026-11-03

### Changed (breaking)
- **Homelab Dashboard is now Dashboard**, at getdashboard.dev, with a mark of its own (also the
  default favicon). The image is `ghcr.io/stefanrenne/dashboard`, the repositories
  `stefanrenne/dashboard`, `dashboard-widgets` and `dashboard-widget-example`.
- `{{HD_VAR_*}}`/`{{HD_FILE_*}}` and every `HD_*` environment variable are `DASHBOARD_*`; Docker
  labels `homelab.*` are `dashboard.*`, Kubernetes annotations `homelab.dev/*` are
  `getdashboard.dev/*`; buttons send `X-Requested-With: dashboard`. The Migration section of the
  configuration docs lists every change.

### Added
- Widget API 2: the page's names become `dash-<id>`, `dash-widget-*`, `dash-search-*`,
  `--dash-*` and `#dash-mask`. Widgets of API 1 keep working with their `hd-` names.

## [0.18.0] - 2026-11-03

### Removed
- `providers.yaml`: providers stay under `providers:` in `settings.yaml`, with their keys and
  passwords from `{{HD_VAR_*}}` or `{{HD_FILE_*}}`. The Providers page in the docs explains how.

## [0.17.0] - 2026-11-03

### Added
- `providers.yaml`: accounts (keys and logins) in a file of their own, used with `provider: <name>`
  as `settings.yaml`'s `providers:`. The dashboard warns while every user can read it. The docs
  have a Providers page under Configuration.

## [0.16.0] - 2026-11-03

### Changed
- Filters have a page of their own in the docs, under Configuration.
- `container.healthy` and `container.unhealthy` are gone with the widgets collection 0.12.3: use
  `container.attention`, true while the container is unhealthy, stopped or not found
  (`filter: container.attention == false` hides a card while all is well).

### Added
- `ping.<name>` and `siteMonitor.<name>` in a `filter:` read the service's `ping:` and
  `siteMonitor:` checks, as `container.<name>` reads `container:`: `filter: ping.attention`
  hides a device while it does not answer.

## [0.15.1] - 2026-11-02

### Changed
- The footer's "hidden" counts whole cards only: a widget its own filter hides is no longer
  counted, and stays hidden when the hidden cards are shown.

## [0.15.0] - 2026-11-02

### Added
- `filter:` on a service widget hides that widget instead of the card, such as an update button
  that only shows while there are updates. It reads the same attributes as the service's filter,
  and the footer's "hidden" counts it.
- While filters hide cards, the footer says how many ("3 hidden"); a click shows them, dimmed,
  and a search finds them then too.

### Fixed
- A filter on a widget without a server.js (such as `datetime`) is evaluated when the page
  loads: such a card stayed hidden whatever its filter said, and its emptied group stayed.

### Changed
- Only releases are published as images: `latest` is the newest release, no longer every push
  to `main` (a `main-<sha>` version in the footer). A tag must be on a commit on `main`; the
  weekly rebuild rebuilds the newest release.
- CI tests against the newest release of the widgets collection; the Pages build checks every
  code block with Rouge, the site's highlighter.
- The widget images on the docs site are photographed in the light appearance, as the site is.

## [0.14.0] - 2026-11-02

### Added
- `container.<name>` in a service's `filter:` reads the service's `container:` status check, so
  `filter: container.healthy` hides a card while its container's Docker healthcheck is healthy
  (`container.unhealthy` and `container.status` too). Needs the widgets collection with
  `docker` 1.6.0 (collection v0.11.0, which this version updates to by itself); with an older one
  the card stays visible.

### Changed
- Every widget page on the docs site has an example image: widgets that need a special service
  (apcupsd, game servers, ...), other options than their README example, or another page or
  camera now get one too.

## [0.13.0] - 2026-10-31

### Changed
- An attribute in widget.yaml can take its value from the widget's result with `from:` (a block
  key, `@attention`, `@status` or `@rows`), so widgets publish filter attributes without code.
- Widget pages on the docs site: "Display fields" (and the example lists them as `fields:`),
  "Configuration options", and one "Filter attributes" section. The docs no longer name the
  dashboard version a feature needs.

## [0.12.1] - 2026-10-31

### Changed
- `widget.<name>` in a service's `filter:` reads the attributes of all the service's widgets
  together (the first widget on the card that publishes it counts), so one expression works
  with one widget or several. With a single widget nothing changes; `widgets[n].<name>` and
  `widgets.<type>.<name>` still read one widget.

### Fixed
- The docs showed `\|\|` for `||` in the filter table.

## [0.12.0] - 2026-10-31

### Added
- `filter:` on a service hides its card while an expression on its widgets' attributes is true,
  e.g. a Shelly only while a firmware update waits: `filter: widget.update == false`. A group
  with only hidden cards is hidden too. Widgets publish such attributes through a new
  `attributes:` in widget.yaml (widget API 1, backward compatible).

## [0.11.0] - 2026-10-31

### Changed
- The documentation site is reorganised like homepage's: Home, Configuration (a page per config
  file, plus Images with every icon provider and Custom CSS & JS), Widgets (every widget, split
  into service and header widgets, each page with an example image) and Extend (a local or a
  remote widget, API reference, security). Old addresses redirect to their new page.
- A shorter README and new screenshots that show many more widgets.
- A refused login (401/403) on a card now says to check the key or password, not only "key".

### Added
- A warning for `{{NAME}}` in the config that the dashboard does not fill in (only
  `{{HD_VAR_*}}`, `{{HD_FILE_*}}` and homepage's forms are), with the form that works:
  `{{SHELLY_PASSWORD}}` reached the service as written, as a wrong password.

## [0.10.2] - 2026-10-25

### Changed
- A status label shows a small spinner until its first result, instead of a dot.

## [0.10.1] - 2026-10-25

### Fixed
- After a plugin update, widgets briefly failed with "Cannot find module" because the old
  version's folder was removed before the new one was live. It is removed afterwards now.
- A container recreated with its old environment copied over (Portainer's Recreate) reported the
  old version. The image now keeps its version in a file, which wins over `HD_VERSION`.

## [0.10.0] - 2026-10-25

### Changed
- The action result dialog: a × in the corner instead of a Close button, and a copy icon in the
  corner of the output that shows on hover (always on touch screens).

### Added
- Widget API: `showResult: 'failure'` in `hd-widget-action` shows the dialog only when the action
  failed (and no running toast), and the element gets `actionResult` with how it went. The
  collection's `button` uses it for a spinner and a check.

## [0.9.0] - 2026-10-25

### Added
- `HD_ALLOW_ROOT_SCRIPTS=true` lets a `button` widget with `user: root` (widgets collection
  0.6.0) run its script as root in the container, for files that must stay owned by root. Off by
  default; the image gets sudo and a fixed runner (`/usr/local/bin/hd-root`) for it.

## [0.8.1] - 2026-10-25

### Added
- A "Copy output" button in the result dialog of a widget action (the button widget's script
  output), in every language; it says "Copied" when it worked.

## [0.8.0] - 2026-10-25

Pairs with the widgets collection 0.5.0, which has the `button` widget.

### Added
- Widget actions (widget API 1): a widget's server.js may have `action(ctx)` next to `fetch`,
  started when its client.js sends `hd-widget-action` (a button press). The page shows the result
  in a dialog with the status, exit code and output; one run at a time per widget, secrets
  scrubbed from the output. `ctx.configDir` gives widgets the config folder.
- The image has bash, curl, jq, docker-cli and docker compose, for the scripts the collection's
  `button` widget runs, so a separate webhook container is no longer needed.

## [0.7.3] - 2026-10-25

### Changed
- The footer reads `core v0.7.3 | widgets v0.4.1`: the widgets collection is called "widgets",
  and each version links to its GitHub release or commit (an npm plugin to its npm page). A
  plugin from elsewhere, or from a URL with credentials, gets no link.

## [0.7.2] - 2026-10-25

### Changed
- The version (and each plugin's) is shown in the footer by default, as in homepage;
  `hideVersion: true` hides it. With the version shown the dashboard asks GitHub once a day for
  a newer release; `disableUpdateCheck: true` turns that off.
- The image of a release commit names itself after the release (`0.7.2`), also as `latest`,
  instead of `main-<sha>`.

## [0.7.1] - 2026-10-25

### Changed
- A container, VM or pod label opens its stats above the card's widgets instead of below, without
  the state block (the label shows it), as in homepage. With the widgets collection 0.4.1 a
  container shows RX and TX too.

## [0.7.0] - 2026-10-25

### Added
- `pluginUpdateInterval` in settings.yaml (default `1h`, `false` turns it off): plugins on
  `#latest` or a branch, such as the widgets collection, are checked for a newer version and
  updated when there is one. Before, a `#latest` stayed at the release it was installed with.

## [0.6.2] - 2026-10-25

### Fixed
- An installation that had the widgets collection locked at 0.3.0 kept it after the update, so
  the service fields lost their widgets (`unknown widget type "docker"`). The collection's
  `#latest` now moves on by itself when it is locked below the release the dashboard needs.
- `plugins:` with every entry commented out is an empty list again, not "expected a list".

## [0.6.1] - 2026-10-25

### Fixed
- A plugin folder that cannot be removed (written by another user, for example by an earlier run
  as root) no longer stops the dashboard from loading: it is a warning to delete it by hand. The
  image's entrypoint, started as root, gives `/config/plugins` to the `node` user first.
- When the first load fails, pages answer 503 with a hint to the log instead of an error per
  request.

## [0.6.0] - 2026-10-25

Needs the widgets collection 0.4.0 (installed by default at its newest release), which now holds
every widget, also the ones that were built in.

### Added
- `hideVersion: false` also shows the installed plugins in the footer, each with its version:
  the widgets collection's release (`homelab-dashboard-widgets v0.4.0`), an npm version, a short
  commit for a branch. Only names and versions, never a source URL.

### Changed
- The built-in widgets (`datetime`, `greeting`, `logo`, `search`, `resources`, `iframe`,
  `custom-api`, `kubernetes`, and `http-status`, `ping`, `docker`, `kubernetes-pods`, `proxmoxvm`
  behind `siteMonitor:`, `ping:`, `container:`, `app:` and `proxmoxNode:`) moved to the widgets
  collection, with the same types and options. They now run in the widget worker thread. The first
  start downloads the collection, so it needs network access once.
- An `only:` list for the widgets collection in `settings.yaml` always keeps the five widgets
  behind the service fields.
- A service field whose widget is missing says it comes with the widgets collection.

## [0.5.0] - 2026-10-25

Needs the widgets collection 0.3.0 (installed by default at its newest release), which now holds
openmeteo, openweathermap and stocks and a widget for every service homepage supports.

### Added
- `description` and `favicon` in settings.yaml, as in homepage: the meta description and the
  browser tab icon, written into the page itself.
- `startUrl` and `pwa` (`icons`, `shortcuts`), as in homepage: a web app manifest at
  `/site.webmanifest`, so the dashboard installs as an app with its palette's colour.
- `background` as a map (`image`, `blur`, `saturate`, `brightness`, `opacity`) and `cardBlur`,
  as in homepage. `background: <url>` keeps working.
- Tabs: `layout.<group>.tab` for service and bookmark groups, as in homepage, with a tab bar and
  an address per tab (`#media`). Groups without a tab show on every tab.
- Nested groups in services.yaml (an entry whose value is a list), as in homepage, with their
  layout inside the parent's layout.
- Bookmarks as icons only (`layout.<group>.iconsOnly`, `bookmarksStyle: icons`) and category
  icons before group titles (`layout.<group>.icon`), as in homepage.
- Icons: `mdi-…` (Material Design Icons) and `sh-…` (selfh.st), a colour suffix for `mdi-`
  and `si-` icons (`mdi-flask-#f0d453`), and `iconStyle: gradient|theme`, as in homepage.
- `fullWidth`, `maxGroupColumns`, `maxBookmarkGroupColumns`, `useEqualHeights` (global and per
  group), `disableCollapse` and `groupsInitiallyCollapsed`, as in homepage.
- Groups follow the order of the `layout` block (which may also be a list), with bookmark
  groups placed between service groups where the block lists them, as in homepage.
- `headerStyle: underlined` and `boxedWidgets`, `cardStyle: hairline`, `blockStyle: refined` and
  `font: plex` / `plexData` (IBM Plex Mono), as in homepage.
- `statusStyle: dot|basic` for the status labels, in settings.yaml and per service, as in homepage.
- Block highlighting: `highlight:` on a widget entry (numeric and string rules per block key) and
  `blockHighlights.levels` for the colours, as in homepage.
- Quick launch, as in homepage: start typing anywhere to find services and bookmarks, open a typed
  address or search the web (`quicklaunch:` with `searchDescriptions`, `provider`,
  `hideInternetSearch`, `hideVisitURL`, `mobileButtonPosition`). The search widget gains the
  `baidu` and `brave` providers.
- `showStats`, in settings.yaml and per service: container stats open from the start, as in homepage.
- `providers` in settings.yaml: shared keys and logins that widget entries use with
  `provider: <name>`, as in homepage. Provider values never reach the browser.
- Discovery labels: homepage's index notation (`homelab.widgets[0].type`,
  `homelab.widget.mappings[0].label`), `target`, `statusStyle` and `showStats`, and labels per
  dashboard with `instanceName` (`homelab.instance.<name>.href`), as in homepage.
- `hideVersion: false` shows the version in the footer, with a daily check for a newer release
  (`disableUpdateCheck` turns that off). Hidden by default, unlike homepage.
- `disableIndexing`: a robots meta tag and a `/robots.txt` that disallows crawlers, as in homepage.
- `base` for running behind a reverse proxy under a sub path, as in homepage. The page now asks
  for its data and widget code with relative URLs.
- `custom.css` and `custom.js` in the config folder are loaded after the page's own, as in homepage.
- Twelve more languages, homepage's set: Catalan, Hebrew (right to left), Croatian, Hungarian,
  Italian, Norwegian Bokmål, Portuguese, Russian, Swedish, Vietnamese and Chinese (simplified and
  traditional; `zh-CN` works too). Widgets of the collection fall back to English until translated.
- `logpath` and `LOG_TARGETS`: a rotated log file (10 MiB, five files), as in homepage. Without
  `logpath` the log stays on stdout only.
- Search suggestions (`showSearchSuggestions`, `suggestionUrl`) in the search widget and quick launch,
  as in homepage; the server asks the search engine because of the page's CSP.
- Resources widget (1.4.0): `cputemp` (with `tempmin`, `tempmax`, `units`), `uptime`, `network`,
  `expanded` and `diskUnits`, as in homepage. A bare `refresh` of 1000 or more is milliseconds,
  homepage's form; a smaller number stays seconds.
- Greeting widget: a line of text in the header (`text`, `text_size`), as in homepage.
- Logo widget: the dashboard's own mark or any icon, as in homepage. Widgets can declare
  `type: icon` options, resolved like service icons.
- Weather (`openmeteo`, `openweathermap`) and `stocks` (Finnhub) header widgets, as in homepage.
  They are in the [widgets collection](https://github.com/stefanrenne/homelab-dashboard-widgets),
  which the dashboard installs by default: widgets for an outside service live there, not
  among the built-in ones.
- Kubernetes widget: CPU and memory of the cluster and per node (metrics-server), as in homepage.
- homepage's widget name `customapi` works (as `custom-api`); widgets can declare such `aliases`.
- Weather widgets without `latitude`/`longitude` use the viewer's location (HTTPS), as in homepage.
  Widget API: `params:` in widget.yaml, the `hd-widget-params` page event and `ctx.params`.
- Widget API: `ctx.fetch(url, { insecure: true })` accepts a self-signed certificate (for an
  option the user turns on), and cookies are kept apart (`headers.getSetCookie()`).
- Docker over TLS: `tls: { caFile, certFile, keyFile }` for a server in docker.yaml, as in
  homepage, for discovery and `container:` status. Widget API: `ctx.fetch(url, { tls: { ca,
  cert, key } })`.
- `weight` for services in services.yaml, as in homepage.
- Widget options can point to another service with `service_group` and `service_name`, as
  homepage's calendar integrations do; that service's widget options fill them in, on the server.
- Docker Swarm: `swarm: true` for a server in docker.yaml, as in homepage. Discovery lists the
  services (labels from `deploy.labels`), and `container:` shows a service's running tasks
  against its replicas.
- Proxmox: `proxmoxNode`, `proxmoxVMID` and `proxmoxType` on a service with `proxmox.yaml`, as in
  homepage: the VM's or container's state, CPU and memory. Also as homepage's `proxmoxvm` widget.
- Kubernetes outside the cluster: `mode: default` in kubernetes.yaml reads a kubeconfig, as in
  homepage (`kubeconfig:`, `$KUBECONFIG` or `~/.kube/config`; a token, client certificate or
  password, no credential plugins), for discovery and the kubernetes widget.
- Kubernetes discovery of Traefik IngressRoutes (`traefik: true`) and Gateway API HTTPRoutes
  (`gateway: true`), as in homepage, with a link from their host when `href` is not set.
  `ingress: false` skips Ingresses.
- Kubernetes pod status per service: `app`, `namespace` and `podSelector` (and `external`), as in
  homepage, with the pods' state, CPU and memory on a click; discovered Ingresses and routes get
  it too. Built-in `kubernetes-pods` widget.
- Installed widgets run in a worker thread with a memory limit (`HD_WIDGET_MEMORY_MB`, default
  256): a widget that hangs or leaks no longer stops the dashboard. `HD_WIDGET_ISOLATION=off` turns
  it off.
- `npm run new-widget -- <id>`: a new widget package from the template, renamed to your id.
- `HD_WATCH_POLL=<seconds>`: check the config files for changes that often, for a config folder on
  a network share. When the folder cannot be watched at all, it is checked every 5 seconds.
- `HD_ALLOWED_HOSTS` (and homepage's `HOMEPAGE_ALLOWED_HOSTS`): only the listed host names get
  an answer, against DNS rebinding. Off until set.
- Built-in `iframe` widget, as in homepage: another page in a frame on a card. Only the origins
  of configured frames are allowed in the page's Content-Security-Policy. For widget authors:
  `frames` in widget.yaml.

### Changed
- A group with `header: false` follows the previous group at card spacing, as in homepage, and
  groups have no padding below their cards (homepage's `pb-0`).
- Services in a group are ordered by weight, as in homepage: a services.yaml service weighs
  (its position + 1) × 100 unless it sets `weight`, a discovered one its `weight` label or 0,
  ties by name. Discovered services without a weight now come before the YAML ones; give them
  a `weight` label (e.g. `"1000"`) to keep them at the end.
- `si-…` icons follow the theme instead of showing in black (invisible on the dark theme).

## [0.4.0] - 2026-10-24

### Added
- `!include <file>` in the config files: `- Media: !include services/media.yaml` puts the YAML
  of another file at that spot. Lists are joined, includes nest, saving an included file
  reloads the page, and problems are shown with the file and path. See
  [Including other files](https://stefanrenne.github.io/homelab-dashboard/configuration.html#including-other-files).

### Fixed
- Old plugin versions piled up in `plugins/`: after each sync the folders the lock file no
  longer points at (older versions, removed sources) are deleted.
- A failed plugin update (offline, a broken release) dropped the plugin; it now keeps the
  version that worked and shows the error.

## [0.3.0] - 2026-10-24

### Added
- The [widgets collection](https://github.com/stefanrenne/homelab-dashboard-widgets) is always
  installed at its newest release; sources under `plugins:` extend it. Listing that repository
  yourself (pinned, or with `only:`) replaces the default.
- A mounted `/var/run/docker.sock` works by itself: no docker-socket-proxy, `--group-add` or
  `docker.yaml` needed (a proxy is still the safer choice).
- Documentation site: [stefanrenne.github.io/homelab-dashboard](https://stefanrenne.github.io/homelab-dashboard/),
  with a page per widget (built-in and the widgets collection): setup, fields, options and an example.
- A Docker Compose example with a healthcheck in the quick start.
- [homelab-dashboard-widget-example](https://github.com/stefanrenne/homelab-dashboard-widget-example):
  a complete widget repository (tests, CI releases, Dependabot) to start your own widget from.

### Changed
- The image starts as root to set up the Docker socket's group, then runs the dashboard as
  `node`. With Kubernetes `runAsNonRoot: true`, also set `runAsUser: 1000`.
- `examples/widget-template`: block keys, a clear error for a missing number, labels in all
  five languages.

## [0.2.0] - 2026-10-24

### Added
- `#latest` for git plugin sources: installs the newest release tag and locks it, so the
  widgets collection no longer needs an explicit version in `settings.yaml`.

### Changed
- The image runs on Node.js 24 (LTS) instead of 22.

## [0.1.0] - 2026-10-24

### Added
- YAML configuration: settings, services, header widgets, bookmarks, Docker and Kubernetes,
  with `{{HD_VAR_*}}`/`{{HD_FILE_*}}` variables and hot reload.
- Built-in widgets: datetime, resources, search, http-status, ping, docker, custom-api.
- Third-party widgets from git, npm or a local folder, pinned in `plugins/plugins.lock.yaml`.
- Docker label and Kubernetes Ingress discovery.
- Dashboard in five languages with dark, light and auto theme.
- Docker image for amd64 and arm64 on ghcr.io/stefanrenne/homelab-dashboard.
- homepage look: Manrope, Tailwind colour palettes, status labels in the card corners
  (response time, "down", container state; click a container label for its stats), rows for
  queues and lists, an error box per widget, and footer buttons for theme, colour and refresh.
- homepage compatibility: `homepage.*` Docker labels, `gethomepage.dev/*` annotations,
  `{{HOMEPAGE_VAR_*}}`, bare icon names, `ping` with a URL, `target: hidden-iframe`, and per
  widget `refreshInterval`, `fields` and `hide_errors`.
- custom-api: `display: list`, `remap`, `prefix`, `suffix`, `format`, `body`.
- Accessibility (Apple HIG audit): status labels 11px instead of 8px, status colours at 4.5:1 or
  more in both appearances, no thin weights, all text in rem so it follows the browser text
  size, larger targets for labels and footer buttons, Reduce Motion and Increase Contrast,
  meters exposed to screen readers, and headings kept for screen readers when hidden.
- The search box filters services as you type; Enter opens the only match or searches the web.
- Appearance can go back to following the system (light / auto / dark).
- Block labels wrap to two hyphenated lines instead of being cut off; long rows open on click.
- Warn and error values get a shape (▲, ✕) next to the colour, announced to screen readers.
- Widget API: `vars` in labels, `status` on rows, `defaultFields` in widget.yaml, "+N more" rows.
- docker: container states translated; memory in decimal MB. custom-api and resources: decimal units.
- `target: hidden-iframe` services (webhooks) run through the dashboard server and report done or
  failed; an error message stays until it is closed.
- Groups fold and unfold by their title (`initiallyCollapsed` in the layout), remembered per viewer.
- Row icons (play, pause) spoken as words; cards use masonry where the browser supports it; safe
  areas for phones and home-screen use; no version text in the footer.
- Widget errors say what to check ("the API key was refused", "unreachable"), with the raw
  message as detail; network errors include their cause (`fetch failed (ECONNREFUSED)`).
- Plugin collections: one source installs every widget in a repository (or `only:` some).
