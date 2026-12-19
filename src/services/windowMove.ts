/**
 * Moving a terminal tab, or one pane of it, to another window without reconnecting
 * (`docs/windows.md`). A pane that moves alone becomes a tab of its own there.
 *
 * 1. For a new window, `open_detached_window`, then wait for its page to say
 *    it is ready.
 * 2. `adopt` goes to the target with the tab. The target attaches each
 *    session's output (`adoptOutput`) and answers `adopted` with the sessions
 *    it took.
 * 3. Each attach ends the old channel with `moved`: the source then lets its
 *    terminal finish what it was given, serializes the scrollback and sends it
 *    (`scrollback`). The target writes it before the live output it held.
 * 4. The source drops those panes without disconnecting them.
 */

import type { Terminal } from "@xterm/xterm";
import { invoke } from "@/lib/tauri";
import { windowLabel } from "@/lib/windowLabel";
import { log as appLog } from "@/lib/log";
import { errorMessage } from "@/lib/errors";
import { isLiveShell, registeredTerminal } from "./terminalRegistry";
import { refreshOpenElsewhere } from "./disconnect";
import { outputHeld, outputMoved, releaseOutput } from "@/lib/terminalOutput";
import { useTerminalsStore, type MovedTabPanes } from "@/store/useTerminalsStore";
import type { TerminalTab } from "@/types/sessions";
import type { Connection } from "@/types";
import { useViewStore } from "@/store/useViewStore";

const EVENTS = {
  ready: "ssix:window:ready",
  adopt: "ssix:tab:adopt",
  adopted: "ssix:tab:adopted",
  scrollback: "ssix:tab:scrollback",
} as const;

/** Asks the main window to open a connection's form: the forms live there (`App.tsx` listens). */
export const EDIT_CONNECTION_EVENT = "ssix:connection:edit";

/** How long a new window may take to load, or a target to answer. */
const ANSWER_MS = 20_000;
/** How long an adopted terminal waits for its scrollback before going on without it. */
const SCROLLBACK_MS = 10_000;

interface AdoptMessage extends MovedTabPanes {
  moveId: string;
  from: string;
}

/** Tabs on their way out: a second move would give the same sessions to two windows. */
const moving = new Set<string>();

/** The panes a move takes: the one named, or the whole tab. */
const movedPanes = (tab: TerminalTab, sessionId?: string) =>
  sessionId ? tab.panes.filter((p) => p.sessionId === sessionId) : tab.panes;

/**
 * Only live shells move: a pane connecting, failed, reconnecting or asking a
 * question would lose its state. Nor does a tab already moving, or a pane of it.
 * With `sessionId`, whether that pane can move alone, whatever the others show.
 */
export function tabMovable(tab: TerminalTab, sessionId?: string): boolean {
  const panes = movedPanes(tab, sessionId);
  return (
    !moving.has(tab.id) &&
    panes.length > 0 &&
    panes.every(isLiveShell) &&
    // Still waiting for its scrollback: its terminal is empty, and what it holds would be lost.
    !panes.some((p) => outputHeld(p.sessionId))
  );
}

