import { ErrorBanner } from "./components/ui/error-banner";
import { errorMessage } from "@/lib/errors";
import React, { Suspense, useEffect, lazy } from "react";
import { Sidebar, type SettingsSaveFailure } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TerminalTabs } from "./components/TerminalTabs";
import { PortForwardsView } from "./components/PortForwardsView";
import { ConnectionsView } from "./components/views/ConnectionsView";
import { CredentialsView } from "./components/views/CredentialsView";
import { PanelSlot, PanelSlotProvider } from "./components/ui/panel-slot";
import { ConnectPicker } from "./components/ConnectPicker";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ScreenshotToast } from "./components/ScreenshotToast";
import { CloseWindowGuard } from "./components/CloseWindowGuard";
import { ViewFallback } from "./components/ViewFallback";
import { useConnectionsStore } from "./store/useConnectionsStore";
import { useCredentialsStore } from "./store/useCredentialsStore";
import { useSettingsStore } from "./store/useSettingsStore";
import { useUpdateStore } from "./store/useUpdateStore";
import { useSecretsStore } from "./store/useSecretsStore";
import { SecretsDialogs } from "./components/secrets/SecretsDialogs";
import { useGitSyncStore } from "./store/useGitSyncStore";
import { useViewStore } from "./store/useViewStore";
import { useDialogsStore } from "./store/useDialogsStore";
import { useSnippetsStore } from "./store/useSnippetsStore";
import { useTerminalsStore } from "./store/useTerminalsStore";
import { runningForwardCount, usePortForwardsStore } from "./store/usePortForwardsStore";
import { useApplySettings } from "./hooks/useApplySettings";
import { useCopyOnSelect } from "./hooks/useCopyOnSelect";
import { useGitSyncStatusRefresh } from "./hooks/useGitSyncStatusRefresh";
import { TABLE_SHORTCUTS, useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useScreenshotToast } from "./hooks/useScreenshotToast";
import { useShallow } from "zustand/react/shallow";
import { log as appLog } from "./lib/log";
import { AppSettings, Connection, ConnectionInput, Credential } from "./types";
import { connectMany, isBulkActionable } from "./lib/bulk-actions";
import type { TagGroup } from "./lib/tags";
import { VIEWS } from "./lib/views";

/**
 * Settings and the SCP dialogs are opened infrequently and pull in sizeable
 * component trees. Lazy-loading them keeps the initial bundle small and
 * shifts their cost to first use, like the views in `lib/views.ts`.
 */
const SettingsPanel = lazy(() =>
  import("./components/SettingsPanel").then((m) => ({ default: m.SettingsPanel })),
);
const ScpDialog = lazy(() =>
  import("./components/ScpDialog").then((m) => ({ default: m.ScpDialog })),
);
const BulkScpDialog = lazy(() =>
  import("./components/BulkScpDialog").then((m) => ({ default: m.BulkScpDialog })),
);
const SnippetPalette = lazy(() =>
  import("./components/SnippetPalette").then((m) => ({ default: m.SnippetPalette })),
);

/**
 * App is the composition layer. Terminal pane lifecycle, port forward session
 * lifecycle, dialog UI state and the current view live in dedicated
 * Zustand stores; the Connections and Credentials tabs are their own
 * components under `components/views/`. App owns only:
 *
 *  - cross-store submit handlers (e.g. clone uses connections + dialogs)
 *  - terminal-driven side effects (close/edit from a pane)
 *  - the top-level layout and the app-wide dialogs
 */
