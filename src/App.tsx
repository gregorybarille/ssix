import { ErrorBanner } from "./components/ui/error-banner";
import { errorMessage } from "@/lib/errors";
import React, { Suspense, useEffect } from "react";
import { Sidebar, type SettingsSaveFailure } from "./components/app/Sidebar";
import { TitleBar } from "./components/app/TitleBar";
import { TerminalTabs } from "./components/terminal/TerminalTabs";
import { PortForwardsView } from "./components/views/PortForwardsView";
import { ConnectionsView } from "./components/views/ConnectionsView";
import { CredentialsView } from "./components/views/CredentialsView";
import { PanelSlot, PanelSlotProvider } from "./components/ui/panel-slot";
import { ConnectPicker } from "./components/connections/ConnectPicker";
import { startSuggestions } from "./services/commandSuggestions";
import { ClearTypedCommands } from "./components/common/ClearTypedCommands";
import { ConfirmDialog } from "./components/common/ConfirmDialog";
import { AppToast } from "./components/app/AppToast";
import { UndoDeleteToast } from "./components/app/UndoDeleteToast";
import { useUndoDeleteStore } from "./store/useUndoDeleteStore";
import { CloseWindowGuard } from "./components/app/CloseWindowGuard";
import { ClosePaneConfirm } from "./components/terminal/ClosePaneConfirm";
import { DeleteCredentialConfirm } from "./components/credentials/DeleteCredentialConfirm";
import { useTerminalCloseRequests } from "./hooks/useTerminalCloseRequests";
import { EDIT_CONNECTION_EVENT, moveTab, receiveMovedTabs } from "./services/windowMove";
import { refreshOpenElsewhere } from "./services/disconnect";
import { useLatestCallback } from "./hooks/useLatestCallback";
import { useNoBrowserMenu } from "./hooks/useNoBrowserMenu";
import { ViewFallback } from "./components/app/ViewFallback";
import { useConnectionsStore } from "./store/useConnectionsStore";
import { useCredentialsStore } from "./store/useCredentialsStore";
import { useSettingsStore } from "./store/useSettingsStore";
import { useUpdateStore } from "./store/useUpdateStore";
import { useSecretsStore } from "./store/useSecretsStore";
import { SecretsDialogs } from "./components/secrets/SecretsDialogs";
import { useGitSyncStore } from "./store/useGitSyncStore";
import { useViewStore } from "./store/useViewStore";
import { useDialogsStore } from "./store/useDialogsStore";
import { useRunHistoryStore } from "./store/useRunHistoryStore";
import { useScriptsStore } from "./store/useScriptsStore";
import { useSnippetsStore } from "./store/useSnippetsStore";
import { useTerminalsStore } from "./store/useTerminalsStore";
import { runningForwardCount, usePortForwardsStore } from "./store/usePortForwardsStore";
import { useApplySettings } from "./hooks/useApplySettings";
import { useCopyOnSelect } from "./hooks/useCopyOnSelect";
import { useGitSyncChanges, useGitSyncPullOnStart, useGitSyncStatusRefresh } from "./hooks/useGitSyncStatusRefresh";
import { TABLE_SHORTCUTS, useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useScreenshotToast } from "./hooks/useScreenshotToast";
import { useShallow } from "zustand/react/shallow";
import { log as appLog } from "./lib/log";
import { AppSettings, Connection, ConnectionInput, Credential } from "./types";
import { connectAsBroadcastGroup, openBroadcastSplit } from "./services/bulk-actions";
import type { TagGroup, TagMenuAction } from "./lib/tags";
import { runGroupAction } from "./services/groupActions";
import { TagActionConfirm } from "./components/connections/TagActionConfirm";
import { TagColorDialog } from "./components/connections/TagColorDialog";
import { VIEWS } from "./lib/views";
import { lazyPart, preloadParts } from "./lib/lazyPart";

/**
 * Settings and the SCP dialogs are opened infrequently and pull in sizeable
 * component trees. Lazy-loading them keeps the initial bundle small and
 * shifts their cost to after the start, like the views in `lib/views.ts`.
 */