/** Resolves when `wait` resolves, or rejects with `message` after `ms`. */
function within<T>(wait: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    wait.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * The modes `SerializeAddon` leaves out and a program on screen relies on: how
 * mouse reports are encoded (tmux, htop and mc ask for SGR), a hidden cursor,
 * and the scroll region (`CSI r`, a status line kept in place). xterm's public
 * API tells none of them; `xtermMouseReport.test.ts` runs this against the real
 * xterm, so an upgrade that moves them fails there.
 */
function modesLeftOut(term: Terminal): string {
  const core = (
    term as unknown as {
      _core?: {
        coreMouseService?: { activeEncoding?: string };
        coreService?: { isCursorHidden?: boolean };
        buffer?: { scrollTop?: number; scrollBottom?: number };
      };
    }
  )._core;
  const encoding = core?.coreMouseService?.activeEncoding;
  const { scrollTop = 0, scrollBottom = term.rows - 1 } = core?.buffer ?? {};
  const { cursorX, cursorY } = term.buffer.active;
  // Setting the region moves the cursor home: put it back, counted from the region's top in origin mode.
  const region =
    scrollTop === 0 && scrollBottom === term.rows - 1
      ? ""
      : `\x1b[${scrollTop + 1};${scrollBottom + 1}r\x1b[${cursorY + 1 - (term.modes.originMode ? scrollTop : 0)};${cursorX + 1}H`;
  return (
    (encoding === "SGR" ? "\x1b[?1006h" : encoding === "SGR_PIXELS" ? "\x1b[?1016h" : "") +
    (core?.coreService?.isCursorHidden ? "\x1b[?25l" : "") +
    region
  );
}

/** A terminal's scrollback and modes, once it has parsed everything it was given. */
export async function serializeTerminal(term: Terminal): Promise<string> {
  await new Promise<void>((resolve) => term.write("", resolve));
  const { SerializeAddon } = await import("@xterm/addon-serialize");
  const addon = new SerializeAddon();
  term.loadAddon(addon);
  try {
    return addon.serialize() + modesLeftOut(term);
  } finally {
    addon.dispose();
  }
}

let moveSeq = 0;

/**
 * Move a tab to the window labelled `target`, or to a new one; with
 * `sessionId`, that pane of it alone. The sessions stay connected. Throws when
 * the target did not take it; panes it did not take stay here.
 */
export async function moveTab(tabId: string, target: string | "new", sessionId?: string): Promise<void> {
  const tab = useTerminalsStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab || !tabMovable(tab, sessionId)) return;
  moving.add(tabId);
  // The window opened for the tab, while none of the tab can be in it: closing
  // one that may have taken sessions would end them (`windows::destroyed`).
  const empty: { window: string | null } = { window: null };
  try {
    await handOver(tab, target, empty, sessionId);
  } catch (err) {
    // A window opened for the tab and left without it would stay empty.
    if (empty.window) {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await (await WebviewWindow.getByLabel(empty.window).catch(() => null))
        ?.destroy()
        .catch(() => {});
    }
    throw err;
  } finally {
    moving.delete(tabId);
  }
}

async function handOver(
  { id: tabId }: TerminalTab,
  target: string | "new",
  empty: { window: string | null },
  sessionId?: string,
): Promise<void> {
  const { emitTo, listen } = await import("@tauri-apps/api/event");
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const from = windowLabel();
  const moveId = `${from}:${++moveSeq}`;

  let to = target;
  if (target === "new") {
    // Listening first: the page may load before the label comes back.
    const ready = new Set<string>();
    let heard: (() => void) | null = null;
    const offReady = await listen<{ label: string }>(EVENTS.ready, ({ payload }) => {
      ready.add(payload.label);
      heard?.();
    });
    try {
      to = await invoke<string>("open_detached_window");
      empty.window = to;
      await within(
        new Promise<void>((resolve) => {
          heard = () => ready.has(to) && resolve();
          heard();
        }),
        ANSWER_MS,
        "The new window did not open",
      );
    } finally {
      offReady();
    }
  }

  // As it is now: a new window takes long enough to open for a shell to drop
  // or ask a login question, and that state would not travel.
  const tab = useTerminalsStore.getState().tabs.find((t) => t.id === tabId);
  const panes = tab ? movedPanes(tab, sessionId) : [];
  if (!tab || panes.length === 0 || !panes.every(isLiveShell)) {
    throw new Error("What was to move no longer shows live shells only, so it stays here");
  }

  let answered: (ids: string[]) => void = () => {};
  const adopted = new Promise<string[]>((resolve) => (answered = resolve));
  const offAdopted = await getCurrentWebviewWindow().listen<{ moveId: string; sessionIds: string[] }>(
    EVENTS.adopted,
    ({ payload }) => payload.moveId === moveId && answered(payload.sessionIds),
  );
  let sessionIds: string[];
  try {
    const message: AdoptMessage = {
      moveId,
      from,
      panes: panes.map((pane) => ({ ...pane, commandFinished: undefined })),
      // One pane has no layout to bring.
      layout: sessionId ? undefined : tab.layout,
      focusedPaneId: sessionId ?? tab.focusedPaneId,
    };
    // From here the window may take sessions, until it says which.
    const opened = empty.window;
    empty.window = null;
    await emitTo(to, EVENTS.adopt, message).catch((err: unknown) => {
      // Not sent, so nothing was taken.
      empty.window = opened;
      throw err;
    });
    sessionIds = await within(adopted, ANSWER_MS, "The window did not take the tab");
    if (sessionIds.length === 0) empty.window = opened;
  } finally {
    offAdopted();
  }
  if (sessionIds.length === 0) throw new Error("The window took none of the tab's panes");

  for (const sessionId of sessionIds) {
    let data = "";
    try {
      await within(outputMoved(sessionId), SCROLLBACK_MS, "The output did not move");
      const term = registeredTerminal(sessionId);
      if (term) data = await serializeTerminal(term);
    } catch (err) {
      appLog.warn("terminal", `Scrollback not moved: ${errorMessage(err)}`);
    }
    await emitTo(to, EVENTS.scrollback, { sessionId, data });
    useTerminalsStore.getState().releasePane(sessionId);
  }
  void refreshOpenElsewhere();
}

