# SSIX Copilot Instructions

> **Docs index** — keep all docs in sync with code; never leave documentation stale.
> - `CHANGELOG.md` — user-visible changes; add a line under "Unreleased" with each one
> - `docs/architecture.md` — system diagrams and data-flow
> - `docs/auth.md` — SSH agent login and forwarding, keyboard-interactive prompts, FIDO2 keys
> - `docs/backlog.md` — lesser audit notes not fixed yet; reproduce before changing code
> - `docs/development.md` — prerequisites, dev setup, build pipeline
> - `docs/features.md` — feature catalogue and keyboard shortcuts
> - `docs/file-transfer.md` — SCP/file transfer behaviour and constraints
> - `docs/folders.md` — connection folders: path rules, the tree, moving, rename and delete
> - `docs/forwards.md` — port forwards: kinds, lifecycle, SOCKS replies and limits
> - `docs/git-sync.md` — Git Sync: the snapshot it exports, how another computer's changes are brought in, and undo and restore from its history
> - `docs/roadmap.md` — validated feature roadmap, stream ownership and rules
> - `docs/secrets.md` — saved passwords encrypted: keychain or master password, locking, backups
> - `docs/session-resilience.md` — keepalive, auto-reconnect and session logs
> - `docs/sftp.md` — Files view (SFTP): browsing, transfers, edit in place, and how it differs from SCP
> - `docs/snippets.md` — snippets: what they run with, the Run panel, the run history, `{{variable}}` prompts and how a paste avoids running anything
> - `docs/import.md` — import from `~/.ssh/config` and other programs (MobaXterm, mRemoteNG, PuTTY…): mapping, skips, passwords and dedupe
> - `docs/terminal-ux.md` — find, copy and paste, links, broadcast input, highlighted words, the last command (copied, or marked when it ends), suggested commands, shell integration, per-connection look, terminals off screen
> - `docs/troubleshooting.md` — common failure modes and fixes
> - `docs/windows.md` — more panes in a tab (layout tree), and detached windows
> - `mkdocs.yml` — the documentation site built from `docs/` (GitHub Pages); a new doc goes into its `nav`, or the strict build fails
> - `docs/screenshots/` — taken by `npm run screenshots` (`e2e/screenshots/capture.spec.ts`); retake them when the UI they show changes

## Build & Test

| Command | Purpose |
|---|---|
| `npm install` | Install frontend deps |
| `npm run tauri dev` | Dev mode (Node 26 LTS, Rust stable, Perl; the Tauri CLI comes with `npm install`) |
| `npm test` | Vitest frontend suite (excludes `e2e/**`) |
| `npm test -- --run src/test/utils.test.ts` | Single test file |
| `cd src-tauri && cargo test` | Rust backend tests |
| `npm run e2e` | Dockerized end-to-end suite (opt-in; see E2E section) |
| `npm run screenshots` | Retake `docs/screenshots/` from the real app with demo data (Docker) |

## Architecture

