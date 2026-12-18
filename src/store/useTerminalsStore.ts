import { expectCommand, expectMoved } from "@/lib/commandWatch";
import { errorMessage, toCommandError } from "@/lib/errors";
import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import { log as appLog } from "@/lib/log";
import { paneUpdateForReconnectEvent } from "@/lib/reconnect";
import { isForwardConnection } from "@/lib/sshTerms";
import {
  adoptOutput,
  createOutputChannel,
  disposeOutput,
  handOverOutput,
  registerOutputSink,
} from "@/lib/terminalOutput";
import {
  broadcastAsks,
  broadcastStart,
  broadcastTarget,
  endLoneGroups,
  gridLayout,
  layoutOf,
  MAX_PANES,
  removePane,
  renamePane,
  splitPane,
  type PaneLayout,
  type SplitDirection,
} from "@/lib/paneLayout";
import { noteRecentConnection } from "@/lib/recentConnections";
import type { Connection, OpenMode } from "@/types";
import type {
  TerminalTab,
  TerminalSession,
  TerminalRun,
} from "@/types/sessions";
import { useAuthPromptStore, type AskedLogin } from "./useAuthPromptStore";

/** The pane's error when its login prompt was left without an answer. */
export const LOGIN_NOT_GIVEN = "No user name and password given: Retry asks again.";

/** A direct connection saved to ask for its login does so in the pane. */
export function asksForLogin(conn: Connection): boolean {
  return conn.type === "direct" && !!conn.ask_login && !conn.credential_id;
}
import { useViewStore } from "./useViewStore";
import { usePortForwardsStore } from "./usePortForwardsStore";
import { useSettingsStore } from "./useSettingsStore";

/**
 * Terminal pane/tab lifecycle extracted from
 * App.tsx. The store owns:
 *
 *  - the list of `tabs` (each with up to `MAX_PANES` panes in a layout tree — the split flow)
 *  - the `activeTabId`
 *  - a non-reactive `cancelled` set used to handle the race where
 *    the user closes a placeholder pane *before* the underlying
 *    `ssh_connect` IPC resolves (so the resulting session id is
 *    disconnected immediately rather than left dangling)
 *
 * `connect()` routes every forward kind to the port forwards store
 * and shell connections into a new tab (or split into the active
 * tab, depending on `mode`). When the last tab closes, view falls
 * back to "connections" via the view store.
 *
 * A live shell whose connection drops stays in its pane: its worker reconnects
 * under the same session id and reports over the output channel, and the pane
 * follows along through `reconnect` (see `src/lib/reconnect.ts`).
 */
const cancelled: Set<string> = new Set();

/** A tab on its way from another window: its live panes, and how they are laid out. */
export interface MovedTabPanes {
  panes: TerminalSession[];
  layout?: PaneLayout;
  focusedPaneId?: string;
}

interface TerminalsState {
  tabs: TerminalTab[];
  activeTabId: string | null;

  setActiveTabId: (id: string | null) => void;

  /**
   * Open a connection. A forward of any kind hands off to the port forwards
   * store. Otherwise opens a shell session in a new tab or split.
   * `replaceSessionId` re-opens an existing failed pane in place,
   * preserving its slot/order; a pane whose shell dropped asks its worker to
   * try again, which keeps the session and its scrollback.
   */
  connect: (
    conn: Connection,
    options?: {
      mode?: OpenMode;
      replaceSessionId?: string;
      remotePath?: string;
      newLogin?: boolean;
      run?: TerminalRun;
      /** The shell was there, but `run` could not be sent to it: the session dropped meanwhile. */
      onRunNotSent?: (reason: string) => void;
    },
  ) => Promise<void>;

  /** A long command ended in a session that was not on screen: its tab says so. */
  noteCommandFinished: (sessionId: string) => void;

  /** The tab is on screen: forget the commands that ended in it. */
  clearCommandFinished: (tabId: string) => void;

  /** Stop a dropped shell's automatic reconnect. Its pane stays, ready to retry. */
  cancelReconnect: (sessionId: string) => Promise<void>;

