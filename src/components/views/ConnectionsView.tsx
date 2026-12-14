import React, { Suspense, lazy } from "react";
import { ListChecks, Plus, Server } from "lucide-react";
import { ConnectionList } from "../ConnectionList";
import { ConnectionForm } from "../ConnectionForm";
import { FolderTree } from "../FolderTree";
import { ImportExportMenu } from "../ConnectionTransfer";
import { SearchBar } from "../SearchBar";
import { LayoutToggle } from "../ui/layout-toggle";
import { Button, HEADER_BUTTON_WHEN_ROOM } from "../ui/button";
import { ViewFallback } from "../ViewFallback";
import { BulkEditDialog, SelectionBar } from "../BulkEditDialog";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useShallow } from "zustand/react/shallow";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { browseFiles } from "@/store/useSftpStore";
import { runCommandOn, runScriptOn } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { ErrorBanner } from "../ui/error-banner";
import { EmptyState } from "../ui/EmptyState";
import { filterConnections } from "@/lib/search";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { runGroupAction } from "@/lib/groupActions";
import type { TagGroup, TagMenuAction } from "@/lib/tags";
import type { AppSettings, Connection, ConnectionInput, ConnectionLayout, Credential } from "@/types";

const TagGroupGrid = lazy(() =>
  import("../TagGroupGrid").then((m) => ({ default: m.TagGroupGrid })),
);

interface ConnectionsViewProps {
  connections: Connection[];
  credentials: Credential[];
  settings: AppSettings;
  onLayoutChange: (layout: ConnectionLayout) => void;
  onSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCloneSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCreateCredential: (data: Omit<Credential, "id">) => Promise<Credential>;
  onDiscardCredential: (id: string) => Promise<void>;
  onDelete: (id: string) => void;
  onConnect: (conn: Connection) => void;
  onConnectAllInTag: (group: TagGroup) => void;
  onScpAllInTag: (group: TagGroup) => void;
  /** An item of a tag tile's menu. */
  onTagAction?: (action: TagMenuAction, group: TagGroup) => void;
}

/**
 * The Connections tab: header with layout toggle, the search bar and
 * either the list/grid, the tag-group view or the folder tree. The connection
 * form opens as the right-hand panel beside them.
 */