/**
 * Take tabs that other windows move here. Every window runs this once; a
 * detached window says it is ready afterwards (`announceReady`).
 */
export async function receiveMovedTabs(): Promise<() => void> {
  const { emitTo } = await import("@tauri-apps/api/event");
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const here = getCurrentWebviewWindow();
  const encoder = new TextEncoder();
  // One per session waiting for its scrollback: an earlier move's must not end a later wait.
  const waits = new Map<string, ReturnType<typeof setTimeout>>();
  const stopWaiting = (id: string) => {
    clearTimeout(waits.get(id));
    waits.delete(id);
  };
  const offAdopt = await here.listen<AdoptMessage>(EVENTS.adopt, async ({ payload }) => {
    const sessionIds = await useTerminalsStore.getState().adoptTab(payload);
    // A scrollback that never comes must not keep its terminal waiting.
    for (const id of sessionIds) {
      stopWaiting(id);
      waits.set(
        id,
        setTimeout(() => {
          waits.delete(id);
          releaseOutput(id);
        }, SCROLLBACK_MS),
      );
    }
    await emitTo(payload.from, EVENTS.adopted, { moveId: payload.moveId, sessionIds });
    if (sessionIds.length > 0) void here.setFocus().catch(() => {});
  });
  const offScrollback = await here.listen<{ sessionId: string; data: string }>(
    EVENTS.scrollback,
    ({ payload }) => {
      stopWaiting(payload.sessionId);
      releaseOutput(payload.sessionId, encoder.encode(payload.data));
    },
  );
  return () => {
    offAdopt();
    offScrollback();
    for (const id of [...waits.keys()]) stopWaiting(id);
  };
}

/** A detached window's page can take its tab now. */
export async function announceReady(): Promise<void> {
  const { emit } = await import("@tauri-apps/api/event");
  await emit(EVENTS.ready, { label: windowLabel() });
}

/** How long a new tab may take to become a live shell before it is left where it is. */
const OPEN_IN_WINDOW_MS = 5 * 60_000;
/** How often the new tab is looked at: a login question and held output live outside its store. */
const OPEN_IN_WINDOW_POLL_MS = 250;

/**
 * Open `conn` in a window of its own: a new tab here, moved to a new window once
 * its shell is live (a login question is answered here first, where it was
 * asked), then the view it was opened from again. A tab that fails, ends,
 * drops or closes first stays here, or is gone.
 */
export async function openInNewWindow(conn: Connection): Promise<void> {
  const store = useTerminalsStore;
  const before = new Set(store.getState().tabs.map((t) => t.id));
  const from = useViewStore.getState().view;
  // The tab is there before the first wait of `connect`: taken now, not after
  // the login, when another tab may have opened meanwhile.
  const connecting = store.getState().connect(conn, { mode: "tab" });
  const tabId = store.getState().tabs.find((t) => !before.has(t.id))?.id;
  await connecting;
  if (!tabId) return;
  const ready = await new Promise<boolean>((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => check(), OPEN_IN_WINDOW_POLL_MS);
    const settle = (value: boolean) => {
      clearInterval(timer);
      resolve(value);
    };
    const check = () => {
      const tab = store.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.panes.some((p) => p.error || p.ended || p.reconnect)) return settle(false);
      if (tabMovable(tab)) return settle(true);
      if (Date.now() - started > OPEN_IN_WINDOW_MS) settle(false);
    };
    check();
  });
  if (!ready) return;
  try {
    await moveTab(tabId, "new");
    if (from !== "terminals") useViewStore.getState().setView(from);
  } catch (err) {
    appLog.warn("window", `Could not open ${conn.name} in a new window: ${errorMessage(err)}`);
  }
}