  /**
   * Take a tab out of its broadcast group, or put it in the one `broadcastTarget`
   * names; when that group is not on, start it where `broadcastStart` says.
   * Nothing where the button asks instead (`broadcastAsks`).
   */
  toggleBroadcast: (tabId: string) => void;
  /**
   * Make a broadcast group exactly these tabs. Without `group` it is the only
   * group: every other tab is out, and an empty list ends broadcast. With it, the
   * other groups stay as they are, less the tabs that moved to this one. A group
   * of one pane is none (`endLoneGroups`): it does not start, and one left so ends.
   */
  setBroadcast: (tabIds: string[], group?: number) => void;

  /** Which panes the last broadcast paste left out. Turning broadcast on or off forgets it. */
  noteBroadcastSkipped: (tabId: string, names: string[]) => void;

  /** The session's shell ended by itself: its pane stays, but nothing can reach it any more. */
  markSessionEnded: (sessionId: string) => void;

  /** The keyboard went into this pane: the next split of its tab splits it. */
  focusPane: (sessionId: string) => void;

  /**
   * Show one pane of a split over the others, which stay connected behind it, or
   * show them all again. A split, or that pane closing, shows them all too.
   */
  toggleMaximized: (sessionId: string) => void;

  /**
   * Open the connections side by side in one new tab, tiled (`gridLayout`), at
   * most `MAX_PANES`. The tab is there at once, each pane connecting as a new
   * tab's does. Returns the tab's id.
   */
  connectSplit: (connections: Connection[]) => string;

  /** Close one pane. If it's the only pane in its tab, the tab closes too. */
  closePane: (sessionId: string) => Promise<void>;

  /** Close every pane in a tab. */
  closeTab: (tabId: string) => Promise<void>;

  /** A pane moved to another window: drop it here, its session still connected. */
  releasePane: (sessionId: string) => void;

  /**
   * Take over a tab another window showed, its sessions still connected. Returns
   * the sessions taken; one whose output could not be attached is left out.
   */
  adoptTab: (moved: MovedTabPanes) => Promise<string[]>;

  /** Switch to terminals view and select the Nth (0-indexed) tab, if it exists. */
  selectTabByIndex: (index: number) => void;
}