- **Tauri v2** desktop app: React/Vite frontend (`src/`) + Rust backend (`src-tauri/`)
- **Frontend state**: Zustand stores in `src/store/` call Tauri via `src/lib/tauri.ts` (lazy-loaded for test mocking; rejects with a readable message outside the desktop runtime, see `src/lib/runtime.ts`). A store's `error` is its last load failure, rendered with `<ErrorBanner>`; form-driven mutations pass `{ recordError: false }` and show their own errors
- **Backend commands**: `src-tauri/src/commands/` → registered in `lib.rs` `invoke_handler![]`. Keep a command file thin: a large domain gets its own module (`git_sync.rs`, `ssh_config/import.rs`) and the command calls it
- **Frontend layers**: `src/lib/` imports no store, service, component or hook; `src/store/` imports no service, component or hook; work across stores goes in `src/services/`. Components live in their feature's folder under `src/components/` (`common/` when several features use one)
- **SSH sessions**: `ssh2` crate, one thread per session; the command layer talks to a worker through `SessionHandle` (mpsc + wake pipe). Shell output streams as raw bytes over a Tauri `Channel` (`src/lib/terminalOutput.ts` → `ssh_connect { onOutput }`), with `error`/`closed` notifications as JSON `OutputEvent`s on the same channel; port forwards live in `src-tauri/src/forwards.rs` and emit `ssix:forward:status:{id}` (use helpers there + `src/lib/events.ts`). Every handshake goes through `open_authenticated_session_over_stream` (timeouts + host-key verification in `ssh/known_hosts.rs`) — never call `Session::handshake` elsewhere
- **Terminal**: xterm.js, stays mounted when hidden; port forwards live in `PortForwardsView`, not the terminal tab bar. New terminal behaviour is a `TerminalExtension` under `src/components/terminal/`, not an edit to `Terminal.tsx`
- **Registries**: add views to `src/lib/views.ts`, form options to the section files under `src/components/connections/form/`, settings to `src/components/settings/`; shared lists carry `// roadmap:<stream>` anchors (see "Extension Points" in `docs/architecture.md`)
- **Errors**: a failed command rejects with `{ code, message, host_key? }` (`CommandError`), which `invoke` throws as a `BackendError`; the page acts on `code` (`hostKeyMismatchOf`, `isSessionLost`, in `src/lib/errors.ts` and `src/lib/sftp.ts`), never on the words of a message. A new case the page treats apart is a new `ErrorCode` and a marker read in `error.rs`
- **Persistence**: File-based at `~/.ssix/data.json`. All writes MUST use `atomic_write()` — never `fs::write` directly
- **Models**: the Rust structs in `src-tauri/src/` are the one source of every shared type. `cargo test` writes them with ts-rs into `src/types/generated/`, and `src/types/index.ts` re-exports them (frontend-only types and ones built from them live below the re-exports). Change a shared type in Rust; to change only its TypeScript (`?:`, a set of values for a `String`), use `#[cfg_attr(test, ts(...))]` on the Rust field. Never edit `src/types/generated/` by hand. CI: run `rm -rf src/types/generated && cargo test && git add --intent-to-add src/types/generated/ && git diff --exit-code src/types/generated/` (the `--intent-to-add` catches a new binding not yet committed).
- **IDs**: Generated server-side with `uuid::Uuid::new_v4()`; frontend never generates IDs

## Adding a Tauri Command (end-to-end)

1. `src-tauri/src/models.rs` — add/extend serde struct/enum
2. `src-tauri/src/commands/<area>.rs` — `load_data` → mutate → `save_data`, return `Result<T, CommandError>` (`src-tauri/src/error.rs`; `?` turns the `String` errors below it into one)
3. `src-tauri/src/lib.rs` — register in `generate_handler![]`, `.manage()` if needed
4. `src/types/index.ts` — re-export the type `cargo test` generated into `src/types/generated/`. In Rust: `#[cfg_attr(test, derive(TS))]` and `#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]` on the type, `#[cfg(test)] use ts_rs::TS;` in its file
5. `src/store/use<Area>Store.ts` — `invoke("command_name", {...})` + update state
6. Wire into `App.tsx` or relevant component
7. **Tests are mandatory** — `npm test` + `cargo test` must pass before a feature is complete. Any new feature or behavioural change MUST also update the relevant E2E spec(s) under `e2e/specs/` (or add a new one) and keep `e2e/helpers/selectors.ts` in sync. New user-facing flows without E2E coverage are not considered complete.

## Code Reuse (Mandatory)

- **Before writing new code**, check `src/lib/`, `src/services/`, `src/hooks/`, `src/components/ui/`, `src/components/common/` — import and reuse existing helpers
- Extract any logic duplicated >5 lines to `src/lib/` (utilities), `src/hooks/` (React hooks), or `src/components/ui/` (presentational primitives) immediately
- No copy-paste logic across Rust crates or React components
- Run a duplication check (`jscpd` or similar) before committing

## Architecture Rules

- **Backend**: Single IPC handler crate; SSH/session lifecycle uses OS threads + `mpsc`; shared app state is managed centrally (for example `SshState` and other managed globals) with disciplined locking
- **Frontend**: Feature-sliced by domain; Zustand slices per feature; no prop drilling >2 levels
- **Separation**: Commands are pure (no UI logic); state is local-first
- **Scalability**: Lazy-load React routes; keep wasm-bindgen surface minimal

## Review Checklist (apply to every change)

1. **Logic**: No dead code paths; validate IPC payloads in both directions
2. **Tests**: 80% coverage on IPC + critical paths; types match (`ts-rs` for Rust/TS sync)
3. **Consistency**: Error shapes identical across frontend/backend; reference `docs/architecture.md`
4. **Docs**: Update `docker/README.md` when `docker-compose.yml` changes; update relevant docs for any API/port/command change

## Audits and Finding Fixes

A whole-repo audit never comes back empty: it samples the code and fills its report. These rules keep audit → fix → audit from looping.

**Stop rule**

