/**
 * The menus sweep: every item a person acts on, in every view that lists
 * items, against the rules of "Menus and actions" in AGENTS.md. A new view
 * is one entry of `VIEWS`; a button that is honestly no menu action is one
 * entry of `NOT_MENU_ACTIONS`, with its reason. `e2e/specs/33-menus-sweep.spec.ts`
 * does the same right-clicks in the real app.
 */
import { beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import React from "react";
import { renderInPanel } from "./panel";
import { invoke } from "@/lib/tauri";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { PortForwardsView } from "@/components/views/PortForwardsView";
import { CredentialsView } from "@/components/views/CredentialsView";
import { SnippetsView } from "@/components/views/SnippetsView";
import { RunHistoryPanel } from "@/components/scripts/RunHistoryPanel";
import { FilesView } from "@/components/views/FilesView";
import { BackupsList } from "@/components/settings/BackupsList";
import { HighlightRules } from "@/components/settings/HighlightRules";
import { GitSyncView } from "@/components/views/GitSyncView";
import { TerminalTabs, type TerminalTab } from "@/components/terminal/TerminalTabs";
import { SHORTCUTS } from "@/hooks/useGlobalShortcuts";
import { paletteCommands } from "@/services/commands";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import { useViewStore } from "@/store/useViewStore";
import type { AppSettings, Connection, Credential, FileEntry, PaneTarget, RunRecord } from "@/types";
import type { Transfer } from "@/store/sftp/model";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);
vi.mock("@/components/terminal/Terminal", () => ({
  Terminal: ({ sessionId }: { sessionId: string }) => <div data-testid={`terminal-${sessionId}`} />,
}));
// A button's `title` shows as a tooltip on hover, which jsdom has no pointer for: kept on the button instead.
vi.mock("@/components/ui/tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/tooltip")>()),
  Hint: ({ label, children }: { label: string; children: React.ReactElement }) =>
    React.cloneElement(children as React.ReactElement<Record<string, unknown>>, { "data-hint": label }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

// ---------------------------------------------------------------- demo data

const credential: Credential = { id: "k1", name: "deploy-key", username: "me", type: "password", password: "x" };
const web: Connection = { id: "c1", name: "web", host: "web.example", port: 22, type: "direct", credential_id: "k1", folder: "prod" };
const db: Connection = { id: "c2", name: "db", host: "db.example", port: 22, type: "direct", credential_id: "k1" };
const tunnel: Connection = {
  id: "f1",
  name: "tunnel",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "k1",
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
};
const running: Connection = { ...tunnel, id: "f2", name: "running-tunnel", local_port: 8081 };
const CONNECTIONS = [web, db, tunnel, running];
const sshKey: Credential = { id: "k2", name: "ops-key", username: "ops", type: "ssh_key", private_key_path: "/home/me/.ssh/id_ed25519" };

const file = (dir: string, name: string, patch: Partial<FileEntry> = {}): FileEntry => ({
  name,
  path: `${dir}/${name}`,
  kind: "file",
  target_is_dir: false,
  size: 2048,
  modified: 100,
  mode: 0o644,
  ...patch,
});
const LOCAL = [file("/work", "docs", { kind: "dir", size: null, mode: 0o755 }), file("/work", "a.txt")];
const REMOTE = [file("/home/me", "site", { kind: "dir", size: null, mode: 0o755 }), file("/home/me", "conf.txt")];

const ran = (patch: Partial<RunRecord>): RunRecord => ({
  id: "r1",
  saved_at: 2_000,
  command: "uptime",
  platform: "posix",
  terminal: false,
  hosts: [{ connection_id: "c1", connection_name: "web" }],
  ...patch,
});
const RUNS = [ran({}), ran({ id: "r2", snippet_id: "s1", name: "tail", command: "tail -f x", terminal: true })];

const transfer = (id: string, name: string, status: Transfer["status"]): Transfer => ({
  id,
  input: { direction: "upload" } as Transfer["input"],
  name,
  status,
  cancelling: false,
  bytesDone: 1,
  bytesTotal: 4,
  filesDone: 0,
  filesTotal: 1,
  skipped: 0,
  kept: 0,
  planned: true,
  notes: [],
  notesDropped: 0,
  error: status === "failed" ? "No space left" : null,
  conflict: null,
});

const commit = (n: number, first = false) => ({
  hash: String(n).repeat(40),
  subject: `sync: add web-${n}`,
  author: "me",
  date: "2026-12-14T10:00:00+01:00",
  first,
});

/** The stores the views read, put back as they were before each showing: what one action opened must not be open for the next. */
const STORES = [
  useConnectionsStore,
  useCredentialsStore,
  useDialogsStore,
  useGitSyncStore,
  usePortForwardsStore,
  useRunHistoryStore,
  useScriptsStore,
  useSftpStore,
  useSnippetsStore,
  useTerminalsStore,
  useTypedCommandsStore,
  useViewStore,
] as { getState: () => object; setState: (state: object, replace: true) => void }[];
const initialStates = STORES.map((store) => store.getState());
const resetStores = () => STORES.forEach((store, i) => store.setState(initialStates[i], true));

/** What the backend answers. */
function answer(command: string, args: Record<string, unknown> = {}): unknown {
  switch (command) {
    case "get_snippets":
      return [{ id: "s1", name: "tail", command: "tail -f {{file}}" }];
    case "get_scripts":
      return [{ id: "p1", name: "clean", body: "import os\n", platform: "posix", interpreter: "python3 -" }];
    case "get_runs":
      return RUNS;
    case "list_backups":
      return {
        dir: "/home/me/.ssix/backups",
        backups: ["ssix-backup-b.zip", "ssix-backup-a.zip"].map((name) => ({
          name,
          created_at: Date.UTC(2026, 9, 30, 15, 45),
          size: 2048,
          reason: "manual",
          files: ["data.json"],
          error: null,
        })),
      };
    case "sftp_local_home":
      return "/work";
    case "sftp_connect":
      return { session_id: "s1", start_path: "/home/me", label: "me@web" };
    case "sftp_list": {
      const remote = (args.target as PaneTarget).side === "remote";
      const path = args.path as string;
      const entries = remote ? (path === "/home/me" ? REMOTE : []) : path === "/work" ? LOCAL : [];
      return { path, parent: "/", entries, omitted: 0, truncated: false };
    }
    case "git_sync_commit_changes":
      return [];
    default:
      return undefined;
  }
}

/** The callbacks a view is given: what an action did is which of them it called. */
const spies = new Map<string, Mock>();
function spy(name: string): Mock {
  const fn = vi.fn();
  spies.set(name, fn);
  return fn;
}

const settings = (patch: Partial<AppSettings> = {}): AppSettings => ({ ...useSettingsStore.getState().settings, ...patch });

function connectionsView(layout: AppSettings["connection_layout"]) {
  return () => {
    useConnectionsStore.setState({ connections: CONNECTIONS, error: null, isLoading: false });
    renderInPanel(
      <ConnectionsView
        connections={CONNECTIONS}
        credentials={[credential]}
        settings={settings({ connection_layout: layout })}
        onLayoutChange={spy("onLayoutChange")}
        onItemSizeChange={spy("onItemSizeChange")}
        onShowAddressesChange={spy("onShowAddressesChange")}
        onSubmit={spy("onSubmit")}
        onCloneSubmit={spy("onCloneSubmit")}
        onCreateCredential={spy("onCreateCredential")}
        onDiscardCredential={spy("onDiscardCredential")}
        onDelete={spy("onDelete")}
        onConnect={spy("onConnect")}
      />,
    );
  };
}

const TAB: TerminalTab = {
  id: "t1",
  panes: [
    { sessionId: "a", connectionName: "web", connection: web },
    { sessionId: "b", connectionName: "db", connection: db },
  ],
};

// ---------------------------------------------------------------- the views

interface SweptView {
  name: string;
  /** Renders the view with a few demo items, and waits for them. */
  show: () => void | Promise<void>;
  /** What finds the items a person acts on. */
  items: string;
  /** Within an item, what takes the keyboard focus, when not the item itself. */
  focus?: string;
  /** Mouse-only close affordances that are no `<button>` but say what they do in a `title`. */
  extraButtons?: string;
  /** The menu label of what Enter does on a focused item. */
  enter?: string;
}

const VIEWS: SweptView[] = [
  { name: "Connections (list)", show: connectionsView("list"), items: '[data-testid^="connection-row-"]', enter: "Connect" },
  { name: "Connections (tiles)", show: connectionsView("tile"), items: '[data-testid^="connection-row-"]', enter: "Connect" },
  {
    name: "Connections (folders)",
    show: connectionsView("folders"),
    items: '[data-testid^="connection-row-"], [data-testid="folder-row"]',
  },
  {
    name: "Port forwards",
    show: () => {
      usePortForwardsStore.setState({ sessions: [{ sessionId: "fs1", connectionName: running.name, connection: running }] });
      renderInPanel(
        <PortForwardsView
          connections={CONNECTIONS}
          credentials={[credential]}
          onCloseSession={spy("onCloseSession")}
          onConnect={spy("onConnect")}
          onEdit={spy("onEdit")}
          onDelete={spy("onDelete")}
          onClone={spy("onClone")}
        />,
      );
    },
    items: '[data-testid^="forward-row-"]',
    enter: "Connect",
  },
  {
    name: "Credentials",
    show: () => {
      useCredentialsStore.setState({ credentials: [credential], error: null, isLoading: false });
      renderInPanel(
        <CredentialsView
          credentials={[credential, sshKey]}
          settings={settings()}
          onLayoutChange={spy("onLayoutChange")}
          onItemSizeChange={spy("onItemSizeChange")}
          onSubmit={spy("onSubmit")}
        />,
      );
    },
    items: '[data-testid^="credential-row-"]',
    enter: "Edit…",
  },
  {
    name: "Snippets",
    show: async () => {
      renderInPanel(<SnippetsView settings={settings()} onLayoutChange={spy("onLayoutChange")} onItemSizeChange={spy("onItemSizeChange")} />);
      await screen.findByTestId("snippet-list");
    },
    items: '[data-testid="snippet-row"]',
    enter: "Edit…",
  },
  {
    name: "Run history",
    show: async () => {
      useRunHistoryStore.setState({ open: true, runs: [], error: null });
      renderInPanel(<RunHistoryPanel />);
      await screen.findAllByTestId("run-history-row");
    },
    items: '[data-testid="run-history-row"]',
  },
  {
    name: "Files",
    show: async () => {
      renderInPanel(<FilesView />);
      await waitFor(() => expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work"));
      await act(() => useSftpStore.getState().connect("c1"));
      await waitFor(() => expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"));
    },
    items: '[data-testid="file-row"]',
    enter: "Open",
  },
  {
    name: "Transfers",
    show: () => {
      useSftpStore.setState({
        transfers: [transfer("x1", "big.iso", "running"), transfer("x2", "a.txt", "failed"), transfer("x3", "b.txt", "done")],
      });
      renderInPanel(<FilesView />);
    },
    items: '[data-testid="files-transfer"]',
  },
  {
    name: "Settings › Backups",
    show: async () => {
      renderInPanel(<BackupsList />);
      await screen.findAllByTestId("backup-row");
    },
    items: '[data-testid="backup-row"]',
  },
  {
    name: "Settings › Highlighted words",
    show: () => {
      const form = settings({ highlight_rules: [{ word: "error", color: "red" }, { word: "warn", color: "yellow" }] });
      renderInPanel(<HighlightRules form={form} errors={{}} applySettings={spy("applySettings")} commitTextSettings={spy("commitTextSettings")} />);
    },
    items: '[data-testid="settings-highlight-rule"]',
  },
  {
    name: "Git Sync history",
    show: () => {
      useGitSyncStore.setState({
        status: {
          configured: true,
          repo_path: "/tmp/repo",
          branch: "main",
          remote: "origin",
          has_local_changes: false,
          has_remote_changes: false,
          ahead: 0,
          behind: 0,
          incoming: 0,
        },
        changes: [],
        history: [commit(2), commit(1, true)],
        isLoading: false,
        error: null,
        fetchStatus: vi.fn().mockResolvedValue(undefined),
        reviewGoBack: spy("reviewGoBack"),
      });
      renderInPanel(<GitSyncView />);
    },
    items: '[data-testid="git-sync-commit"]',
    focus: "button",
  },
  {
    name: "Terminal tabs and panes",
    show: () => {
      useTerminalsStore.setState({ tabs: [TAB], activeTabId: "t1" });
      renderInPanel(
        <TerminalTabs
          tabs={[TAB, { id: "t2", panes: [{ sessionId: "c", connectionName: "db", connection: db }] }]}
          activeTabId="t1"
          onSelectTab={spy("onSelectTab")}
          onCloseTab={spy("onCloseTab")}
          onCloseTabs={spy("onCloseTabs")}
          onClosePane={spy("onClosePane")}
          onNewTab={spy("onNewTab")}
          onRetry={spy("onRetry")}
          onEdit={spy("onEdit")}
          moveTab={{ label: "Move to new window", onMove: spy("onMove") }}
          browse
        />,
      );
    },
    items: '[role="tab"], [data-testid="terminal-pane-header"]',
    extraButtons: '[data-testid^="close-tab-"]',
  },
];

// ---------------------------------------------------------------- what is allowed

/** Buttons in an item that are honestly no action on it, so no menu item. */
const NOT_MENU_ACTIONS: { selector: string; reason: string }[] = [
  { selector: "[aria-expanded]:not([aria-haspopup])", reason: "a disclosure triangle shows the row's details; it changes nothing" },
  { selector: '[role="combobox"]', reason: "a value picked in place (a highlighted word's colour), not an action" },
  { selector: '[role="checkbox"]', reason: "picks the row for the selection's Actions, which is no action on the row" },
];

/**
 * Icon buttons named by their `aria-label` alone. A connection row's disclosure triangle:
 * a hint per row costs about a fifth of a 1000-row list's render (AGENTS.md, Button hints),
 * and its state is said by `aria-expanded` and the turned triangle.
 */
const NO_HINT = '[data-testid^="connection-expand-"]';

/** Labels that may appear both with and without "…", because they are two actions. */
const TWO_ACTIONS: Record<string, string> = {
  Connect: "Connect opens one connection; Connect… opens several, and asks how first",
  Edit: "a file's Edit opens the file itself, as Open does; an item's Edit… opens its form",
};

// ---------------------------------------------------------------- reading the page

interface Entry {
  label: string;
  /** A separator comes before it. */
  apart: boolean;
}

/** The menu open now, in order; null when none is. */
function openMenu(): Entry[] | null {
  const menus = screen.queryAllByRole("menu");
  if (menus.length === 0) return null;
  const entries: Entry[] = [];
  let apart = false;
  for (const child of menus[menus.length - 1].children) {
    if (child.getAttribute("role") === "separator") apart = true;
    else {
      entries.push({ label: child.textContent ?? "", apart });
      apart = false;
    }
  }
  return entries;
}

function closeMenu() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
}

/** What opening the menu `open` shows, then closed again: Escape must close it, or the next item would read it. */
async function menuFrom(open: () => void): Promise<Entry[] | null> {
  open();
  await act(() => Promise.resolve());
  const entries = openMenu();
  if (entries) closeMenu();
  await act(() => Promise.resolve());
  expect(screen.queryAllByRole("menu"), "Escape closes the menu").toHaveLength(0);
  return entries;
}

/** A button's hint: its `title`, which `<Button>` shows as a tooltip (`data-hint` here). */
function hintOf(button: HTMLElement): string | null {
  return button.getAttribute("title") ?? button.getAttribute("data-hint");
}
/** The words of a hint, without a shortcut in brackets or an explanation after a colon. */
const wordsOf = (hint: string) => hint.replace(/ \((?:⌘|⌃|⌥|⇧|Ctrl|Alt|Shift)[^)]*\)$/, "").split(": ")[0];
const iconOnly = (button: HTMLElement) => !button.textContent?.trim();

function ownButtons(view: SweptView, item: HTMLElement): HTMLElement[] {
  const selector = view.extraButtons ? `button, ${view.extraButtons}` : "button";
  return [...item.querySelectorAll<HTMLElement>(selector)].filter((button) => button.closest(view.items) === item);
}
const allowed = (button: HTMLElement) => NOT_MENU_ACTIONS.some(({ selector }) => button.matches(selector));
const isMore = (button: HTMLElement) => button.getAttribute("aria-haspopup") === "menu";
const isDisabled = (button: HTMLElement) => (button as HTMLButtonElement).disabled === true;
/** Delete… and its like stay apart at the end of a menu, wherever their button is. */
const endsTheMenu = (label: string) => /^(Delete|Close|Remove)\b/.test(label);
/** What changes the item itself, just before Delete…. */
const EDITS = /^(Edit…|Clone…|Move\b.*…)$/;

/** Where a right-click on the item lands: the item, or the part of it that takes the keyboard when the view names one. */
const clickTarget = (view: SweptView, item: HTMLElement) => (view.focus && item.querySelector<HTMLElement>(view.focus)) || item;

function focusTarget(view: SweptView, item: HTMLElement): HTMLElement | null {
  if (view.focus) return item.querySelector<HTMLElement>(view.focus);
  if (item.matches("button, [tabindex]")) return item;
  // An item that takes no focus itself: Shift+F10 comes from one of its buttons.
  return item.querySelector<HTMLElement>("button, [tabindex]");
}

/** The views whose items were swept; the "…" rule needs all of their labels. */
const viewsSwept = new Set<string>();

/** Every label of every place an action is named, for the "…" rule. */
const labelsSeen = new Map<string, Set<string>>();
function saw(label: string, where: string) {
  if (!labelsSeen.has(label)) labelsSeen.set(label, new Set());
  labelsSeen.get(label)!.add(where);
}

const nameOf = (item: HTMLElement) =>
  item.getAttribute("data-name") ?? item.getAttribute("aria-label") ?? item.closest("[data-session-id]")?.getAttribute("data-session-id") ?? "?";

/** What an action did: the callbacks it called, the commands it sent, the dialogs it asked for and those open after it. */
function effects(dialogsBefore: object): string[] {
  // A question the app shows, not the view: its view only asks the dialogs store for it.
  const asked = Object.entries(useDialogsStore.getState())
    .filter(([key, value]) => typeof value !== "function" && value !== (dialogsBefore as Record<string, unknown>)[key])
    .map(([key, value]) => `asks ${key} ${JSON.stringify(value)}`);
  const called = [...spies].flatMap(([name, fn]) => fn.mock.calls.map((args) => `${name}(${JSON.stringify(args)})`));
  const sent = invokeMock.mock.calls.map(([command, args]) => `invoke ${command} ${JSON.stringify(args)}`);
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].map(
    (dialog) => `dialog ${dialog.querySelector("h2")?.textContent ?? dialog.getAttribute("aria-label")}`,
  );
  // A field opened in place, as a file's Rename… opens one in its row.
  const field = document.activeElement?.matches("input, textarea")
    ? [`field ${document.activeElement.getAttribute("data-testid") ?? document.activeElement.getAttribute("aria-label")}`]
    : [];
  return [...called, ...sent, ...asked, ...dialogs, ...field];
}

