import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { TerminalSession } from "@/types/sessions";

/** A pane still connecting, failed, or whose shell ended has no shell; one reconnecting keeps its shell. */
const hasShell = (pane: TerminalSession) =>
  !pane.error && !pane.ended && !(pane.retrying && !pane.reconnect);

/**
 * Closing panes and tabs from a window's tab bar: at once when nothing has a
 * shell, otherwise through the question `<ClosePaneConfirm>` asks.
 */
export function useTerminalCloseRequests() {
  return terminalCloseRequests;
}

/** The same, outside React: for the shortcut table and the command palette. */
export const terminalCloseRequests = (() => {
  /**
   * Show a confirmation before closing a live (non-failed) pane.
   * A failed pane, one still connecting, or one whose shell ended has no
   * shell, so it closes without prompting. One whose worker is reconnecting keeps its shell
   * and asks, as closing its tab does.
   */
  const closePane = (sessionId: string) => {
    for (const tab of useTerminalsStore.getState().tabs) {
      const pane = tab.panes.find((p) => p.sessionId === sessionId);
      if (!pane) continue;
      if (!hasShell(pane)) {
        void useTerminalsStore.getState().closePane(sessionId);
        return;
      }
      useDialogsStore.getState().askClosePane({ kind: "pane", sessionId, name: pane.connectionName });
      return;
    }
  };

  const closeTab = (tabId: string) => {
    const tab = useTerminalsStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (!tab.panes.some(hasShell)) {
      void useTerminalsStore.getState().closeTab(tabId);
      return;
    }
    const ask = useDialogsStore.getState().askClosePane;
    if (tab.panes.length === 1) {
      ask({ kind: "pane", sessionId: tab.panes[0].sessionId, name: tab.panes[0].connectionName });
      return;
    }
    ask({ kind: "tab", tabId, name: tab.panes.map((p) => p.connectionName).join(" + ") });
  };

  /** Several tabs from one menu action: one question for all that have a shell. */
  const closeTabs = (tabIds: string[]) => {
    const asked = useTerminalsStore.getState().tabs.filter((t) => tabIds.includes(t.id));
    const live = asked.filter((t) => t.panes.some(hasShell));
    for (const tab of asked) if (!live.includes(tab)) void useTerminalsStore.getState().closeTab(tab.id);
    if (live.length === 1) closeTab(live[0].id);
    else if (live.length > 1) {
      useDialogsStore.getState().askClosePane({ kind: "tabs", tabIds: live.map((t) => t.id) });
    }
  };

  return { closePane, closeTab, closeTabs };
})();