- A round is done when no confirmed **Must fix** finding is left (a bug, security hole or data loss with a case traced through the code). Do not start another whole-repo audit to "check the fixes": review the diff instead (below).
- **Should fix** and **Nice to have** findings are a backlog. Fix them when asked, not as a reason for a new round.
- A finding nobody reproduced is labelled "not reproduced". Reproduce it, or get a test that shows it, before changing code that works; otherwise leave it in the backlog.
- A second audit is worth running only after a large change, or when asked. It should say which findings come from changes made since the last one.

**Regression check, for each finding fixed**

1. Before the edit: read the whole function and every caller (grep), and write down what the old code did that must still hold.
2. The fix comes with a test that fails without it. Run the test once with the fix reverted to prove it. Where no test is possible, say so in the PR and name what was checked instead.
3. Run the tests of the area touched before moving to the next finding, not only the full suite at the end.
4. A fix that changes what the user sees or does updates the docs and the E2E spec in the same change.

**Regression check, for the batch**

5. Before committing: an independent review of the finished diff (`git diff main`) whose only job is to find what the diff made worse, not to audit the repo. The reviewer gets the diff and the questions, not the author's conclusions. Fix what it finds, then run the full suites again.
6. Before merging: CI green on the pull request, with the live SSH tests, E2E and Windows jobs. These cannot run on a machine without Docker, and they have caught regressions the local suites passed.
7. The PR says which fixes were not verified in a running app.

## Versions and releases

- **The repo carries the real version.** `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` hold the last released version, which Settings › About shows. A release bumps all five in the commit that renames "Unreleased" in `CHANGELOG.md`; the release workflow refuses a tag that differs from them.
- **Semantic Versioning, decided from "Unreleased".** Only "Fixed" lines → patch; any "Added" or "Changed" line → minor; a change that breaks stored data (`data.json`, backups) or an exported format → major. When asked to release a given number, compute the bump from "Unreleased" first and say so if the number asked for does not match, before tagging.

## Key Conventions