export const useTerminalsStore = create<TerminalsState>((set, get) => {
  // Unique per placeholder pane and per tab; a timestamp repeats within one
  // millisecond, and Connect all opens many tabs in one.
  let placeholderSeq = 0;
  let tabSeq = 0;
  const addSessionToNewTab = (session: TerminalSession): string => {
    const tabId = `tab-${++tabSeq}`;
    set((state) => ({
      tabs: [...state.tabs, { id: tabId, panes: [session] }],
      activeTabId: tabId,
    }));
    return tabId;
  };

  /** Split the pane last focused in the active tab; a new tab when there is none, or it is full. */
  const addSessionToActiveTab = (session: TerminalSession, direction: SplitDirection) => {
    const { tabs, activeTabId } = get();
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (!activeTabId || !activeTab || activeTab.panes.length >= MAX_PANES) {
      addSessionToNewTab(session);
      return;
    }
    const focused = activeTab.panes.some((p) => p.sessionId === activeTab.focusedPaneId);
    const target = focused ? activeTab.focusedPaneId! : activeTab.panes[activeTab.panes.length - 1].sessionId;
    set((state) => ({
      tabs: endLoneGroups(
        state.tabs.map((t) =>
          t.id === activeTabId
            ? {
                ...t,
                layout: splitPane(layoutOf(t), target, session.sessionId, direction),
                panes: [...t.panes, session],
                // All of them show again, the new one included.
                maximizedPaneId: undefined,
                // Out of the broadcast group, so the new pane does not join it unseen.
                broadcast: undefined,
                broadcastWas: t.broadcast ?? t.broadcastWas,
                broadcastSkipped: undefined,
              }
            : t,
        ),
      ),
    }));
  };

  /** The tabs with the pane of session `from` made `update(pane)`, its layout following a new id. */
  const updatePane = (
    tabs: TerminalTab[],
    from: string,
    update: (pane: TerminalSession) => TerminalSession,
  ) =>
    tabs.map((t) => {
      const pane = t.panes.find((p) => p.sessionId === from);
      if (!pane) return t;
      const next = update(pane);
      const to = next.sessionId;
      return {
        ...t,
        panes: t.panes.map((p) => (p === pane ? next : p)),
        layout: t.layout && from !== to ? renamePane(t.layout, from, to) : t.layout,
        focusedPaneId: t.focusedPaneId === from ? to : t.focusedPaneId,
        maximizedPaneId: t.maximizedPaneId === from ? to : t.maximizedPaneId,
      };
    });

  const findPane = (sessionId: string): TerminalSession | undefined =>
    get()
      .tabs.flatMap((t) => t.panes)
      .find((p) => p.sessionId === sessionId);

  /**
   * A pane still waiting for `ssh_connect` has no session to disconnect yet:
   * remember to drop it when it arrives. A shell that is reconnecting has its
   * session already, and `ssh_disconnect` reaches it.
   */
  const markIfStillConnecting = (pane: TerminalSession) => {
    if (pane.retrying && !pane.error && !pane.reconnect) {
      cancelled.add(pane.sessionId);
    }
  };

  /** Take a pane out of its tab, and the tab out when it was its last pane. */
  const dropPane = (sessionId: string, tabClosed: string | null, activeTabId: string | null) => {
    set((state) => {
      const left = state.tabs
        .map((t) => {
          const remainingPanes = t.panes.filter((p) => p.sessionId !== sessionId);
          if (remainingPanes.length === 0) return null;
          // Only the tab that held the pane changes; the others keep their broadcast.
          if (remainingPanes.length === t.panes.length) return t;
          const single = remainingPanes.length === 1;
          const layout = removePane(layoutOf(t), sessionId);
          // Out of the group with one pane left, so what it reaches is chosen again.
          return {
            ...t,
            layout: single || !layout ? undefined : layout,
            focusedPaneId: t.focusedPaneId === sessionId ? undefined : t.focusedPaneId,
            panes: remainingPanes,
            // A shell that ends behind the maximized pane leaves it so.
            maximizedPaneId: single || t.maximizedPaneId === sessionId ? undefined : t.maximizedPaneId,
            broadcast: single ? undefined : t.broadcast,
            broadcastWas: single ? (t.broadcast ?? t.broadcastWas) : t.broadcastWas,
          } as TerminalTab;
        })
        .filter((t): t is TerminalTab => t !== null);
      const next = endLoneGroups(left);

      let nextActive = state.activeTabId;
      if (tabClosed && activeTabId === tabClosed) {
        if (next.length > 0) {
          nextActive = next[next.length - 1].id;
        } else {
          nextActive = null;
          leaveEmptyTerminals();
        }
      }
      return { tabs: next, activeTabId: nextActive };
    });
  };

  /**
   * The last tab is gone: Terminals has nothing to show, so go to Connections. Only from
   * Terminals: a shell that closes its pane by itself must not take the user out of Files
   * or a form they are filling in.
   */
  const leaveEmptyTerminals = () => {
    const view = useViewStore.getState();
    if (view.view === "terminals") view.setView("connections");
  };

  const updateSessionEverywhere = (
    placeholderId: string,
    next: Partial<TerminalSession> & { sessionId?: string },
  ) => {
    set((state) => ({
      tabs: updatePane(state.tabs, placeholderId, (p) => ({ ...p, ...next })),
    }));
  };

  return {
    tabs: [],
    activeTabId: null,

    setActiveTabId: (id) => set({ activeTabId: id }),

    connect: async (conn, options) => {
      if (!options?.replaceSessionId) noteRecentConnection(conn.id);
      if (isForwardConnection(conn)) {
        await usePortForwardsStore.getState().startForward(conn);
        return;
      }

      const settings = useSettingsStore.getState().settings;
      const mode: OpenMode = options?.mode ?? settings.default_open_mode ?? "tab";
      const replaceSessionId = options?.replaceSessionId;
      // A retry from a pane closed since would open a session with no pane.
      if (replaceSessionId && !findPane(replaceSessionId)) return;
      const remotePath =
        options?.remotePath ?? (replaceSessionId ? findPane(replaceSessionId)?.remotePath : undefined);
      const newLogin =
        options?.newLogin ?? (replaceSessionId ? findPane(replaceSessionId)?.newLogin : undefined);
      const run = options?.run ?? (replaceSessionId ? findPane(replaceSessionId)?.run : undefined);
      const placeholderId =
        replaceSessionId ?? `failed-${conn.id}-${++placeholderSeq}`;
      const placeholder: TerminalSession = {
        sessionId: placeholderId,
        connectionName: conn.name,
        connection: conn,
        remotePath,
        newLogin,
        run,
        retrying: true,
      };

      // A login typed in the pane may be what the server now refuses: Retry
      // ends that session and starts over, asking again, instead of sending it
      // once more. The pane takes a new id first, so whatever the old session
      // still reports finds no pane.
      if (replaceSessionId && findPane(replaceSessionId)?.reconnect && asksForLogin(conn)) {
        const fresh = `failed-${conn.id}-${++placeholderSeq}`;
        set((state) => ({
          tabs: updatePane(state.tabs, replaceSessionId, (pane) => ({
            ...pane,
            sessionId: fresh,
            reconnect: undefined,
          })),
        }));
        disposeOutput(replaceSessionId);
        invoke("ssh_disconnect", { sessionId: replaceSessionId }).catch(() => {});
        return get().connect(conn, { ...options, replaceSessionId: fresh });
      }
      if (replaceSessionId && findPane(replaceSessionId)?.reconnect) {
        updateSessionEverywhere(replaceSessionId, { retrying: true });
        try {
          await invoke("ssh_reconnect", { sessionId: replaceSessionId });
        } catch (err) {
          // Its worker is gone, so the next retry has to start from scratch.
          updateSessionEverywhere(replaceSessionId, {
            reconnect: undefined,
            retrying: false,
            error: toCommandError(err),
          });
          appLog.error("ssh", `Reconnect failed for ${conn.name}: ${errorMessage(err)}`);
        }
        return;
      }

      const setView = useViewStore.getState().setView;
      if (replaceSessionId) {
        // `ended`: a shell that ended is opened again in its pane.
        updateSessionEverywhere(placeholderId, {
          retrying: true,
          error: undefined,
          ended: undefined,
        });
      } else if (mode === "split_right") {
        addSessionToActiveTab(placeholder, "horizontal");
        setView("terminals");
      } else if (mode === "split_down") {
        addSessionToActiveTab(placeholder, "vertical");
        setView("terminals");
      } else {
        addSessionToNewTab(placeholder);
        setView("terminals");
      }

      try {
        // Saved without a credential: the user name and password are asked in
        // the pane first, and go with this one connect only.
        let login: AskedLogin | null = null;
        if (asksForLogin(conn)) {
          login = await useAuthPromptStore
            .getState()
            .askLogin(placeholderId, `${conn.host}:${conn.port}`);
          if (!login) throw new Error(LOGIN_NOT_GIVEN);
        }
        // The output channel must exist before the backend starts the
        // session; its sink buffers bytes until the <Terminal> mounts.
        // A login asks under the placeholder; a reconnect, later, under the session.
        let paneId = placeholderId;
        const { channel, sink } = await createOutputChannel((event) => {
          const prompts = useAuthPromptStore.getState();
          if (findPane(paneId)) prompts.receive(paneId, event);
          else prompts.refuse(event);
        });
        const sessionId = await invoke<string>("ssh_connect", {
          connectionId: conn.id,
          remotePath: remotePath ?? null,
          newLogin: newLogin ?? false,
          onOutput: channel,
          login,
        });
        if (cancelled.has(placeholderId)) {
          cancelled.delete(placeholderId);
          invoke("ssh_disconnect", { sessionId }).catch(() => {});
          return;
        }
        registerOutputSink(sessionId, sink);
        // A retry after a lost worker gets a new id; the old one's sink is dead.
        if (replaceSessionId && replaceSessionId !== sessionId) disposeOutput(replaceSessionId);
        paneId = sessionId;
        // Replace placeholder identity in-place so the pane keeps its slot.
        set((state) => ({
          tabs: updatePane(state.tabs, placeholderId, () => ({
            sessionId,
            connectionName: conn.name,
            connection: conn,
            remotePath,
            newLogin,
            closeOnSuccess: run?.closeOnSuccess,
          })),
        }));
        sink.onReconnectEvent((event) =>
          updateSessionEverywhere(sessionId, paneUpdateForReconnectEvent(event, Date.now())),
        );
        appLog.info("ssh", `Connected to ${conn.name}`);
        if (run) {
          expectCommand(sessionId, run.text);
          invoke("ssh_write", { sessionId, data: run.text }).catch((err) => {
            appLog.error("ssh", `Could not run the command on ${conn.name}: ${errorMessage(err)}`);
            options?.onRunNotSent?.(errorMessage(err));
          });
        }
      } catch (err) {
        if (cancelled.has(placeholderId)) {
          cancelled.delete(placeholderId);
          return;
        }
        updateSessionEverywhere(placeholderId, {
          error: toCommandError(err),
          retrying: false,
        });
        appLog.error("ssh", `Connect failed for ${conn.name}: ${errorMessage(err)}`);
      }
    },

    noteCommandFinished: (sessionId) => {
      if (!findPane(sessionId)) return;
      updateSessionEverywhere(sessionId, { commandFinished: true });
    },

    clearCommandFinished: (tabId) => {
      set((state) => ({
        tabs: state.tabs.map((t) =>
          t.id === tabId && t.panes.some((p) => p.commandFinished)
            ? { ...t, panes: t.panes.map((p) => ({ ...p, commandFinished: undefined })) }
            : t,
        ),
      }));
    },

    cancelReconnect: async (sessionId) => {
      try {
        // The worker answers with `reconnect_stopped`, which updates the pane.
        await invoke("ssh_cancel_reconnect", { sessionId });
      } catch (err) {
        appLog.error("ssh", `Could not cancel the reconnect: ${errorMessage(err)}`);
      }
    },

    toggleBroadcast: (tabId) => {
      const { tabs, setBroadcast } = get();
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab || broadcastAsks(tabs, tab)) return;
      const target = broadcastTarget(tabs, tab);
      const others = tabs.filter((t) => t.id !== tabId && t.broadcast === target).map((t) => t.id);
      if (tab.broadcast) setBroadcast(others, target);
      // Its group is not on: it starts where two panes are, never in one alone.
      else setBroadcast(others.length > 0 ? [...others, tabId] : broadcastStart(tabs, tab), target);
    },

    // A change of the groups forgets every note of a skipped paste: it was about the old ones.
    setBroadcast: (tabIds, group) => {
      set((state) => ({
        tabs: endLoneGroups(
          state.tabs.map((t) => {
            const kept = group === undefined || t.broadcast === group ? undefined : t.broadcast;
            const broadcast = tabIds.includes(t.id) ? (group ?? 1) : kept;
            return broadcast === t.broadcast && !t.broadcastSkipped
              ? t
              : {
                  ...t,
                  broadcast,
                  // Where its button puts it back.
                  broadcastWas: broadcast ? undefined : (t.broadcast ?? t.broadcastWas),
                  broadcastSkipped: undefined,
                };
          }),
        ),
      }));
    },

    // One note for a group, on the tab the paste came from: the last paste's.
    noteBroadcastSkipped: (tabId, names) => {
      set((state) => {
        const group = state.tabs.find((t) => t.id === tabId)?.broadcast;
        return {
          tabs: state.tabs.map((t) =>
            t.id === tabId
              ? { ...t, broadcastSkipped: names }
              : t.broadcastSkipped && t.broadcast === group
                ? { ...t, broadcastSkipped: undefined }
                : t,
          ),
        };
      });
    },

    markSessionEnded: (sessionId) => updateSessionEverywhere(sessionId, { ended: true }),

    focusPane: (sessionId) => {
      const tab = get().tabs.find((t) => t.panes.some((p) => p.sessionId === sessionId));
      // Every keystroke's focus would otherwise redraw the tab bar.
      if (!tab || tab.focusedPaneId === sessionId) return;
      set((state) => ({
        tabs: state.tabs.map((t) => (t.id === tab.id ? { ...t, focusedPaneId: sessionId } : t)),
      }));
    },

    toggleMaximized: (sessionId) => {
      set((state) => ({
        tabs: state.tabs.map((t) =>
          t.panes.length > 1 && t.panes.some((p) => p.sessionId === sessionId)
            ? {
                ...t,
                maximizedPaneId: t.maximizedPaneId === sessionId ? undefined : sessionId,
                focusedPaneId: sessionId,
              }
            : t,
        ),
      }));
    },

    connectSplit: (connections) => {
      for (const conn of connections.slice(0, MAX_PANES).reverse()) noteRecentConnection(conn.id);
      const panes: TerminalSession[] = connections.slice(0, MAX_PANES).map((conn) => ({
        sessionId: `failed-${conn.id}-${++placeholderSeq}`,
        connectionName: conn.name,
        connection: conn,
        retrying: true,
      }));
      const tabId = `tab-${++tabSeq}`;
      set((state) => ({
        tabs: [
          ...state.tabs,
          {
            id: tabId,
            panes,
            layout: panes.length > 1 ? gridLayout(panes.map((p) => p.sessionId)) : undefined,
          },
        ],
        activeTabId: tabId,
      }));
      useViewStore.getState().setView("terminals");
      // Each pane connects as a retry of its placeholder does: same flow, same pane.
      panes.forEach((pane) => {
        void get()
          .connect(pane.connection!, { replaceSessionId: pane.sessionId })
          .catch(() => {});
      });
      return tabId;
    },

    closePane: async (sessionId) => {
      const { tabs, activeTabId } = get();
      useAuthPromptStore.getState().cancel(sessionId);
      let tabClosed: string | null = null;
      let found = false;
      for (const tab of tabs) {
        const pane = tab.panes.find((p) => p.sessionId === sessionId);
        if (pane) {
          found = true;
          markIfStillConnecting(pane);
          if (tab.panes.length === 1) {
            tabClosed = tab.id;
          }
          break;
        }
      }
      // Gone from this window already (moved to another one, as closeTab knows): not ours to end.
      if (!found) return;
      // Remove the pane immediately; the backend teardown runs after.
      dropPane(sessionId, tabClosed, activeTabId);
      try {
        await invoke("ssh_disconnect", { sessionId });
      } catch {
        // ignore
      } finally {
        disposeOutput(sessionId);
      }
    },

    releasePane: (sessionId) => {
      const { tabs, activeTabId } = get();
      const tab = tabs.find((t) => t.panes.some((p) => p.sessionId === sessionId));
      if (!tab) return;
      dropPane(sessionId, tab.panes.length === 1 ? tab.id : null, activeTabId);
      handOverOutput(sessionId);
    },

    adoptTab: async (moved) => {
      const taken: TerminalSession[] = [];
      for (const pane of moved.panes) {
        try {
          expectMoved(pane.sessionId);
          const sink = await adoptOutput(pane.sessionId, (event) => {
            const prompts = useAuthPromptStore.getState();
            if (findPane(pane.sessionId)) prompts.receive(pane.sessionId, event);
            else prompts.refuse(event);
          });
          sink.onReconnectEvent((event) =>
            updateSessionEverywhere(pane.sessionId, paneUpdateForReconnectEvent(event, Date.now())),
          );
          taken.push(pane);
        } catch (err) {
          appLog.error("ssh", `Could not move ${pane.connectionName}: ${errorMessage(err)}`);
        }
      }
      if (taken.length === 0) return [];
      // A pane left behind leaves the layout too.
      let layout = moved.layout;
      for (const pane of moved.panes) {
        if (layout && !taken.includes(pane)) layout = removePane(layout, pane.sessionId) ?? undefined;
      }
      const tabId = `tab-${++tabSeq}`;
      set((state) => ({
        tabs: [
          ...state.tabs,
          {
            id: tabId,
            panes: taken,
            layout: taken.length > 1 ? layout : undefined,
            focusedPaneId: taken.some((p) => p.sessionId === moved.focusedPaneId)
              ? moved.focusedPaneId
              : undefined,
          },
        ],
        activeTabId: tabId,
      }));
      useViewStore.getState().setView("terminals");
      return taken.map((p) => p.sessionId);
    },

    closeTab: async (tabId) => {
      const { tabs, activeTabId } = get();
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      tab.panes.forEach(markIfStillConnecting);
      for (const pane of tab.panes) useAuthPromptStore.getState().cancel(pane.sessionId);
      set((state) => {
        const remaining = endLoneGroups(state.tabs.filter((t) => t.id !== tabId));
        let nextActive = state.activeTabId;
        if (activeTabId === tabId) {
          if (remaining.length > 0) {
            nextActive = remaining[remaining.length - 1].id;
          } else {
            nextActive = null;
            leaveEmptyTerminals();
          }
        }
        return { tabs: remaining, activeTabId: nextActive };
      });
      for (const pane of tab.panes) {
        try {
          await invoke("ssh_disconnect", { sessionId: pane.sessionId });
        } catch {
          // ignore
        } finally {
          disposeOutput(pane.sessionId);
        }
      }
    },

    selectTabByIndex: (index) => {
      const tab = get().tabs[index];
      if (!tab) return;
      // Only once the view changed: "Keep editing" leaves the tab as it was.
      // A tab closed while "Discard changes?" was open is not selected.
      useViewStore.getState().setView("terminals", () => {
        if (get().tabs.some((t) => t.id === tab.id)) set({ activeTabId: tab.id });
      });
    },
  };
});