/** Shows the view afresh, does `act` on its first item, and says what that did. */
async function effectOf(view: SweptView, action: (item: HTMLElement) => void | Promise<void>): Promise<string[]> {
  cleanup();
  resetStores();
  await view.show();
  await act(() => Promise.resolve());
  for (const fn of spies.values()) fn.mockClear();
  invokeMock.mockClear();
  const item = document.querySelector<HTMLElement>(view.items)!;
  const dialogsBefore = useDialogsStore.getState();
  await action(item);
  // A menu item runs a microtask after its click; what it opens may read something first.
  for (let tick = 0; tick < 10; tick++) await act(() => new Promise((resolve) => setTimeout(resolve)));
  return effects(dialogsBefore);
}

async function chooseInMenu(view: SweptView, item: HTMLElement, label: string) {
  fireEvent.contextMenu(clickTarget(view, item));
  await act(() => Promise.resolve());
  const menu = screen.getAllByRole("menu").at(-1)!;
  const choice = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((entry) => entry.textContent === label)!;
  fireEvent.click(choice);
}

// ---------------------------------------------------------------- the sweep

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  spies.clear();
  resetStores();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string, args?: unknown) => answer(command, args as Record<string, unknown>) as never);
});

describe("menus sweep", () => {
  it.each(VIEWS)("$name", async (view) => {
    await view.show();
    await act(() => Promise.resolve());
    const items = [...document.querySelectorAll<HTMLElement>(view.items)];
    expect(items.length, "the view shows its demo items").toBeGreaterThan(0);
    const problems: string[] = [];
    let firstMenu: Entry[] | null = null;

    for (const item of items) {
      const at = `${view.name} › ${nameOf(item)}`;
      // Rule 1: right-click, Shift+F10, the Menu key and ⋯ open the same list.
      const menu = await menuFrom(() => fireEvent.contextMenu(clickTarget(view, item)));
      if (!menu) {
        problems.push(`${at}: a right-click opens no menu`);
        continue;
      }
      firstMenu ??= menu;
      const labels = menu.map((entry) => entry.label);
      for (const label of labels) saw(label, `${at} (menu)`);
      const focused = focusTarget(view, item);
      if (!focused) problems.push(`${at}: nothing in it takes the keyboard`);
      else {
        for (const [key, init] of [
          ["Shift+F10", { key: "F10", shiftKey: true }],
          ["the Menu key", { key: "ContextMenu" }],
        ] as const) {
          focused.focus();
          const byKey = await menuFrom(() => fireEvent.keyDown(focused, init));
          if (!byKey) problems.push(`${at}: ${key} opens no menu`);
          else if (byKey.map((e) => e.label).join(" / ") !== labels.join(" / "))
            problems.push(`${at}: ${key} opens another list than a right-click`);
        }
      }
      const buttons = ownButtons(view, item);
      // Anywhere in it: a right-click on one of its buttons opens the item's menu too.
      for (const button of buttons.filter((b) => !isDisabled(b))) {
        const onButton = await menuFrom(() => fireEvent.contextMenu(button));
        if (onButton?.map((e) => e.label).join(" / ") !== labels.join(" / "))
          problems.push(`${at}: a right-click on its button "${button.getAttribute("aria-label") ?? button.textContent}" opens another list`);
      }
      const more = buttons.find(isMore);
      if (more && !isDisabled(more)) {
        const fromMore = await menuFrom(() => fireEvent.click(more));
        if (fromMore?.map((e) => e.label).join(" / ") !== labels.join(" / "))
          problems.push(`${at}: its ⋯ opens another list than a right-click`);
      }

      // Rule 3: every button is named by a hint, which is the words of a menu item.
      const actions: { label: string; enabled: boolean }[] = [];
      for (const button of buttons) {
        const hint = hintOf(button);
        if (iconOnly(button) && !button.getAttribute("aria-label") && button.tagName === "BUTTON")
          problems.push(`${at}: an icon-only button has no aria-label`);
        if (iconOnly(button) && !hint && !button.matches(NO_HINT)) problems.push(`${at}: the icon-only button "${button.getAttribute("aria-label")}" has no title`);
        if (isMore(button) || allowed(button)) continue;
        const label = hint ? wordsOf(hint) : (button.textContent ?? "").trim();
        if (!label) continue;
        saw(label, `${at} (button)`);
        actions.push({ label, enabled: !isDisabled(button) });
      }
      for (const { label, enabled } of actions) {
        // Rule 5: what cannot be done now is greyed on its button, and left out of the menu.
        if (enabled && !labels.includes(label)) problems.push(`${at}: its button "${label}" is not in its menu (${labels.join(" / ")})`);
        if (!enabled && labels.includes(label)) problems.push(`${at}: its greyed button "${label}" is in its menu`);
      }
      // Rule 2: the buttons' actions come first, in their order; Delete… and its like apart at the end.
      const first = actions.filter((a) => a.enabled && !endsTheMenu(a.label)).map((a) => a.label);
      if (first.length > 0 && labels.slice(0, first.length).join(" / ") !== first.join(" / "))
        problems.push(`${at}: its menu starts "${labels.slice(0, first.length).join(" / ")}", its buttons "${first.join(" / ")}"`);
      const lastGroup = labels.slice(Math.max(0, ...menu.map((entry, i) => (entry.apart ? i : 0))));
      for (const { label } of actions.filter((a) => a.enabled && endsTheMenu(a.label)))
        if (!lastGroup.includes(label)) problems.push(`${at}: its button "${label}" is not in the last part of its menu`);
      const editing = labels.findIndex((label) => EDITS.test(label));
      const misplaced = editing < 0 ? [] : labels.slice(editing).filter((label) => !EDITS.test(label) && !endsTheMenu(label));
      if (misplaced.length > 0) problems.push(`${at}: "${misplaced.join(" / ")}" comes after its Edit… / Clone… / Move…`);
      const deleting = labels.findIndex((label) => /^Delete\b/.test(label));
      if (deleting >= 0) {
        const last = menu[menu.length - 1];
        if (!/^Delete\b/.test(last.label)) problems.push(`${at}: its menu ends with "${last.label}", not a Delete…`);
        else if (menu.length > 1 && !last.apart) problems.push(`${at}: its "${last.label}" is not set apart`);
      }
    }

    // Rule 4: keys on a focused item do what its menu does, on its first item. An item that takes
    // no focus itself (a transfer, a backup) has none: keys on its buttons are theirs.
    const firstItem = items[0];
    if (firstMenu && (view.focus || firstItem.matches("[tabindex], button"))) {
      const labels = firstMenu.map((e) => e.label);
      // The Delete… set apart at the end, as rule 2 has it.
      const deleting = [labels.at(-1)!].find((label) => /^Delete\b.*…$/.test(label));
      const keys: [string, Record<string, unknown>, string | undefined][] = [
        ["Enter", { key: "Enter" }, view.enter],
        ["Delete", { key: "Delete" }, deleting],
        ["⌘⌫", { key: "Backspace", metaKey: true }, deleting],
        ["F2", { key: "F2" }, labels.find((label) => /^Rename\b/.test(label))],
      ];
      // ⌘⌫ is a macOS key; jsdom on a Mac is detected as Windows, so the sweep pins macOS here only.
      const mac = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)");
      for (const [key, init, label] of keys) {
        if (!label) continue;
        const byKey = await effectOf(view, (item) => {
          const focused = focusTarget(view, item)!;
          focused.focus();
          fireEvent.keyDown(focused, init);
        });
        const byMenu = await effectOf(view, (item) => chooseInMenu(view, item, label));
        if (byMenu.length === 0) problems.push(`${view.name}: its menu's ${label} did nothing the sweep can see`);
        else if (byKey.join("\n") !== byMenu.join("\n"))
          problems.push(`${view.name}: ${key} did [${byKey.join("; ")}], its menu's ${label} [${byMenu.join("; ")}]`);
      }
      mac.mockRestore();
    }
    cleanup();
    viewsSwept.add(view.name);
    expect(problems).toEqual([]);
  });

  it("words each action the same way everywhere", () => {
    // Read from every view's menus and buttons above: alone, this would check the palette only.
    expect([...viewsSwept], "run with the whole sweep").toEqual(VIEWS.map((view) => view.name));
    // The command palette and the shortcuts, with everything they can offer available.
    useTerminalsStore.setState({ tabs: [TAB], activeTabId: "t1" });
    useViewStore.setState({ view: "terminals" });
    useTypedCommandsStore.setState({ commands: ["ls"] } as never);
    useGitSyncStore.setState({ status: { ...useGitSyncStore.getState().status, configured: true }, isLoading: false });
    for (const { label } of paletteCommands()) saw(label, "command palette");
    for (const { description, label } of SHORTCUTS) saw(label?.() ?? description.split(": ")[0], "shortcuts");
    useTerminalsStore.setState({ tabs: [], activeTabId: null });

    const problems: string[] = [];
    for (const [label, where] of labelsSeen) {
      if (label.includes("...")) problems.push(`"${label}" has three dots, not "…" (${[...where].join(", ")})`);
      if (!label.endsWith("…")) continue;
      const bare = label.slice(0, -1);
      if (labelsSeen.has(bare) && !(bare in TWO_ACTIONS))
        problems.push(`"${label}" (${[...where].join(", ")}) is also "${bare}" (${[...labelsSeen.get(bare)!].join(", ")})`);
    }
    expect(problems).toEqual([]);
  });
});