- **UI primitives**: Always use shared components (`<Input>`, `<NumberInput>`, `<Button>`, `<Checkbox>`, `<PasswordInput>`, `<RadioGroup>`, `<ConfirmDialog>`, `<ContextMenu>`, `<ErrorBanner>`, `<Tooltip>`) — never hand-roll
- **Accessibility**: Every icon-only button needs `aria-label`; decorative icons need `aria-hidden="true"`; every dialog needs `<DialogDescription>`; required fields need `aria-required="true"`
- **Button rows**: buttons side by side use one size and one width, and stay on one line at every width, a side panel open in the smallest window (640 px, the main window's minimum) included: they never wrap. A row takes `BUTTON_ROW` from `ui/button.tsx` (each 7rem where there is room, narrower down to its words where not; `DialogFooter` uses it); where even their words do not fit, buttons with an icon show it alone below a container width (`@container` on the row, words in a span that turns `sr-only`, the words kept in the `title` and the accessible name), or the row scrolls sideways (the Files toolbar), with `own-scrollbar` so its bar takes room under the buttons instead of covering them and their clicks. The main action is last, on the right. Chips, tags and choices are not rows of buttons. `src/test/buttonRows.test.tsx` lists every `flex-wrap` left with its reason, and spec 22 checks the rows in the real app at 640 px; a view header is a `<ViewHeader>` (`ui/view-header.tsx`), one line, whose buttons take `HEADER_BUTTON` from `ui/button.tsx` and their words `HEADER_WORDS`, shown only where there is room. Never size a row's buttons one by one. A button with words is as high as a field (`h-9`, `sm` included); only `xs` and the compact places (terminal tabs, the Files panes, the transfer list, the interpreter presets) set their own height. Every button in a row has a border or a fill: no `ghost` beside them. A button that adds a thing is a plus and the thing ("+ Connection"), without "New", in the view's header only: an empty list repeats no button
- **Wording**: busy labels end in the ellipsis character `…`, never `...` ("Saving…"); a menu item or button that asks something before it acts (a form, a dialog, a confirmation) ends in `…` ("Delete…", "Run…"); a button says one word ("Edit", "Delete"), in a confirmation too: its title and description name what it acts on and how many, and the button's `aria-label` (and `title`, where the word alone is not enough) says it in full. A count that changes goes beside the button. The answers of `ConflictDialog` ("Keep both", "Add missing") are the exception; **Save** changes something that exists, **Create** makes it; American spelling (color, license); "connection" for a saved item, "host" for the machine
- **Not possible now**: an action that cannot be done in the present state (Disconnect with nothing open, Clear on an empty list) is passed as `disabled`, never left to fail. A button, and the Actions menu of a selection (`grayUnavailable`), show it greyed out; `<ContextMenu>` leaves it out of a right-click or ⋯ menu. What the item can never do (Browse files on a port forward) is not passed at all. A form's Save stays enabled and says what is wrong under the field; a credential in use keeps Delete…, whose dialog lists the connections to edit
- **Button hints**: an icon-only `<Button>` takes `title` beside its `aria-label`, in a toolbar, a header or a list's row; `<Button>` shows it as the shared tooltip, on hover (`Hint` in `ui/tooltip.tsx`, which a raw button can use too). It is a tooltip per button, which about doubles a list's first render (45 ms for 100 rows, 360 ms for 1000): a list meant to hold many hundreds needs one shared tooltip instead, as `RowDetailsTooltip` is for the connection tiles
- **Side by side fields**: only two parts of one value (Host + Port, Font + Font size); separate settings are stacked
- **Field help**: the explanation of a form field goes behind the `?` of `<FieldLabel help helpId>` (`src/components/ui/field-help.tsx`), not in a paragraph under the field; only an error or a warning about the value typed shows under it. A long form groups its fields with `<FormSection>`. Placeholders use `placeholder:text-placeholder`
- **Styling**: Use `text-muted-foreground-soft` for tertiary metadata (not `/70` opacity blends); use `text-destructive` for error text (never `--destructive` or hex). Status takes the theme's tokens, never a Tailwind palette class (`green-500`, `amber-600`…): `text-success` / `text-warning` for text, `bg-success` / `bg-warning` (and `/10` tints) for dots, bars and banners. The twelve user colors live only in `globals.css` (`--oc-*`, one value per theme, and `--oc-*-fill`, the shade under a button's label, which is white in both themes); read them with `colorCss` from `src/lib/colors.ts`, and show a connection's color with `<ItemIcon>` in a list and `<ColorStripe>` on a tab or in the picker. The accent is for actions and focus: a picked choice is a neutral fill (`bg-accent`), and a row's buttons, Delete included, stay neutral until hover or focus. `src/test/themeContrast.test.ts` reads the tokens from the CSS and checks their contrast
- **Forms**: Mount `<ConnectionForm>` / `<CredentialForm>` once, in their view (the connection form through `ConnectionFormPanel`, which Connections and Port forwards each mount: one view is on screen at a time); they open as the right-hand side panel beside the list; use `useUnsavedChangesGuard`; on success close directly (not through `requestClose`), so the save never asks; submit `useActionState` actions with `onSubmit={submitWithoutReset(action)}` (`src/lib/formSubmit.ts`), never `<form action>` (its automatic reset puts Radix Select/Checkbox/RadioGroup back to their initial value after a refused save); keep inline field errors in `useFieldErrors`
- **Destructive actions**: Always go through `<ConfirmDialog>`; never hand-roll overlays
- **Dialogs**: Opened from React state (no `<DialogTrigger>`); `<DialogContent>` docks into the side panel column (`kind="panel"`) and handles focus-restore automatically. The only exceptions are confirmations, centred over a dimmed app (`kind="confirm"` with `<Dialog modal>`, normally through `<ConfirmDialog>`), and the command palette with the connect picker, which share one box (`"palette"`). Never add any other floating or modal overlay
- **Overlays**: anything portaled mounts in `overlayHost()` (`src/lib/overlayHost.ts`), never `document.body`: a new last child of `body` restyles the whole app in WebKit
- **Lists of items**: Connections, Credentials, Port forwards and Snippets each offer a list and tiles, drawn with `src/components/ui/item-list.tsx`: rows in one box (`LIST_BOX`), or cards (`TILE_GRID`, `TILE`), each an `ITEM` that starts with an `<ItemIcon>` in its color. Their sizes are the `--item-*` variables (`ITEM_NAME`, `ITEM_TEXT`, `ITEM_BUTTON`), which the Item size setting changes: never a fixed text or button size there. Nothing expands, except a connection row on its details (its triangle, Right and Left; a tile has `RowDetailsTooltip` instead) and Git Sync's changes and history, whose open row keeps its header in sight with `sticky`; an error goes under the item, and a double-click on an item does its main action (connect, start, or edit a credential or a snippet), never on its buttons. Tags are a filter (`TagFilter`), not a layout
- **Lists that can be long**: draw them through `useFirstScreen` (the first screen at once, the rest in steps); rows are `memo` components whose props all keep their identity (`useLatestCallback`, `useRovingFocus`), so a focus move or a menu redraws at most the rows that changed
- **Mutex hygiene**: Prefer atomics, channels and `DashMap` over a shared `Mutex` in worker threads; where a `Mutex` is unavoidable recover from poisoning with `lock().unwrap_or_else(|e| e.into_inner())`, and use `lock().map_err(...)?` on the managed-state path
- **Port inputs**: Use `parsePort` from `src/lib/port.ts` — never `parseInt(input) || 22`
- **Keyboard shortcuts**: Add an entry to `SHORTCUTS` in `src/hooks/useGlobalShortcuts.ts` (with `available`, it is listed in the command palette too; any other action goes in `src/services/commands.ts`); document new ones in `docs/features.md`
- **Context menus**: Always use `<ContextMenu>` + `useContextMenu()`; wire `onKeyDown` on every trigger
- **Menus and actions**: one item, one list of actions, wherever it is asked for. (1) Every item a person acts on (a row, tile, tab, pane, file, transfer, history entry) opens its menu on a right-click anywhere in it (but on text that keeps the app's Copy, as a forward's error), on Shift+F10 and on the Menu key; its ⋯ button, if it has one, opens the same list. (2) The menu starts with the actions of the item's own buttons, in the order the buttons show; then its other actions; then Edit… / Clone… / Move…; then Delete… (or Close, Remove) set apart at the end, wherever its button is. (3) One action has one wording everywhere: the menu label, the button's `title` and the command palette's label are the same words; a `title` may add a shortcut in brackets ("Close tab (⌘W)") or an explanation after a colon, and the `aria-label` may add the item's name. A label ends in "…" exactly when the action asks something before it acts. (4) Keys on a focused item do what its menu does: Enter is the main action, Delete (⌘⌫ on macOS) is Delete…, F2 is Rename… where there is one. (5) An action not possible now is left out of a right-click or ⋯ menu, and greyed in a toolbar and in the selection's Actions menu (see "Not possible now"). `src/test/menusSweep.test.tsx` checks them on every list of items on each PR (rule 4 on each list's first item, where the item takes the focus; rule 3 as buttons against their menu, and no action worded both with and without "…" across menus, buttons and the palette), and `e2e/specs/33-menus-sweep.spec.ts` right-clicks most of the same lists in the real app: a new list of items is one entry of their `VIEWS`, and a button that is honestly no menu action goes in `NOT_MENU_ACTIONS` with its reason
- **Reduced motion**: Handled globally in `globals.css` with `0.01ms` (not `0s`) — never add component-level bypasses

