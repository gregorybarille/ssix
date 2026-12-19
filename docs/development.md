# Development

## Prerequisites

- Node.js 26 LTS, as used by CI and the e2e Docker image, for frontend tooling and npm commands in this guide (`npm run tauri dev`, `npm run build`, and `npm test`). Earlier versions are not tested.
- Rust stable
- Perl, to build the vendored OpenSSL (on Windows, Strawberry Perl on `PATH`)
- On Linux, the Tauri system packages, as CI installs them: `libwebkit2gtk-4.1-dev`, `build-essential`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`
- Docker, for the live SSH tests and the E2E suite

Install frontend dependencies, which include the Tauri CLI (`@tauri-apps/cli`) that `npm run tauri` runs:

```bash
npm install
```

## Main Commands

```bash
npm run tauri dev
npm run build
npm test
cd src-tauri && cargo test
```

In `npm run tauri dev`, an edit that makes Vite reload the whole page (a store
or any module that is not a component) ends every terminal of that window, and
in the main window every Files session and forward too, as a reload does in a
release build.

`.cargo/config.toml` at the repo root sets `HOST_CFLAGS` and `TARGET_CFLAGS` to
`-DLIBSSH2_*_ENABLE` defines for every cargo run in the repo, `npm run tauri`
included. libssh2 1.11.2 (libssh2-sys 0.3.4) compiles out ssh-rsa, the SHA-1
key exchanges, hmac-sha1, hmac-md5 and the old ciphers unless they are defined;
the defines turn back on ssh-rsa, the SHA-1 key exchanges, hmac-sha1 and
hmac-ripemd160, so older servers that need them still connect (current OpenSSH
no longer offers them by default). arcfour, 3des, blowfish, cast128 and hmac-md5 stay off. `cc` adds these variables to any `CFLAGS` you set, and a
change to them rebuilds libssh2-sys. A cargo run from outside the repo, or a
`HOST_CFLAGS`/`TARGET_CFLAGS` already in the environment (cargo does not
override it), loses them: the test
`ssh_algorithms_are_the_chosen_set` then fails.

`npm run dev` serves the frontend alone at `http://localhost:1420`. Opened in a
browser it has no backend: `src/lib/runtime.ts` detects the missing Tauri
bridge and every backend call fails with "SSIX is running outside its desktop
app". Use it for layout work only; anything that loads or saves data needs
`npm run tauri dev`.

## Releases

Releases are built by `.github/workflows/release.yml` and uploaded to the
repository's GitHub Releases page. A manual run builds the
tag you name, not the branch it was started from, and fails if that tag does
not exist. It runs the Test workflow's jobs on the tag too (lint, audits,
generated files, the live SSH tests), since a tag does not start that workflow
itself, and publishes only when they and the per-platform tests pass. Only the
publishing job can write to the repository:

| Platform | Runner | Asset |
|---|---|---|
| Windows | `windows-latest` | portable `ssix.exe` (`npm run tauri build -- --no-bundle`), for users who cannot install MSI packages |
| macOS, Apple Silicon | `macos-15` | `.dmg` |
| Linux, x86_64 | `ubuntu-22.04` | `.deb`, `.rpm` and AppImage (`--bundles deb,rpm,appimage`), plus an Arch `PKGBUILD` |

Arch-based distributions (Arch, CachyOS, Manjaro) install the release
`.deb` through the `PKGBUILD` attached to each release: download it into an
empty folder and run `makepkg -si` there. The publish job writes it from the
template in `packaging/arch/PKGBUILD`, filling in the version and checksums.

Windows and macOS tests run in their own jobs alongside the builds (Linux
tests run on every push and pull request in `test.yml`). A small publish job
uploads the assets only after every job succeeds.