const SettingsPanel = lazyPart(() => import("./components/settings/SettingsPanel").then((m) => m.SettingsPanel));
const ScpDialog = lazyPart(() => import("./components/scp/ScpDialog").then((m) => m.ScpDialog));
const BulkScpDialog = lazyPart(() => import("./components/scp/BulkScpDialog").then((m) => m.BulkScpDialog));
const RunHistoryPanel = lazyPart(() => import("./components/scripts/RunHistoryPanel").then((m) => m.RunHistoryPanel));
const RunPanel = lazyPart(() => import("./components/scripts/RunPanel").then((m) => m.RunPanel));
const SnippetsView = lazyPart(() => import("./components/views/SnippetsView").then((m) => m.SnippetsView));
const SnippetPalette = lazyPart(() => import("./components/snippets/SnippetPalette").then((m) => m.SnippetPalette));

/** Past the first view's load and paint. */
const PRELOAD_AFTER_MS = 1000;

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
  useEffect(() => {
    const refresh = () => void refreshOpenElsewhere();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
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
    cloneConnection,
  } = useConnectionsStore(
    useShallow((s) => ({
      connections: s.connections,
      fetchConnections: s.fetchConnections,
      addConnection: s.addConnection,
      updateConnection: s.updateConnection,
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
  const runPanel = useScriptsStore((s) => s.panel);
  const runHistoryOpen = useRunHistoryStore((s) => s.open);
  const snippetPaletteOpen = useSnippetsStore((s) => s.paletteOpen);
  const tabs = useTerminalsStore((s) => s.tabs);
  const activeTabId = useTerminalsStore((s) => s.activeTabId);
  const setActiveTabId = useTerminalsStore((s) => s.setActiveTabId);
  const connect = useTerminalsStore((s) => s.connect);
  const closePane = useTerminalsStore((s) => s.closePane);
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
    startSuggestions();
    // Once the first view is up, so that opening another never waits.
    const preload = setTimeout(() => void preloadParts(), PRELOAD_AFTER_MS);
    return () => clearTimeout(preload);
  }, []);

  useGitSyncStatusRefresh();
  useGitSyncChanges();
  useGitSyncPullOnStart();

  // Copy, on a right-click in text selected outside fields and terminals.
  const selectionMenu = useNoBrowserMenu();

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

  /** The tag whose colour is being picked. */
  const [colorTag, setColorTag] = React.useState<string | null>(null);
  /** An action on a tag's connections: those on hosts ask first, whatever their number, with the hosts listed. */
  const handleTagAction = (action: TagMenuAction, group: TagGroup) => {
    if (action === "color") setColorTag(group.label);
    else runGroupAction(action, { label: group.label, connections: group.connections });
  };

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

  // Tabs moved back from a detached window, and a detached pane's Edit, which
  // opens the form here: the forms live in this window.
  const editFromElsewhere = useLatestCallback((conn: Connection) => {
    // The view first: the form may be open beside Port forwards, and leaving that
    // view would close the one this opens.
    setView("connections", () =>
      dialogs.openEditConnection(connections.find((c) => c.id === conn.id) ?? conn),
    );
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setFocus());
  });
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const offEdit = await getCurrentWebviewWindow().listen<{ connection: Connection }>(
        EDIT_CONNECTION_EVENT,
        ({ payload }) => editFromElsewhere(payload.connection),
      );
      const offMoves = await receiveMovedTabs();
      stop = () => {
        offEdit();
        offMoves();
      };
      if (cancelled) stop();
    })().catch(() => {
      // Not in the desktop app: no other window.
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [editFromElsewhere]);

  const {
    closePane: handleClosePaneRequest,
    closeTab: handleCloseTabRequest,
    closeTabs: handleCloseTabsRequest,
  } = useTerminalCloseRequests();

  /* ----------------------------- Layout helpers ----------------------------- */

  // A refused save of one list's layout or of the sidebar order: the view stays as it was.
  type LayoutKey = "connection_layout" | "credential_layout" | "tunnel_layout" | "snippet_layout" | "item_size" | "show_addresses";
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
        <TitleBar />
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
                onNewTab={(mode, group) => dialogs.openPicker(mode, group)}
                onRetry={(conn, replaceSessionId) => void connect(conn, { replaceSessionId })}
                onEdit={handleEditFromTerminal}
                moveTab={{
                  label: "Move to new window",
                  onMove: (tabId, sessionId) =>
                    void moveTab(tabId, "new", sessionId).catch((err) =>
                      appLog.error("window", `Could not move the ${sessionId ? "pane" : "tab"}: ${errorMessage(err)}`),
                    ),
                }}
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
                    onItemSizeChange={(v) => updateLayout("item_size", v)}
                    onShowAddressesChange={(v) => updateLayout("show_addresses", v)}
                    onSubmit={handleConnSubmit}
                    onCloneSubmit={handleCloneSubmit}
                    onCreateCredential={handleCreateCredential}
                    onDiscardCredential={deleteCredential}
                    onDelete={handleDeleteConnection}
                    onConnect={(c) => void connect(c)}
                    onTagAction={handleTagAction}
                  />
                )}

                {view === "credentials" && (
                  <CredentialsView
                    credentials={credentials}
                    settings={settings}
                    onLayoutChange={(v) => updateLayout("credential_layout", v)}
                    onItemSizeChange={(v) => updateLayout("item_size", v)}
                    onSubmit={handleCredSubmit}
                  />
                )}

                {view === "forwards" && (
                  <PortForwardsView
                    connections={connections}
                    credentials={credentials}
                    layout={settings.tunnel_layout}
                    onLayoutChange={(v) => updateLayout("tunnel_layout", v)}
                    onItemSizeChange={(v) => updateLayout("item_size", v)}
                    onCloseSession={stopForward}
                    onConnect={(c) => void connect(c)}
                    // The form opens beside this list: the forward stays in view.
                    onEdit={(conn) => dialogs.openEditConnection(conn)}
                    onDelete={handleDeleteConnection}
                    onClone={(conn) => dialogs.openCloneConnection(conn)}
                    onNew={() => dialogs.openNewConnection(undefined, "port_forward")}
                    form={{
                      onSubmit: handleConnSubmit,
                      onCloneSubmit: handleCloneSubmit,
                      onCreateCredential: handleCreateCredential,
                      onDiscardCredential: deleteCredential,
                    }}
                  />
                )}

                {view === "snippets" && (
                  <Suspense fallback={<ViewFallback label="Loading snippets…" />}>
                    <SnippetsView
                      settings={settings}
                      onLayoutChange={(v) => updateLayout("snippet_layout", v)}
                      onItemSizeChange={(v) => updateLayout("item_size", v)}
                    />
                  </Suspense>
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
                    <div className="flex-1 min-h-0">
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

        {/* The command palette (Cmd+K), and the connect picker ("+ tab", a split, a group) */}
        <ConnectPicker
          open={dialogs.pickerOpen}
          onOpenChange={dialogs.setPickerOpen}
          connections={connections}
          credentials={credentials}
          onConnect={(conn) => void connect(conn, { mode: dialogs.pickerMode })}
          onConnectGroup={
            dialogs.pickerGroup
              ? (group) =>
                  // Added to a group that is there: a tab each, as its tabs are.
                  // A new group: side by side in one tab.
                  dialogs.pickerJoins !== undefined
                    ? void connectAsBroadcastGroup(group, dialogs.pickerJoins)
                    : openBroadcastSplit(group)
              : undefined
          }
          joinsGroup={dialogs.pickerJoins !== undefined}
          palette={dialogs.pickerPalette}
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

        {/* Run…, from a connection or a group of them. */}
        {runPanel && (
          <Suspense fallback={null}>
            <RunPanel key={runPanel.opening} request={runPanel} />
          </Suspense>
        )}

        {runHistoryOpen && (
          <Suspense fallback={null}>
            <RunHistoryPanel />
          </Suspense>
        )}

        {/* Snippet palette (Cmd/Ctrl+Shift+S) */}
        {snippetPaletteOpen && (
          <Suspense fallback={null}>
            <SnippetPalette />
          </Suspense>
        )}

        <AppToast />
        <UndoDeleteToast />
        <CloseWindowGuard />
        <SecretsDialogs />
        <ClearTypedCommands />

        <ConfirmDialog
          open={!!dialogs.confirmDeleteConn}
          onOpenChange={(o) => !o && dialogs.setConfirmDeleteConn(null)}
          title="Delete connection?"
          description={
            dialogs.confirmDeleteConn ? (
              <>
                Delete <strong>{dialogs.confirmDeleteConn.name}</strong>? You can undo it for a
                few seconds after.
              </>
            ) : null
          }
          confirmLabel="Delete"
          variant="destructive"
          testId="confirm-delete-connection"
          onConfirm={async () => {
            if (dialogs.confirmDeleteConn) {
              await useUndoDeleteStore.getState().deleteWithUndo([dialogs.confirmDeleteConn]);
            }
          }}
        />

        <DeleteCredentialConfirm />

        <ClosePaneConfirm />

        {/* What an action on several connections asks first (see `runGroupAction`). */}
        <TagActionConfirm />
        <TagColorDialog tag={colorTag} onClose={() => setColorTag(null)} />
        {selectionMenu}
      </div>
    </PanelSlotProvider>
  );
}

export default App;