## Playwright MCP (optional, for visual testing)

Point at `http://localhost:1420` (run `npm run dev` first). Add to `~/.copilot/mcp-config.json`:
```json
{ "mcpServers": { "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] } } }
```

## End-to-End Tests

- **Stack**: `tauri-driver` + WebdriverIO + Mocha (TypeScript). Specs in `e2e/specs/`, helpers in `e2e/helpers/`, selectors in `e2e/helpers/selectors.ts` (single source of truth).
- **CI**: `.github/workflows/e2e.yml` runs on push to `main`, version tag pushes (`v*`), pull requests that change more than docs, and `workflow_dispatch`. Advisory status — not a required PR gate, but failures surface on the PR. The specs run in four groups side by side (`e2e/shard.ts`), each with its own app and data folder, so a spec never relies on one run before it; add a new spec's CI time to `SPEC_SECONDS` there.
- **Local**: `npm run e2e` runs the suite inside a Linux container (tauri-driver doesn't run on macOS). Requires Docker.
- **Several checkouts**: every worktree is the same Compose project by default, so `npm run e2e` in one recreates another's fixtures. Run side by side with `COMPOSE_PROJECT_NAME=ssix-<name> SSIX_PORT_PREFIX=<3 digits> npm run e2e` (see `docker/README.md`).
- **Storage isolation**: `SSIX_DATA_DIR` env var (honored by `storage::data_dir()` and `keychain::secrets_path()`) points to a per-suite `mkdtemp`. The Tauri app is spawned once via `tauri-driver` and inherits the env, so all specs of a run (of a CI group) share one data dir — cross-spec isolation relies on every spec using unique credential / connection names.
- **SSH targets**: `docker/docker-compose.yml` defines five alpine sshd servers (`server-a/b/c/d/e`) with healthchecks; `server-e` is keyboard-interactive only. The `e2e-runner` service (under `e2e` profile) is the dockerized runner.
- **Adding a testid**: register the selector in `e2e/helpers/selectors.ts`, add `data-testid="<kebab>"` to the component, and (if the element represents a row) include `data-name` so specs can locate by user-visible name.
- **Artifacts**: failures upload `e2e/.artifacts/` (screenshots) from CI.