export function ConnectionsView({
  connections,
  credentials,
  settings,
  onLayoutChange,
  onSubmit,
  onCloneSubmit,
  onCreateCredential,
  onDiscardCredential,
  onDelete,
  onConnect,
  onConnectAllInTag,
  onScpAllInTag,
  onTagAction,
}: ConnectionsViewProps) {
  const dialogs = useDialogsStore(
    useShallow((s) => ({
      connFormOpen: s.connFormOpen,
      editingConn: s.editingConn,
      cloningConn: s.cloningConn,
      newConnType: s.newConnType,
      openNewConnection: s.openNewConnection,
      setConnFormOpen: s.setConnFormOpen,
      openEditConnection: s.openEditConnection,
      openCloneConnection: s.openCloneConnection,
      openScp: s.openScp,
    })),
  );
  // A failed load must not look like an empty list.
  const { loadError, retryLoad } = useConnectionsStore(
    useShallow((s) => ({ loadError: s.error, retryLoad: s.fetchConnections })),
  );
  const [searchQuery, setSearchQuery] = React.useState("");
  const selecting = useConnectionSelectionStore((s) => s.selecting);
  const setSelecting = useConnectionSelectionStore((s) => s.setSelecting);
  // Select mode is this view's: leaving it ends it.
  React.useEffect(() => () => useConnectionSelectionStore.getState().setSelecting(false), []);
  const layout = settings.connection_layout;

  // Search is a pure filter over the loaded list; the tag-groups view
  // filters tag labels itself and always receives every connection.
  // The list follows the box without holding up the typing.
  const listQuery = React.useDeferredValue(searchQuery);
  // Rows picked stay picked only while they are the ones on screen.
  React.useEffect(() => {
    useConnectionSelectionStore.getState().clear();
  }, [listQuery, layout]);
  const visibleConnections = React.useMemo(
    () => filterConnections(connections, listQuery),
    [connections, listQuery],
  );

  const { openEditConnection, openCloneConnection, openScp } = dialogs;
  // App passes new handlers on each of its renders.
  const deleteRow = useLatestCallback(onDelete);
  const connectRow = useLatestCallback(onConnect);
  // Stable while only the box changes, so the memoized list can skip that render.
  const rowActions = React.useMemo(
    () => ({
      onEdit: (conn: Connection) => openEditConnection(conn),
      onDelete: deleteRow,
      onClone: (conn: Connection) => openCloneConnection(conn),
      onConnect: connectRow,
      onScp: (conn: Connection) => openScp(conn),
      onBrowse: browseFiles,
      onRunCommand: runCommandOn,
      onRunScript: runScriptOn,
      // A terminal on it and the list of snippets to paste there. In a tab of its
      // own, whatever the default: beside another pane the list would paste there.
      onPasteSnippet: (conn: Connection) => {
        void useTerminalsStore.getState().connect(conn, { mode: "tab" }).catch(() => {});
        useSnippetsStore.getState().openPalette();
      },
    }),
    [openEditConnection, openCloneConnection, openScp, deleteRow, connectRow],
  );

  return (
    <>
      {/* Beside a panel in a small window the buttons go under the title, and show icons only. */}
      <div className="@container flex flex-wrap items-center justify-between gap-x-2 gap-y-2 px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold">Connections</h1>
        <div className="flex items-center gap-2">
          <LayoutToggle
            value={settings.connection_layout}
            onChange={onLayoutChange}
            showTags
            showFolders
          />
          <Button
            size="sm"
            variant={selecting ? "secondary" : "outline"}
            className={HEADER_BUTTON_WHEN_ROOM}
            onClick={() => setSelecting(!selecting)}
            aria-pressed={selecting}
            title={selecting ? "Stop selecting" : "Select connections to act on several at once"}
            aria-label="Select"
            data-testid="connections-select-mode"
          >
            <ListChecks className="h-4 w-4" aria-hidden="true" />
            <span className="@max-[33rem]:sr-only">Select</span>
          </Button>
          <ImportExportMenu />
          <Button
            size="sm"
            className={HEADER_BUTTON_WHEN_ROOM}
            onClick={() => dialogs.openNewConnection()}
            title="New connection"
            aria-label="New connection"
            data-testid="add-connection-button"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="@max-[33rem]:sr-only">Connection</span>
          </Button>
        </div>
      </div>
      {loadError && (
        <div className="px-6 pt-3">
          <ErrorBanner
            message={`Could not load connections: ${loadError}`}
            onRetry={() => void retryLoad()}
            testId="connections-load-error"
          />
        </div>
      )}
      {/* Every layout picks: rows in the list, tiles and the tree; whole tags in Tags. */}
      <SelectionBar
        tags={layout === "tags"}
        onAction={(action) => {
          const picked = useConnectionSelectionStore.getState().selected;
          const chosen = connections.filter((c) => picked.has(c.id));
          // A name for what has none: the transfer panel's title shows it.
          runGroupAction(action, { label: `${chosen.length} selected`, connections: chosen, selection: true });
        }}
      />
      <div className="px-6 py-3 border-b border-border">
        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={layout === "tags" ? "Search tags…" : undefined}
        />
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-2">
        {layout === "tags" ? (
          <Suspense fallback={<ViewFallback label="Loading tags…" />}>
            <TagGroupGrid
              connections={connections}
              query={listQuery}
              onConnectAll={onConnectAllInTag}
              onScpAll={onScpAllInTag}
              onAction={onTagAction}
            />
          </Suspense>
        ) : layout === "folders" ? (
          <FolderTree
            connections={connections}
            credentials={credentials}
            query={listQuery}
            {...rowActions}
          />
        ) : connections.length > 0 && visibleConnections.length === 0 ? (
          <div data-testid="connections-no-match">
            <EmptyState icon={Server} title="No matching connections" hint="Try another search" />
          </div>
        ) : (
          <ConnectionList
            connections={visibleConnections}
            credentials={credentials}
            layout={layout}
            {...rowActions}
          />
        )}
      </div>
      <ConnectionForm
        open={dialogs.connFormOpen}
        onOpenChange={dialogs.setConnFormOpen}
        connection={dialogs.cloningConn ?? dialogs.editingConn}
        credentials={credentials}
        onSubmit={async (data) => {
          const { connFormOpening, connFormSaved } = useDialogsStore.getState();
          await (dialogs.cloningConn ? onCloneSubmit : onSubmit)(data);
          connFormSaved(connFormOpening);
        }}
        onCreateCredential={onCreateCredential}
        onDiscardCredential={onDiscardCredential}
        isClone={!!dialogs.cloningConn}
        initialType={dialogs.newConnType}
      />
      <BulkEditDialog />
    </>
  );
}
