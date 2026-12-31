# CLAUDE.md

Context for Claude (and other developers) working on this project.

## What this is

Dashboard (getdashboard.dev): a self-hosted start page for a homelab, in the spirit of
[homepage](https://gethomepage.dev). Everything is configured in YAML files (services, header
widgets, bookmarks, Docker/Kubernetes discovery). The difference: **widgets are packages that
anyone can publish outside this repository** (a git repo, an npm package or a local folder),
pulled in through `plugins:` in `settings.yaml`. This repository has no widgets of its own: all of
them, also those behind core features, are in the widgets collection (`DEFAULT_PLUGINS`). A single Docker container, Node.js without a build step.

## Structure

| Path | What |
|---|---|
| `src/server.js` | Entry point: arguments, listen, signals. |
| `src/app.js` | Application state (config → plugins → registry → discovery → layout), the route list, SSE reload. |
| `src/http.js` | Requests and answers: headers, `readJson`/`send`/`cookie`, local/private addresses, allowed hosts, `getJson` (Docker, Kubernetes, Proxmox). |
| `src/config/` | `load.js` (YAML files → normalized config, errors with file + path), `vars.js` (`{{DASHBOARD_VAR_*}}`/`{{DASHBOARD_FILE_*}}`), `include.js` (`!include`), `watch.js` (recursive, skips `plugins/`), `edit.js` (the settings page's writes: allow-list, check, conflict, history), `schema.js` (every list of choices and default, shared by load, the settings page and the wizard). |
| `src/settings/` | The settings page's server side: `routes.js` (the route table), `form.js` (settings.yaml fields), `yaml.js` (open, edit and save a file keeping comments), `tree.js` (services.yaml/bookmarks.yaml as a tree; `services.js`, `bookmarks.js` are its leaves), `widgets.js`, `servers.js` (docker, proxmox, kubernetes), `tests.js` (their connection tests), `layout.js`, `plugins.js`, `icons.js`, `secrets.js` (secrets as `__SECRET_…__` tokens for the page). |
| `src/onboarding/` | The setup wizard: `wizard.js` (marker, one-time code, container scan, the files it writes), `routes.js`. |
| `src/plugins/` | `loader.js` (widget.yaml + server.js → registry), `options.js` (option schema, public/secret split), `runtime.js` (ctx, timeout, cache), `sandbox.js` + `worker.js` (installed widgets in a worker thread), `installer.js` (git/npm/path sources + lock file). |
| `src/discovery/` | `docker.js` (labels, Swarm services), `kubernetes.js` (Ingress, IngressRoute and HTTPRoute annotations), `kubeconfig.js` (service account or kubeconfig connection), `labels.js`, `index.js` (polling + merge with YAML, weights). |
| `src/layout.js` | Widget instances (server side) and the layout JSON (browser side). |
| `src/homepage.js`, `src/icons.js` | Import of homepage's files (wizard and settings page); icon names to URLs. |
| `public/index.html` | The dashboard. A single file, vanilla JS, no build step. |
| `public/common.js`, `public/theme.css`, `public/forms.css` | Shared by the pages: palettes, languages, `el`, theme, `post`, passkeys (loaded before each page's script); the colour tokens of the settings, setup and login pages; the form parts of the settings and setup pages. |
| `public/fonts/` | Manrope and IBM Plex Mono (OFL, with their licences), served by the dashboard itself: no page loads anything from outside. |
| `examples/widget-template/` | Copy-and-go template for widget authors; covered by tests. Its repository form is `../dashboard-widget-example` ([GitHub](https://github.com/stefanrenne/dashboard-widget-example)); keep the two in step. |
| `config.example/` | Example config: the default for an empty `/config` and for `npm run dev`. |
| `deploy/` | Your own installations (config, compose file, preview scripts). Ignored by git; never referenced from the rest of the codebase. |
| `tests/` | `node:test` for everything, jsdom for the frontend, fixtures in `tests/fixtures/`. |
| `docker/start.sh` | Image entrypoint: Docker socket group for `node`, example config into an empty `/config`, then the dashboard as `node`. |
| `scripts/pages.sh`, `scripts/pages-widgets.mjs`, `scripts/widget-images.mjs`, `scripts/pages-promote.sh`, `scripts/check-highlight.rb` | Stage the docs site (built and published by [dashboard-site](https://github.com/stefanrenne/dashboard-site), started by `.github/workflows/site.yml`), in two parts with their own releases (`DOCS_PART`): this repository's `docs/` (latest at `/`, develop at `/develop/`) and the collection's `docs/` with a page per widget, an example image (the widget's README example against the collection's fixtures; only changed widgets again, by hash) the widget's setup screenshots from `widgets/<id>/docs/`, a table of a list option's `items:` and an image per `docsImages` entry (latest at `/widgets/`, develop at `/widgets/develop/`). A release copies a part's develop site to its latest address (`pages-promote.sh`); every code block goes through Rouge. `docs/_includes/header_custom.html` holds the two version menus. |
| `scripts/screenshots.mjs`, `scripts/showcase/` | Recreates the README and home page screenshots from the showcase config (Playwright, not in `package.json`). |
| `scripts/new-widget.mjs` | `npm run new-widget -- <id>`: the widget template under a new id (the example repo's `npm run rename` does the same in place). |
| `../dashboard-widgets` | Separate repo ([GitHub](https://github.com/stefanrenne/dashboard-widgets)): every widget, as a collection, including `CORE_WIDGETS` (`src/plugins/installer.js`), the ones `src/layout.js` creates for `siteMonitor:`, `ping:`, `container:`, `app:` and `proxmoxNode:`. Not part of this codebase on purpose. The tests load its widgets from a checkout (`DASHBOARD_COLLECTION_DIR`, else this sibling folder; CI checks out its newest release, as installations get it). |
| `.github/` | CI (tests, image smoke test, amd64+arm64 image to GHCR, release on a tag), Dependabot and its auto-merge. |
| `docs/` | The dashboard part of the docs site: Home (`README.md`), `configuration/` (a page per config file, as homepage's, plus filters, images and custom CSS/JS) and `extend/` (`custom-widget/` with its local and remote pages, API reference, security, `contributing/`). The widgets part (its home, the catalogue, a page per widget) is the collection's `docs/`; link to it with `https://getdashboard.dev/widgets/...`. `docs/_config.yml`: the theme's settings (both parts), titles, menu order, redirects. A new page gets an entry under `defaults:` there. |
| `todo.md` / `completed.md` | Open and finished work. Update them when you pick something up or finish it. |
| `CHANGELOG.md` | What changed per version, for users. A user-visible change gets a line under `## [Unreleased]`. |

## Commands

```bash
npm ci && npm test            # all tests (package-lock.json is committed)
npm run dev                   # http://localhost:3000 with config.example, hot reload of the YAML
docker build -t dashboard .
```

The tests need a checkout of the widgets collection next to this repository (or `DASHBOARD_COLLECTION_DIR`).
Run the tests before every commit. CI (`.github/workflows/ci.yml`) does the same, then builds
the image and smoke-tests it.

**Work happens on `develop`**: commit and push there; every push is published as the image's
`develop` tag (version `develop-<sha>`, with the collection's `develop` branch). `main` only
moves to `develop` for a release, as a fast-forward (`git push origin develop:main`), and never
gets commits of its own; the release tag goes on `main`. Steps in
`docs/extend/contributing/publishing.md`. The collection works the same way: test against its
`develop` checkout next to this one.

## Hard rules

1. **Secrets never reach the browser.** Options marked `secret: true`, options a widget does not
   declare, and every value filled in from `{{DASHBOARD_VAR_*}}`/`{{DASHBOARD_FILE_*}}` exist only on the server.
   `/api/layout` carries public options only, and error messages are scrubbed. A test checks
   that a secret never appears in `/api/layout`; keep it passing.
2. **The widget API is a versioned contract** (`apiVersion` in widget.yaml). Within one version the
   `ctx` fields, the result format (`status`, `latency`, `blocks`), `action(ctx)` and its result,
   the page events and the `client.js` properties (`data`, `options`, `t`, `error`, `busy`) only
   change in a backward-compatible way. A breaking change
   means a new `apiVersion`. Before 1.0 the old one is dropped (a breaking CHANGELOG entry); from
   1.0 it stays supported next to the new one. Every change goes into
   `docs/extend/api-reference.md` (with the version that introduced it).
3. **The core needs no widget internals.** Widgets live in the collection and use only the public
   widget API. If a widget behind a core feature needs more, the API gets it first (documented,
   tested), so external authors get it too. The ids and options of `CORE_WIDGETS` are a contract
   with the collection.
4. **A widget can never take down the server.** Every call has a timeout and a try/catch; a failure
   ends up on the widget's card. The same holds for broken packages, unknown types and bad options:
   they become messages, never exceptions.
5. **The user's files are written only on an admin's explicit save.** The config files change
   only when an admin saves them in the setup wizard or on the settings page; the settings page
   writes through `src/config/edit.js` (allow-list, checked as `loadConfig` loads it, 409 on a concurrent edit,
   the previous version under `<config>/.history/`, comments kept). On its own the app only
   writes under `<config>/plugins/` (downloaded packages and `plugins.lock.yaml`), its state
   files (`.sessions.json`, `.passkeys.json`), and a log file under `logpath` when the user sets
   one (`src/log.js`).
6. **Config files are a contract** with existing installations. Before 1.0 a renamed or removed
   key needs no fallback, but every such change is in the CHANGELOG with what the old form
   becomes. From 1.0 on the old form keeps working with a warning, covered by a test with config
   in the old form. homepage's forms (`docs/configuration/homepage.md`) keep working always.
7. **Minimal dependencies.** Runtime: only `yaml`. Anything else needs a reason in `docs/extend/contributing/decisions.md`.
8. **Host paths, sockets and API URLs via module constants or parameters** (`DEFAULT_SOCKET`,
   `K8S_SA_DIR`, `configDir`, ...) so tests can replace them.
9. **Docker is read-only.** Only GET calls on the Docker API. Recommend a socket proxy in the docs.
10. **External code is run, never fetched implicitly.** Plugins are installed only from sources the
    user listed plus `DEFAULT_PLUGINS` (the project's own widgets collection, `#latest`; `#develop` for a develop build), are pinned through the lock file, and arguments to `git`/`npm`/`ping` are
    validated and passed without a shell.
11. **Nothing installation-specific outside `deploy/`.** No host names, IP addresses, user names
    or personal config in `src/`, `public/`, `docs/`, `scripts/`, tests or examples; use
    `example.com`/`*.lan` and made-up data. `deploy/` is in `.gitignore`.

## Working economically

Usage limits are shared with the owner: keep a task's context small.

- **Translations:** a change writes its texts in English and Dutch only; the other 15 languages
  fall back to English (the tests require `en` and `nl` complete, the rest without unknown keys or
  broken `{placeholders}`). They are filled in a pass of their own, when asked:
  `npm run i18n -- export > todo.json`, translate the values, `npm run i18n -- apply todo.json`.
- **Browser checks** (Playwright, screenshots) only when the owner asks, or once at the end of a
  page that is new; jsdom tests cover the rest. The owner looks at `:develop` themselves.
- **Read by section, not whole files.** `grep -n` first, then read the lines you need:
  - `public/index.html` (~1900 lines): CSS on top; then the script, by `// ----` markers: texts
    (I18N, ~390), helpers, theme, widgets (mount, poll, actions), action password (dialog,
    `postAction`), page, groups, service filters, block highlighting, quicklaunch, tabs, then
    `render`/`load` and the event listeners at the end.
  - `src/app.js` (~480): `createApp` holds `rebuild`/`reload`, `handler` (the route list),
    `passkeyRoute`, `loginRoute` and `runAction`; the settings and wizard routes are in
    `src/settings/routes.js` and `src/onboarding/routes.js`.
  - The other pages each have their own script: `setup.js` (wizard), `login.js`, `settings.js`,
    after `common.js`; the server side of each is `src/onboarding/`, `src/login.js`, `src/settings/`;
    passwords and unlocks are `src/actionauth.js`.
- **Run a test file, not the suite, while working** (`node --test tests/<file>.test.mjs`); the
  whole suite once before the commit. Print only the summary (`grep -E '^# (pass|fail)|^not ok'`).

## Conventions

- **Every widget has a docs page** on the GitHub Pages site, generated by
  `scripts/pages-widgets.mjs` from the widgets collection (`widgets/<id>/README.md` plus
  `widget.yaml`; `/widgets/` from its latest release, `/widgets/develop/` from its `develop`); the README
  format is in the collection's CLAUDE.md: every setup step, with a screenshot from the widget's
  `docs/` folder (its rule 16). A collection release publishes its part itself (its
  release job, with the secret `PAGES_DISPATCH_TOKEN`); otherwise **follow every collection release
  with**: `gh workflow run site.yml --repo stefanrenne/dashboard-site -f mode=widgets-release`. Then
  check that the page of each new or changed widget is there
  (`https://getdashboard.dev/widgets/collection/<id>.html`).
- **No version requirements in the docs before 1.0**: no "(dashboard 0.12.0 or newer)", "since
  0.8.0" or "needs collection 0.4.0". Versions belong in `CHANGELOG.md` and the Changes table of the API
  reference. Versions of the
  services a widget talks to ("Immich 1.118 or later") are fine.
- Everything is **English**: code comments, log lines, Markdown docs, this file. Only UI texts in
  `I18N` (and widget `i18n.json`) are translated.
- The UI is multilingual (en, nl, fr, de, es, ca, he, hr, hu, it, nb-NO, pt, ru, sv, vi, zh-Hans,
  zh-Hant; homepage's set plus nl): each page's texts live in its `I18N` (`index.html`, `setup.js`,
  `settings.js`, `login.js`), the ones the setup wizard and settings page share in `SHARED_I18N`
  (`common.js`). A new text gets a key in **every** language; a test checks this (the collection checks
  its widgets' `i18n.json`). Hebrew is right-to-left: use logical CSS properties
  (`inset-inline-end`, `padding-inline-start`), not left/right.
- Config errors and warnings always name the file and a path into it (`services.yaml › [0].Network[1].Router`).
- Small, focused changes. New logic gets a test. Bugs get a test that fails without the fix.
- Frontend: no frameworks, no build step, no external assets except Google Fonts (with a system
  fallback) and the icon CDN for icons the user names. All text goes in through `textContent`.
- **Design minimums are tested** (`tests/design.test.mjs`): text in rem, status colours ≥ 4.5:1 in
  both appearances, no weight below 400 for content, labels ≥ 11px, targets ≥ 28px (touch) and
  32px footer buttons, Reduce Motion and Increase Contrast handled. Change the test only with a reason.
- **README screenshots must match the current dashboard.** A visible UI change refreshes
  `docs/images/` and the alt texts in the README and `docs/README.md` in the same commit
  (`node scripts/screenshots.mjs`); a change to the settings page refreshes `settings-*.png` and
  their alt texts in `docs/configuration/README.md` (`--only settings`), and a change to the setup
  wizard or the first admin password refreshes `setup-*.png` and `settings-setup-code.png` in
  `docs/configuration/first-start.md` (`--only setup`); the script's header says how to run it in
  Docker when the host lacks the browser's libraries.
- **The README stays short**, as homepage's: the screenshot, features, one way to start, a link to
  the site. Everything else goes in `docs/`.
- New widget API features are shown in `examples/widget-template` when they are useful to authors.

## Writing style

Every text a person reads follows these rules: the docs (`docs/`, every `README.md`), the
CHANGELOG, release notes, and the UI's English texts. Code comments, commit messages and this
file need not, but may.

- Write natural English, as an experienced professional would write it themselves: direct, plain
  and easy to follow, professional but not distant.
- No inflated formal language, marketing talk or enthusiasm. Mix short and longer sentences the
  way they come.
- Use a list only where it reads better than sentences. No introductions or summaries that add
  nothing, and no headings a short section does not need.
- No em dashes (—). Use a comma, a colon, brackets or a new sentence.
- Avoid the patterns of Wikipedia's
  [Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing):
  - inflated words such as crucial, essential, groundbreaking, robust, seamless, innovative,
    powerful, leverage;
  - stock phrases such as "in today's digital landscape";
  - "not only ..., but also ...";
  - piling on moreover, furthermore, additionally, however, nevertheless;
  - vague attributions ("experts agree") without a source;
  - made-up conclusions ("in summary", "overall");
  - repetition and forced groups of three.
- Be concrete: say what happens ("the card shows the error"), not an abstract claim ("errors are
  handled gracefully").

When rewriting existing text, keep its meaning, facts, technical details and nuances, and the
owner's own way of writing. Add nothing that is not true. Make long, roundabout sentences
simpler.

## Pitfalls we already ran into

See `docs/extend/contributing/decisions.md` for the background. In short:
- A path check must happen on the **resolved** path: `assets/../server.js` starts with `assets/`.
  Files that are served also get their **real** path checked (`realInside`): a symlink in
  `assets/` or `icons/` could point anywhere.
- The dashboard runs as `node` (uid 1000); `/var/run/docker.sock` is usually `root:root 660`.
  Root scripts (a button's `user: root`) go through sudo and `docker/dashboard-root`, and only with
  `DASHBOARD_ALLOW_ROOT_SCRIPTS=true`; the server itself never runs as root.
  `docker/start.sh` starts as root, adds `node` to the socket's group and drops to `node` with
  su-exec. Started with `--user`, that step is skipped and discovery gets EACCES without
  `--group-add <gid of the socket>`. Never run `server.js` itself as root.
- BusyBox `ping` needs root; the image installs `iputils-ping`. macOS and Linux disagree on `-W`
  units, so the ping widget relies on the process timeout instead.
- `fs.watch` on macOS can report one save as several events spread beyond the debounce; tests
  must not count exact events.
- A widget package with a `package.json` needs `"type": "module"`, otherwise Node warns and reparses.
- `HEAD` must be answered like `GET`: status checks (including on this dashboard) use HEAD.
- `os.freemem()` on macOS only counts free pages, so memory looks almost full in development.
- Do not name a CSS class `row` or `column` for layout: `.row` is the widget row style.
- Node majors alternate LTS (even) and short-lived (odd). Dependabot once auto-merged
  `node:25-alpine`; Node majors are now ignored by Dependabot and bumped by hand to the next LTS.
- Docker's `label` filter is AND-only; discovery lists all containers and matches both
  `dashboard.*` and `homepage.*` itself.
- Values in discovered labels must go through `substitute()` too, or `{{HOMEPAGE_VAR_*}}`
  stays literal and its value is not known as a secret.