The workflow publishes against the actual Git tag (for example
`v1.0.1`) using `gh release --verify-tag`, so the assets appear on the
tagged release page. The release is created as a draft and published only
after every file is uploaded, so a failed upload leaves a draft, not an
incomplete public release; rerunning the job finishes it. The release notes are written by
`scripts/release-notes.mjs` (`node scripts/release-notes.mjs <tag>` prints
them locally):

- "What's changed since <previous tag>": one line per commit since the
  previous tag, oldest first. Commits from a merged pull request are marked
  with its number. Commits that touch only `.github/`, `e2e/`, `docker/`,
  `docs/`, `scripts/`, `src/test/`, `AGENTS.md` or `README.md` are listed
  apart under "Build, tests and docs".
- A compare link to the previous tag.
- The install steps per platform, from `.github/release-notes.md`.

So commit subjects are what users read: write them as the change a user
would notice. Edit the notes on the release page afterwards if a release
needs a summary on top. The workflow creates the release only if it does
not exist yet, so a re-run never overwrites edited notes.

`CHANGELOG.md` is the summary by hand. Before tagging, rename its
"Unreleased" heading to the version and date, add a new empty "Unreleased"
above it, and update the compare links at the bottom.

The repository carries the version of the last release, so Settings › About shows the real number in a dev build too. It is written in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`; a test (`scripts/release-version.test.mjs`) fails when they disagree or fall behind the last version in `CHANGELOG.md`. Before tagging, set all five to the new version in the same commit as the CHANGELOG heading. The release workflow checks the tag against them (`scripts/release-version.mjs`) and stops when they differ.

The version follows [Semantic Versioning](https://semver.org): only fixes since the last release make a patch (`1.1.0` → `1.1.1`); anything a user can see that is new or changed (an "Added" or "Changed" line) makes a minor (`1.1.0` → `1.2.0`); a change that breaks stored data or a format another tool reads makes a major (`2.0.0`).

Tags are plain numbers, `vMAJOR.MINOR.PATCH`, and each one has to be higher than the last. The script refuses anything else: `rpm` does not accept a `-` in a version, and the `+` it does accept sorts above the final number, so `1.0.2+rc.1` would never upgrade to `1.0.2`. The old betas all installed as `1.0.0`, so a package numbered `1.0.0` would not upgrade them either.

To publish a release, push a Git tag:

```bash
git tag v1.2.0
git push origin v1.2.0
```

The release workflow can also be started manually from the Actions tab by
providing the release tag input, for example `v1.0.1`.

Current builds are unsigned and intended for personal use:

- **Windows** may show SmartScreen warnings until code signing is added.
- **macOS**: the app is ad-hoc signed (`bundle.macOS.signingIdentity: "-"`)
  but not notarized. Without the ad-hoc seal a downloaded copy is reported as
  damaged; with it, Gatekeeper blocks the first launch and System Settings →
  Privacy & Security offers **Open Anyway**.
- **Linux**: the Linux build uses Ubuntu 22.04 because it is the oldest
  runner with WebKitGTK 4.1. Its glibc (2.35) caps what the binary can
  require (2.34 today), which Debian 12, Fedora and RHEL 10 all meet. RHEL 10 and its rebuilds get WebKitGTK
  4.1 from EPEL. RHEL 9 has no WebKitGTK 4.1 at all, so it is not supported.

## Icons

Every file in `src-tauri/icons` is generated from the SVGs in
`src-tauri/icons/source` by `npm run icons` (`scripts/generate-icons.mjs`):

- `ssix.svg` is the icon itself, used for Windows, Linux, Android and iOS.
- `ssix-small.svg` replaces it at 16–32 px (the small sizes of `icon.ico`
  and `32x32.png`), with heavier, larger strokes that stay sharp in a few
  pixels.
- `icon.icns` puts `ssix.svg` on Apple's icon grid (an 824 px body in the
  1024 px canvas), so it matches the size of other Dock icons.

Edit the SVGs, run `npm run icons`, and commit the regenerated files.

## Third-Party Licenses

Settings → About lists what ships inside SSIX from
`src/lib/thirdPartyLicenses.json`, which `npm run licenses`
(`scripts/third-party-licenses.mjs`) generates from `package-lock.json` and
`cargo metadata`. It takes production npm packages and the Rust crates reached
through normal dependencies, for every platform, and leaves out dev and build
tools. The C libraries the crates build in have no lock file entry, so the script
names them itself: add to `NATIVE` when a new one appears.

After changing dependencies, run `npm run licenses` and commit the file. CI runs
`node scripts/third-party-licenses.mjs --check` in the backend job and fails when
it is out of date.

## Repo Structure

- `src/` frontend app (React 19 + Vite 8 + TypeScript 7). `tsc` is the native TypeScript 7 compiler (per-platform binary, no JS compiler API); `npm run build` runs `tsc && vite build`
- `src-tauri/` backend app
- `docs/` product and engineering documentation, published as the [documentation site](https://gregorybarille.github.io/ssix/) (see "Documentation site" below)
- `docker/` local SSH test environment
- `e2e/` WebdriverIO end-to-end suite, and `e2e/screenshots/` the scripts that take the screenshots and the gallery of every view
- `scripts/` icons, licenses, release scripts and the Git Sync demo (`npm run git-demo`, see [Git Sync](git-sync.md#trying-it))
- `packaging/arch/` the PKGBUILD template
- `src-tauri/vendor/ssh2` the patched ssh2 crate, `src-tauri/vendor/libssh2-sys` the patched libssh2

## Engineering Conventions

- Keep frontend and backend models in sync.
- Add tests for every new feature.
- Prefer minimal changes over introducing extra abstractions.
- Treat Zustand stores as the async boundary.
- Keep components primarily presentational where possible.

## Testing

Frontend:

- Vitest 5 (jest-dom matchers registered via the `@testing-library/jest-dom/vitest` entry in `src/test/setup.ts`)
- Testing Library
- Tauri APIs mocked centrally in `src/test/setup.ts`

Menus and actions: `src/test/menusSweep.test.tsx` renders every view that lists
items (Connections as a list, tiles and folders, Port forwards, Credentials,
Snippets, the Run history, both Files panes, the transfers, Settings › Backups and
highlighted words, the Git Sync history, terminal tabs and a split pane's header)
with a few demo items, and checks the rules of "Menus and actions" in `AGENTS.md`
on each item: a right-click, Shift+F10 and the Menu key open a menu, its ⋯ opens
the same list, every button has a hint whose words are an item of that menu (a
greyed one is left out of it), the buttons' actions come first in their order and
Delete… last, apart, and Enter, Delete and F2 on the list's first item, focused, do
what its menu's main action, Delete… and Rename… do (an item that takes no focus
itself, as a transfer or a backup, is left out of that part). It also checks that no action is worded
both with and without "…" across menus, buttons and the command palette. A new
list is one entry of `VIEWS` there (how to show it, what finds its items, the menu
item Enter does); a button that is no menu action goes in `NOT_MENU_ACTIONS`, with
its reason. `e2e/specs/33-menus-sweep.spec.ts` right-clicks most of these lists in the
real app (not the Run history, the transfers or the Git Sync history, which need
more set up), checks Shift+F10, and reads each button's hint on hover; add the view
to its `VIEWS` too.

Backend:

- Rust unit tests inside the relevant modules
- Live tests against a real SSH server (named `live_*`, ignored by a plain
  `cargo test`): sessions, forwards, the agent, SCP, SFTP and scripts; the
  SFTP ones run only with `SSIX_LIVE_PLATFORM=posix`. Point them at a host with `SSIX_LIVE_SSH`,
  `SSIX_LIVE_USER`, `SSIX_LIVE_PASSWORD` and `SSIX_LIVE_PLATFORM`, then run
  `cargo test live_ -- --ignored --test-threads=1`; for POSIX, start
  `server-a` (`docker compose -f docker/docker-compose.yml up -d --wait server-a`)
  and use `127.0.0.1:2201`, `usera`, `passa`, `posix`, with `SSIX_LIVE_RENEWS=127.0.0.1:2206`
  for the tests of a server that renews its keys. The Windows server is
  in `docker/README.md`.
- Live tests that need another fixture do nothing unless its variable is set,
  since CI starts only one server: `SSIX_LIVE_KBDINT_SSH` (with
  `SSIX_LIVE_KBDINT_USER`, `SSIX_LIVE_KBDINT_PASSWORD`) for `server-e` on
  `127.0.0.1:2205`, and `SSIX_LIVE_JUMP_SSH=127.0.0.1:2202` for installing a
  key on `server-d` through `server-b` (start both:
  `docker compose -f docker/docker-compose.yml up -d --wait server-b server-d`).

Continuous integration (`.github/workflows/test.yml`, on every push to `main` and every pull request; a new push to a pull request cancels the run for the one before, and every other run goes to the end). The jobs run side by side:

- Frontend: `npm audit --audit-level=critical` (build and test tools included; only a critical advisory stops CI, as npm cannot skip one that has no fix yet), `npm test`, `npm run build`
- Frontend on Windows: `npm test` on a `windows-2022` runner
- Backend: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, and a
  `git diff --exit-code src/types/generated/` check so regenerated ts-rs
  bindings are always committed
- Live SSH tests against `server-a`, in two jobs of about 6 minutes: the SCP
  tests (`cargo test scp::live_tests -- --ignored --test-threads=1`) and all the
  other `live_` tests (`--skip scp::live_tests`)
- Scripts on Windows: `cargo check --lib`, the unit tests, then the script tests on a `windows-2022` runner against the
  `docker/windows-sshd` container, once with cmd and once with PowerShell as
  the server's default shell
- `cargo audit --file src-tauri/Cargo.lock`, run from the repo root, for advisories in the lockfile. `.cargo/audit.toml` (at the repo root, where the audit runs) ignores advisories for optional crates that are in the lockfile but never compiled, with the reason for each

End-to-end:

- WebdriverIO + `tauri-driver` drives the real built Tauri app against
  the five Dockerized SSH servers in `docker/docker-compose.yml`.
- **CI-only by default**: runs on pushes to `main`, version tags and pull
  requests via `.github/workflows/e2e.yml` (advisory status — does not block
  merges). A pull request that only changes docs or Markdown skips it.
  Trigger manually from the Actions tab via `workflow_dispatch`.
- **Four groups side by side**: CI runs the specs in four jobs of about 6
  minutes each, each with its own app, data folder and SSH servers.
  `e2e/shard.ts` makes the groups from each spec's time in `SPEC_SECONDS`;
  every spec is in exactly one group, a new one included, and runs in its
  usual order within it. `node e2e/shard.ts 2 4` prints the `--spec` arguments
  of group 2. A spec must not depend on another having run first: it makes the
  connections and credentials it uses. Give a new spec its time once CI shows
  it, to keep the groups even.
- **Locally optional**: developers run `npm test` + `cargo test` only.
  E2E does NOT run locally as part of the standard workflow because
  `tauri-driver` is unsupported on macOS.
- **Local debugging** (when reproducing a CI E2E failure): use the
  Dockerized runner, which works on every host that runs Docker:

  ```bash
  npm run e2e            # build image, run full suite
  npm run e2e:shell      # interactive shell inside the runner
  # one spec only (the runner forwards extra args to the container):
  docker compose --profile e2e -f docker/docker-compose.yml run --rm --build \
    e2e-runner npx wdio run e2e/wdio.conf.ts --spec /workspace/e2e/specs/10-host-key.spec.ts
  npm run e2e:teardown   # stop containers, drop named volumes
  ```

  Test specs and helpers live in `e2e/`. A single shared `SSIX_DATA_DIR`
  is created once in `wdio.conf.ts` `onPrepare` and deleted in
  `onComplete` (see `helpers/data-dir.ts`). Because the Tauri app
  process is started once and inherits the env var at launch, cross-spec
  isolation relies on every spec using unique credential / connection
  names rather than separate directories (in CI, each of the four groups has
  its own). Runs cannot leak into the
  developer's real `~/.ssix`. Failure artifacts (screenshots, docker
  logs) are written to `e2e/.artifacts/` and uploaded as a workflow
  artifact in CI.

  The suite has one spec per area (`e2e/specs/01-credentials-crud` to
  `33-menus-sweep`). Selectors are centralised in `e2e/helpers/selectors.ts`.

## Adding A New Tauri Command

1. Update `src-tauri/src/models.rs` if the data model changes.
2. Add the command in `src-tauri/src/commands/`.
3. Register it in `src-tauri/src/lib.rs`.
4. Mirror the shape in `src/types/index.ts`.
5. Add store integration in `src/store/`.
6. Wire the UI.
7. Add frontend and/or backend tests.

## Manual Verification Suggestions

- Direct shell with password auth
- Direct shell with SSH key auth
- Jump host connection
- Local forward and local client access
- Remote forward and dynamic forward (SOCKS5) client access
- SCP file transfer
- Recursive SCP directory transfer
- Git Sync: sync, combine, undo and restore (`npm run git-demo`)
- Press Backup, change something, restore the backup, then restore the "before restore" one
- Files view: browse, transfer both ways, edit in place
- Move a tab to a new window and back
- Master password: set it, lock, unlock

## Screenshots

The pictures in `docs/screenshots/` (README and documentation site) come from
the real app with demo data: `npm run screenshots` runs
`e2e/screenshots/capture.spec.ts` in the E2E container at twice the pixel
density and writes them in place. Run it before a release when the UI changed,
look at the pictures, and commit them. Needs Docker, like `npm run e2e`.

### Gallery of every view

`npm run screenshots:gallery` runs `e2e/screenshots/gallery.spec.ts`, with the
same demo data (`e2e/screenshots/demo.ts`), and shoots every view in the dark
theme and the light one: each sidebar view and its layouts, every Settings
section, the side panels (connection, credential and snippet forms, the import
panel, Run and its history), a right-click menu of each kind of item, a
confirmation, the command palette and the empty lists. The pictures land in
`e2e/gallery/` (git-ignored, emptied at each run), named
`<NN>-<view>-<state>-<theme>.png`; open `e2e/gallery/index.html` to see dark
and light side by side. A shot that fails is logged and the others go on; the
run ends with the list of those not taken. It is not part of CI.

What to look for, from one picture to the next:

- columns and buttons line up, in a list and between lists (sizes, dates,
  permissions in Files; the buttons of a row);
- the same paddings around a view, a list box and a side panel;
- the same header in every view: title, search, layout toggle and the add
  button in the same places;
- the same menu shape everywhere: item height, icons, separators, `…` on what asks first;
- both themes readable: no text, border or icon that fades out in one of them.

## Documentation site

`.github/workflows/pages.yml` builds `docs/` with MkDocs Material
(`mkdocs.yml`) and publishes it to GitHub Pages on every push to `main` that
touches the docs; on a pull request it only builds. The build is strict: a
broken link, or a page not in the `nav` of `mkdocs.yml`, fails it, so a new
doc goes into the `nav` (or into `exclude_docs`, as `backlog.md` and
`roadmap.md` do). The changelog is copied in at build time. Its tools are
pinned with their hashes in `docs/requirements.txt` (how to regenerate it is
at its top). To preview, in a virtual environment:
`pip install --require-hashes -r docs/requirements.txt`,
`cp CHANGELOG.md docs/changelog.md`, then `mkdocs serve`.
