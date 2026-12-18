import { useEffect, useRef } from "react";
import { TitleBar } from "./components/app/TitleBar";
import { TerminalTabs } from "./components/terminal/TerminalTabs";
import { CloseWindowGuard } from "./components/app/CloseWindowGuard";
import { AppToast } from "./components/app/AppToast";
import { ClosePaneConfirm } from "./components/terminal/ClosePaneConfirm";
import { useApplySettings } from "./hooks/useApplySettings";
import { useCopyOnSelect } from "./hooks/useCopyOnSelect";
import { useNoBrowserMenu } from "./hooks/useNoBrowserMenu";
import {
  FIND_COMBO,
  MAXIMIZE_PANE_COMBO,
  NEXT_TAB_COMBO,
  PREVIOUS_TAB_COMBO,
  TABLE_SHORTCUTS,
  useGlobalShortcuts,
} from "./hooks/useGlobalShortcuts";
import { useTerminalCloseRequests } from "./hooks/useTerminalCloseRequests";
import { useSettingsStore } from "./store/useSettingsStore";
import { useTerminalsStore } from "./store/useTerminalsStore";
import { MAIN_WINDOW } from "./lib/windowLabel";
import { announceReady, EDIT_CONNECTION_EVENT, moveTab, receiveMovedTabs } from "./services/windowMove";
import { listenForDisconnects } from "./services/disconnect";
import { errorMessage } from "./lib/errors";
import { log as appLog } from "./lib/log";
import type { AppSettings, Connection } from "./types";

/** What a detached window can do from the keyboard: its tabs, and find. */
const DETACHED_SHORTCUTS = Object.fromEntries(
  Object.entries(TABLE_SHORTCUTS).filter(
    ([combo]) =>
      /^mod\+\d$/.test(combo) || [FIND_COMBO, MAXIMIZE_PANE_COMBO, NEXT_TAB_COMBO, PREVIOUS_TAB_COMBO].includes(combo),
  ),
);

/**
 * A detached window (`docs/windows.md`): terminal tabs moved out of the main
 * window, with no sidebar and no views. It has no tab until one is moved in,
 * and closes once its last one is closed or moved back.
 */
export function DetachedApp() {
  const settings = useSettingsStore((s) => s.settings);
  const tabs = useTerminalsStore((s) => s.tabs);
  const activeTabId = useTerminalsStore((s) => s.activeTabId);
  const setActiveTabId = useTerminalsStore((s) => s.setActiveTabId);
  const connect = useTerminalsStore((s) => s.connect);
  const closeRequests = useTerminalCloseRequests();

  useApplySettings(settings);
  useCopyOnSelect();
  const selectionMenu = useNoBrowserMenu();

  useEffect(() => {
    void useSettingsStore.getState().fetchSettings();
    let stop: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      // The main window's Settings changed the look: follow it.
      const offSettings = await listen<AppSettings>("ssix:settings:changed", ({ payload }) =>
        useSettingsStore.setState({ settings: payload }),
      );
      const offMoves = await receiveMovedTabs();
      // "Disconnect…" in the main window closes this window's terminals of those hosts too.
      const offDisconnects = await listenForDisconnects();
      stop = () => {
        offSettings();
        offMoves();
        offDisconnects();
      };
      if (cancelled) stop();
      else await announceReady();
    })().catch((err) => appLog.error("window", `Could not set up the window: ${errorMessage(err)}`));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  // The last tab gone, closed or moved back, the window goes too.
  const hadTabs = useRef(false);
  useEffect(() => {
    if (tabs.length > 0) hadTabs.current = true;
    else if (hadTabs.current) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().destroy());
    }
  }, [tabs.length]);

  useGlobalShortcuts({
    ...DETACHED_SHORTCUTS,
    "mod+w": () => activeTabId && closeRequests.closeTab(activeTabId),
  });

  /** A connection's form is in the main window: a failed pane's Edit opens it there. */
  const editInMain = (conn: Connection, sessionId: string) => {
    const pane = tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
    if (!pane?.reconnect) void useTerminalsStore.getState().closePane(sessionId);
    void import("@tauri-apps/api/event").then(({ emitTo }) =>
      emitTo(MAIN_WINDOW, EDIT_CONNECTION_EVENT, { connection: conn }),
    );
  };

  return (
    <div className="flex flex-col h-screen bg-background text-foreground overflow-hidden">
      <TitleBar />
      <main className="flex-1 flex flex-col overflow-hidden min-w-0 min-h-0">
        {tabs.length > 0 && (
          <TerminalTabs
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={setActiveTabId}
            onCloseTab={closeRequests.closeTab}
            onCloseTabs={closeRequests.closeTabs}
            onClosePane={(_tabId, sessionId) => closeRequests.closePane(sessionId)}
            onRetry={(conn, replaceSessionId) => void connect(conn, { replaceSessionId })}
            onEdit={editInMain}
            moveTab={{
              label: "Move back to the main window",
              onMove: (tabId, sessionId) =>
                void moveTab(tabId, MAIN_WINDOW, sessionId).catch((err) =>
                  appLog.error("window", `Could not move the ${sessionId ? "pane" : "tab"}: ${errorMessage(err)}`),
                ),
            }}
            browse={false}
            settings={settings}
          />
        )}
      </main>
      <ClosePaneConfirm />
      <CloseWindowGuard />
      {/* Where a saved output says where it went, or why it could not be saved. */}
      <AppToast />
      {selectionMenu}
    </div>
  );
}