function App() {
  const view = useViewStore((s) => s.view);
  const setView = useViewStore((s) => s.setView);
  const currentView = VIEWS.find((v) => v.id === view);

  // Select only what App renders. Store actions are stable, so these
  // shallow selectors keep `isLoading`/`error` flips in the stores from
  // re-rendering the whole shell.
  const {
    connections,
    fetchConnections,
    addConnection,
    updateConnection,
    deleteConnection,
    cloneConnection,
  } = useConnectionsStore(
    useShallow((s) => ({
      connections: s.connections,
      fetchConnections: s.fetchConnections,
      addConnection: s.addConnection,
      updateConnection: s.updateConnection,
      deleteConnection: s.deleteConnection,
      cloneConnection: s.cloneConnection,
    })),
  );

  const {
    credentials,
    fetchCredentials,
    addCredential,
    addInlineCredential,
    updateCredential,
    deleteCredential,
  } = useCredentialsStore(
    useShallow((s) => ({
      credentials: s.credentials,
      fetchCredentials: s.fetchCredentials,
      addCredential: s.addCredential,
      addInlineCredential: s.addInlineCredential,
      updateCredential: s.updateCredential,
      deleteCredential: s.deleteCredential,
    })),
  );

  const { settings, settingsLoadError, fetchSettings, saveSettings } = useSettingsStore(
    useShallow((s) => ({
      settings: s.settings,
      settingsLoadError: s.error,
      fetchSettings: s.fetchSettings,
      saveSettings: s.saveSettings,
    })),
  );
  // Once per start, after settings say whether to: a failure is only logged.
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const checkedForUpdate = React.useRef(false);
  React.useEffect(() => {
    if (!settingsLoaded || !settings.update_check || checkedForUpdate.current) return;
    checkedForUpdate.current = true;
    void useUpdateStore.getState().check();
  }, [settingsLoaded, settings.update_check]);
  // Ask for the master password at start, and offer one for secrets in an
  // unencrypted file: at start, or when the first one is saved. Once per run.
  React.useEffect(() => {
    void useSecretsStore.getState().checkProtection();
  }, [credentials]);
  // The flag only: each fetch stores a new status object, and the startup
  // sequence fetches several times.
  const gitPending = useGitSyncStore(
    (s) => s.status.has_local_changes || s.status.has_remote_changes,
  );
  const [previewSettings, setPreviewSettings] = React.useState<typeof settings | null>(null);

  // Dialog/UI state
  // The connection / credential form fields are read by their views only;
  // leaving them out keeps the shell from re-rendering while a form opens.
  const dialogs = useDialogsStore(
    useShallow(({ connFormOpen, editingConn, credFormOpen, editingCred, ...shell }) => shell),
  );
  const captureScreenshot = useScreenshotToast();

  // Terminal & port forward session state
  const snippetPaletteOpen = useSnippetsStore((s) => s.paletteOpen);
  const tabs = useTerminalsStore((s) => s.tabs);
  const activeTabId = useTerminalsStore((s) => s.activeTabId);
  const setActiveTabId = useTerminalsStore((s) => s.setActiveTabId);
  const connect = useTerminalsStore((s) => s.connect);
  const closePane = useTerminalsStore((s) => s.closePane);
  const closeTab = useTerminalsStore((s) => s.closeTab);
  const forwardCount = usePortForwardsStore((s) => runningForwardCount(s.sessions));
  const stopForward = usePortForwardsStore((s) => s.stopForward);

  useApplySettings(previewSettings ?? settings);
  useCopyOnSelect();

  useEffect(() => {
    if (view !== "settings" && previewSettings) {
      setPreviewSettings(null);
    }
  }, [previewSettings, view]);

  useEffect(() => {
    fetchConnections();
    fetchCredentials();
    fetchSettings();
  }, []);

  useGitSyncStatusRefresh();

  // Right click pastes in a terminal, and everywhere else that has no menu of
  // its own does nothing rather than show the browser's.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Element;
      if (target.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      if (target.closest(".xterm-screen, .xterm-rows")) {
        const sessionId = target.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId;
        navigator.clipboard
          .readText()
          .then((text) => {
            if (text) {
              window.dispatchEvent(
                new CustomEvent("ssix:terminal-paste", { detail: { text, sessionId } }),
              );
            }
          })
          .catch(() => {});
      }
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);

  /* ---------------------------- Submit handlers ---------------------------- */

  const handleConnSubmit = async (data: ConnectionInput | Connection) => {
    if ("id" in data) {
      await updateConnection(data);
    } else {
      await addConnection(data);
    }
  };

  const handleDeleteConnection = (id: string) => {
    const conn = connections.find((c) => c.id === id);
    if (!conn) return;
    dialogs.setConfirmDeleteConn(conn);
  };

  const handleCredSubmit = async (data: Omit<Credential, "id"> | Credential) => {
    if ("id" in data) {
      await updateCredential(data as Credential);
    } else {
      await addCredential(data);
    }
  };

  // The clone form submits a whole new connection; every field it shows
  // (kind, jump host, tags, …) is saved, not only name, host and port.
  const handleCloneSubmit = async (data: ConnectionInput | Connection) => {
    if (dialogs.cloningConn) {
      await cloneConnection(dialogs.cloningConn.id, data);
    }
  };

  const handleCreateCredential = async (
    data: Omit<Credential, "id">,
  ): Promise<Credential> => {
    if (data.is_private) {
      return await addInlineCredential(data);
    }
    return await addCredential(data);
  };

  /**
   * Bulk actions on a tag group always go through a confirmation,
   * regardless of host count: "Connect all" can spawn dozens of SSH
   * sessions and bulk SCP is hard to interrupt cleanly. The confirm
   * handler runs `connectMany` (every tab opens at once, in order) or
   * opens the bulk SCP dialog with the membership frozen at click time.
   */
  const handleConnectAllInTag = (group: TagGroup) => {
    dialogs.setConfirmTagAction({
      kind: "connect",
      label: group.label,
      connections: group.connections,
    });
  };
  const handleScpAllInTag = (group: TagGroup) => {
    dialogs.setConfirmTagAction({
      kind: "scp",
      label: group.label,
      connections: group.connections,
    });
  };

  // Port forwards ride along in the payload (the bulk dialog lists them as skipped) but are not counted.
  const tagActionCount =
    dialogs.confirmTagAction?.connections.filter(isBulkActionable).length ?? 0;

  /* ---------------------- Terminal-driven side effects ---------------------- */

  /**
   * A pane that never connected goes away. A dropped session stays, waiting
   * for Retry, which reads the connection as it is by then. Its pane may hold
   * an older copy of the connection than the one saved since it opened.
   */
  const handleEditFromTerminal = (conn: Connection, failedSessionId: string) => {
    const pane = tabs.flatMap((t) => t.panes).find((p) => p.sessionId === failedSessionId);
    if (!pane?.reconnect) void closePane(failedSessionId);
    // Cancel goes back to the terminals, unless closing this pane left none.
    const terminalsLeft = !!pane?.reconnect || tabs.some((t) => t.panes.some((p) => p.sessionId !== failedSessionId));
    dialogs.openEditConnection(
      connections.find((c) => c.id === conn.id) ?? conn,
      terminalsLeft ? "terminals" : undefined,
    );
    setView("connections");
  };

  /**
   * Show a confirmation before closing a live (non-failed) pane.
   * A failed pane, or one still connecting, has no shell, so it closes
   * without prompting. One whose worker is reconnecting keeps its shell
   * and asks, as closing its tab does.
   */
  const handleClosePaneRequest = (sessionId: string) => {
    for (const tab of tabs) {
      const pane = tab.panes.find((p) => p.sessionId === sessionId);
      if (!pane) continue;
      if (pane.error || (pane.retrying && !pane.reconnect)) {
        void closePane(sessionId);
        return;
      }
      dialogs.askClosePane({ kind: "pane", sessionId, name: pane.connectionName });
      return;
    }
  };

  const handleCloseTabRequest = (tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;
    // As for one pane: a pane still connecting has no shell yet. One whose
    // worker is reconnecting keeps its shell, so it still counts.
    const liveCount = tab.panes.filter((p) => !p.error && !(p.retrying && !p.reconnect)).length;
    if (liveCount === 0) {
      void closeTab(tabId);
      return;
    }
    if (tab.panes.length === 1) {
      dialogs.askClosePane({
        kind: "pane",
        sessionId: tab.panes[0].sessionId,
        name: tab.panes[0].connectionName,
      });
      return;
    }
    dialogs.askClosePane({
      kind: "tab",
      tabId,
      name: tab.panes.map((p) => p.connectionName).join(" + "),
    });
  };

  /** Several tabs from one menu action: one question for all that have a shell. */
  const handleCloseTabsRequest = (tabIds: string[]) => {
    const asked = tabs.filter((t) => tabIds.includes(t.id));
    const live = asked.filter((t) => t.panes.some((p) => !p.error && !(p.retrying && !p.reconnect)));
    for (const tab of asked) if (!live.includes(tab)) void closeTab(tab.id);
    if (live.length === 1) handleCloseTabRequest(live[0].id);
    else if (live.length > 1) dialogs.askClosePane({ kind: "tabs", tabIds: live.map((t) => t.id) });
  };

  /* ----------------------------- Layout helpers ----------------------------- */

  // A refused save of one list's layout or of the sidebar order: the view stays as it was.
  type LayoutKey = "connection_layout" | "credential_layout" | "tunnel_layout";
  type SaveKind = LayoutKey | "sidebar";
  const [settingsSaveError, setSettingsSaveError] = React.useState<
    (SettingsSaveFailure & { kind: SaveKind }) | null
  >(null);
  /** A failure replaces the banner; a success clears it only if it is about the same save. */
  const settleSave = (kind: SaveKind) => (failure: SettingsSaveFailure | null) =>
    setSettingsSaveError((shown) =>
      failure ? { ...failure, kind } : shown?.kind === kind ? null : shown,
    );
  // Settings (re)loaded, at start or by a backup restore: a retry would write an old save over them.
  const settingsLoads = useSettingsStore((s) => s.loads);
  useEffect(() => setSettingsSaveError(null), [settingsLoads]);
  const updateLayout = <K extends LayoutKey>(
    key: K,
    value: AppSettings[K],
  ) => {
    // The store's settings, not this render's: a retry must not undo a change made since.
    saveSettings({ ...useSettingsStore.getState().settings, [key]: value }).then(
      () => settleSave(key)(null),
      (error) => {
        appLog.error("settings", `Failed to save layout settings: ${errorMessage(error)}`);
        settleSave(key)({
          message: `Could not save the layout: ${errorMessage(error)}`,
          retry: () => updateLayout(key, value),
        });
      },
    );
  };

  const terminalsShowing = view === "terminals";
  const totalShellSessions = tabs.reduce((n, t) => n + t.panes.length, 0);

  // Global keyboard shortcuts: the table, plus what needs App's handlers. The
  // hook reads the latest map from a ref, so these closures can be rebuilt each
  // render and still see fresh state.
  useGlobalShortcuts({
    ...TABLE_SHORTCUTS,
    // Only once the view changed: "Keep editing" leaves everything as it was.
    "mod+n": () => setView("connections", dialogs.openNewConnection),
    "mod+w": () => {
      if (view !== "terminals" || !activeTabId) return;
      handleCloseTabRequest(activeTabId);
    },
    // Here rather than in the table because the toast's timer lives in App.
    // xterm sends nothing for Ctrl+Shift+P, so a shell has no use for it.
    "mod+shift+p": {
      handler: () => void captureScreenshot(),
      allowInTypingSurface: true,
    },
  });

  return (
    <PanelSlotProvider>
      <div className="flex flex-col h-screen bg-background text-foreground overflow-hidden">
        <TitleBar
          onSettings={() => setView("settings")}
          settingsActive={view === "settings"}
        />
        <div className="flex flex-1 overflow-hidden">
          <Sidebar
            active={view}
            onNavigate={(v) => setView(v)}
            terminalCount={totalShellSessions}
            forwardCount={forwardCount}
            gitPending={gitPending}
            onSettingsSaved={settleSave("sidebar")}
          />

          <main className="flex-1 flex flex-col overflow-hidden min-w-0 min-h-0">
            {/*
              Mounted for as long as a tab is open, whichever view is showing:
              a terminal keeps its scrollback and its modes only while mounted.
            */}
            {tabs.length > 0 && (
              <TerminalTabs
                tabs={tabs}
                activeTabId={activeTabId}
                onSelectTab={setActiveTabId}
                onCloseTab={handleCloseTabRequest}
                onCloseTabs={handleCloseTabsRequest}
                onClosePane={(_tabId, sessionId) => handleClosePaneRequest(sessionId)}
                onNewTab={(mode) => dialogs.openPicker(mode)}
                onRetry={(conn, replaceSessionId) => void connect(conn, { replaceSessionId })}
                onEdit={handleEditFromTerminal}
                settings={settings}
                hidden={!terminalsShowing}
              />
            )}
            {!terminalsShowing && (
              <>
                {/* In every view: until settings load, no change to them is saved. */}
                {settingsLoadError && (
                  <ErrorBanner
                    className="mx-6 mt-4 shrink-0"
                    message={`Could not load settings, showing defaults. Changes to settings are not saved until they load: ${settingsLoadError}`}
                    onRetry={() => void fetchSettings()}
                    testId="settings-load-error"
                  />
                )}
                {/* Until settings load, the banner above already says why nothing is saved. */}
                {settingsSaveError && !settingsLoadError && (
                  <ErrorBanner
                    className="mx-6 mt-4 shrink-0"
                    message={settingsSaveError.message}
                    onRetry={settingsSaveError.retry}
                    testId="settings-save-error"
                  />
                )}
                {view === "connections" && (
                  <ConnectionsView
                    connections={connections}
                    credentials={credentials}
                    settings={settings}
                    onLayoutChange={(v) => updateLayout("connection_layout", v)}
                    onSubmit={handleConnSubmit}
                    onCloneSubmit={handleCloneSubmit}
                    onCreateCredential={handleCreateCredential}
                    onDiscardCredential={deleteCredential}
                    onDelete={handleDeleteConnection}
                    onConnect={(c) => void connect(c)}
                    onConnectAllInTag={handleConnectAllInTag}
                    onScpAllInTag={handleScpAllInTag}
                  />
                )}

                {view === "credentials" && (
                  <CredentialsView
                    credentials={credentials}
                    settings={settings}
                    onLayoutChange={(v) => updateLayout("credential_layout", v)}
                    onSubmit={handleCredSubmit}
                  />
                )}

                {view === "forwards" && (
                  <PortForwardsView
                    connections={connections}
                    credentials={credentials}
                    onCloseSession={stopForward}
                    onConnect={(c) => void connect(c)}
                    onEdit={(conn) => {
                      dialogs.openEditConnection(conn, "forwards");
                      setView("connections");
                    }}
                    onDelete={handleDeleteConnection}
                    onClone={(conn) => {
                      dialogs.openCloneConnection(conn, "forwards");
                      setView("connections");
                    }}
                  />
                )}

                {/* Views that take no props: rendered from the table in lib/views.ts. */}
                {currentView?.component && (
                  <Suspense
                    fallback={<ViewFallback label={`Loading ${currentView.label.toLowerCase()}…`} />}
                  >
                    <currentView.component />
                  </Suspense>
                )}
                {view === "settings" && (
                  <Suspense fallback={<ViewFallback label="Loading settings…" />}>
                    <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
                      <SettingsPanel
                        settings={settings}
                        onSave={async (next) => {
                          await saveSettings(next);
                          setPreviewSettings(null);
                          setSettingsSaveError(null);
                        }}
                        onPreview={setPreviewSettings}
                      />
                    </div>
                  </Suspense>
                )}
              </>
            )}
          </main>
          <PanelSlot />
        </div>

        {/* Quick connect picker (Cmd+K, "+ tab") */}
        <ConnectPicker
          open={dialogs.pickerOpen}
          onOpenChange={dialogs.setPickerOpen}
          connections={connections}
          credentials={credentials}
          onConnect={(conn) => void connect(conn, { mode: dialogs.pickerMode })}
        />

        <Suspense fallback={null}>
          <ScpDialog
            open={dialogs.scpOpen}
            onOpenChange={dialogs.setScpOpen}
            connection={dialogs.scpConnection}
          />
        </Suspense>

        <Suspense fallback={null}>
          <BulkScpDialog
            open={dialogs.bulkScpOpen}
            onOpenChange={dialogs.setBulkScpOpen}
            connections={dialogs.bulkScpConnections}
            groupLabel={dialogs.bulkScpLabel}
          />
        </Suspense>

        {/* Snippet palette (Cmd/Ctrl+Shift+S) */}
        {snippetPaletteOpen && (
          <Suspense fallback={null}>
            <SnippetPalette />
          </Suspense>
        )}

        <ScreenshotToast />
        <CloseWindowGuard />
        <SecretsDialogs />

        <ConfirmDialog
          open={!!dialogs.confirmDeleteConn}
          onOpenChange={(o) => !o && dialogs.setConfirmDeleteConn(null)}
          title="Delete connection?"
          description={
            dialogs.confirmDeleteConn ? (
              <>
                Permanently delete <strong>{dialogs.confirmDeleteConn.name}</strong>?
                This cannot be undone.
              </>
            ) : null
          }
          confirmLabel="Delete connection"
          variant="destructive"
          testId="confirm-delete-connection"
          onConfirm={async () => {
            if (dialogs.confirmDeleteConn) {
              await deleteConnection(dialogs.confirmDeleteConn.id);
            }
          }}
        />

        <ConfirmDialog
          open={!!dialogs.confirmDeleteCred}
          onOpenChange={(o) => !o && dialogs.setConfirmDeleteCred(null)}
          title="Delete credential?"
          description={
            dialogs.confirmDeleteCred ? (
              <>
                Delete credential <strong>{dialogs.confirmDeleteCred.name}</strong>?
                A credential that connections still use cannot be deleted
                until they use another one.
              </>
            ) : null
          }
          confirmLabel="Delete credential"
          variant="destructive"
          testId="confirm-delete-credential"
          onConfirm={async () => {
            if (dialogs.confirmDeleteCred) {
              await deleteCredential(dialogs.confirmDeleteCred.id);
            }
          }}
        />

        {/* Each question starts afresh, with the focus on Cancel, not on the Close just pressed. */}
        <ConfirmDialog
          key={dialogs.closePaneTurn}
          open={!!dialogs.confirmClosePane}
          onOpenChange={(o) => !o && dialogs.closePaneAnswered()}
          title={
            dialogs.confirmClosePane?.kind === "tabs"
              ? `Close ${dialogs.confirmClosePane.tabIds.length} tabs?`
              : "Close terminal?"
          }
          description={
            dialogs.confirmClosePane?.kind === "tabs" ? (
              "Their sessions will be disconnected. Any unsaved work in the shells will be lost."
            ) : dialogs.confirmClosePane ? (
              <>
                The session for <strong>{dialogs.confirmClosePane.name}</strong> will
                be disconnected. Any unsaved work in the shell will be lost.
              </>
            ) : null
          }
          confirmLabel="Close"
          variant="destructive"
          testId="confirm-close-pane"
          onConfirm={async () => {
            const target = dialogs.confirmClosePane;
            if (!target) return;
            if (target.kind === "tabs") await Promise.all(target.tabIds.map(closeTab));
            else if (target.kind === "tab") await closeTab(target.tabId);
            else await closePane(target.sessionId);
          }}
        />

        {/* Tag-group bulk action confirm (see handleConnectAllInTag). */}
        <ConfirmDialog
          open={!!dialogs.confirmTagAction}
          onOpenChange={(o) => !o && dialogs.setConfirmTagAction(null)}
          title={
            dialogs.confirmTagAction?.kind === "scp"
              ? "Transfer files to all?"
              : "Connect to all?"
          }
          description={
            dialogs.confirmTagAction ? (
              <>
                {dialogs.confirmTagAction.kind === "scp" ? (
                  <>
                    Open a bulk file transfer dialog for{" "}
                    <strong>{tagActionCount}</strong>{" "}
                    connection
                    {tagActionCount === 1 ? "" : "s"}{" "}
                    tagged{" "}
                    <strong>{dialogs.confirmTagAction.label}</strong>?
                  </>
                ) : (
                  <>
                    Open SSH sessions for{" "}
                    <strong>{tagActionCount}</strong>{" "}
                    connection
                    {tagActionCount === 1 ? "" : "s"}{" "}
                    tagged{" "}
                    <strong>{dialogs.confirmTagAction.label}</strong>?
                    Port forwards will be skipped.
                  </>
                )}
              </>
            ) : null
          }
          confirmLabel={
            dialogs.confirmTagAction?.kind === "scp"
              ? "Open transfer dialog"
              : "Connect all"
          }
          testId="confirm-tag-action"
          onConfirm={async () => {
            const payload = dialogs.confirmTagAction;
            if (!payload) return;
            if (payload.kind === "connect") {
              await connectMany(payload.connections);
            } else {
              dialogs.openBulkScp(payload.label, payload.connections);
            }
          }}
        />
      </div>
    </PanelSlotProvider>
  );
}

export default App;
