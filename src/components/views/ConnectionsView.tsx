import React from "react";
import { Plus, Server } from "lucide-react";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { ConnectionFormPanel } from "@/components/connections/ConnectionFormPanel";
import { FolderTree } from "@/components/connections/FolderTree";
import { ImportExportMenu } from "@/components/connections/ConnectionTransfer";
import { SearchBar } from "@/components/common/SearchBar";
import { ViewOptionsMenu } from "@/components/common/ViewOptionsMenu";
import { LayoutToggle } from "../ui/layout-toggle";
import { Button, HEADER_BUTTON_WHEN_ROOM } from "../ui/button";
import { TagBar, TagFilter } from "@/components/connections/TagFilter";
import { BulkEditDialog, SelectionBar } from "@/components/connections/BulkEditDialog";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useShallow } from "zustand/react/shallow";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { browseFiles } from "@/store/useSftpStore";
import { runCommandOn, runScriptOn } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { ErrorBanner } from "../ui/error-banner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { EmptyState } from "../ui/EmptyState";
import { filterConnections, type TypeFilter } from "@/lib/search";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { isForwardConnection } from "@/lib/sshTerms";
import { groupConnectionsByTag, type TagGroup, type TagMenuAction } from "@/lib/tags";
import type { AppSettings, Connection, ConnectionInput, ItemSize, ConnectionLayout, Credential } from "@/types";

const TYPE_FILTERS: readonly { value: TypeFilter; label: string }[] = [
  { value: "all", label: "All types" },
  { value: "direct", label: "Direct" },
  { value: "jump_shell", label: "Jump host" },
  { value: "forward", label: "Port forward" },
];

interface ConnectionsViewProps {
  connections: Connection[];
  credentials: Credential[];
  settings: AppSettings;
  onLayoutChange: (layout: ConnectionLayout) => void;
  onItemSizeChange: (size: ItemSize) => void;
  onShowAddressesChange: (show: boolean) => void;
  onSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCloneSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCreateCredential: (data: Omit<Credential, "id">) => Promise<Credential>;
  onDiscardCredential: (id: string) => Promise<void>;
  onDelete: (id: string) => void;
  onConnect: (conn: Connection) => void;
  /** An action on the connections of the tag picked. */
  onTagAction?: (action: TagMenuAction, group: TagGroup) => void;
}

/**
 * The Connections tab: header with layout toggle, the search bar and
 * the filters, and either the list, the tiles or the folder tree. The connection
 * form opens as the right-hand panel beside them.
 */
export function ConnectionsView({
  connections,
  credentials,
  settings,
  onLayoutChange,
  onItemSizeChange,
  onShowAddressesChange,
  onSubmit,
  onCloneSubmit,
  onCreateCredential,
  onDiscardCredential,
  onDelete,
  onConnect,
  onTagAction,
}: ConnectionsViewProps) {
  const dialogs = useDialogsStore(
    useShallow((s) => ({
      openNewConnection: s.openNewConnection,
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
  // What is picked is this view's: leaving it lets go.
  React.useEffect(() => () => useConnectionSelectionStore.getState().clear(), []);
  const layout = settings.connection_layout;
  const [pickedType, setPickedType] = React.useState<TypeFilter>("all");
  // Folders hold no port forwards.
  const typeFilter = layout === "folders" && pickedType === "forward" ? "all" : pickedType;
  const tagGroups = React.useMemo(() => groupConnectionsByTag(connections), [connections]);
  const [pickedTag, setPickedTag] = React.useState<string | null>(null);
  // A tag no connection has any more filters nothing.
  const pickedGroup = tagGroups.find((group) => group.key === pickedTag);
  const tag = pickedGroup?.key ?? null;

  // Search is a pure filter over the loaded list.
  // The list follows the box without holding up the typing.
  const listQuery = React.useDeferredValue(searchQuery);
  // Rows picked stay picked only while they are the ones on screen.
  React.useEffect(() => {
    useConnectionSelectionStore.getState().clear();
  }, [listQuery, layout, typeFilter, tag]);
  const visibleConnections = React.useMemo(
    () => filterConnections(connections, listQuery, typeFilter, tag),
    [connections, listQuery, typeFilter, tag],
  );
  // Its actions are for what is on screen: the folders leave the forwards out.
  const tagGroup = pickedGroup && {
    ...pickedGroup,
    connections: layout === "folders" ? visibleConnections.filter((c) => !isForwardConnection(c)) : visibleConnections,
  };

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
            showFolders
          />
          <ViewOptionsMenu onSizeChange={onItemSizeChange} onShowAddressesChange={onShowAddressesChange} />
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
      <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-b border-border">
        <div className="min-w-48 max-w-96 flex-1">
          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
          />
        </div>
        <Select value={typeFilter} onValueChange={(v) => setPickedType(v as TypeFilter)}>
          <SelectTrigger
            // Side by side under the search box where there is no room beside it.
            className="min-w-32 max-w-36 flex-1"
            aria-label="Filter by type"
            data-testid="connections-type-filter"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TYPE_FILTERS.map(({ value, label }) => (
              <SelectItem
                key={value}
                value={value}
                disabled={value === "forward" && layout === "folders"}
                data-name={label}
              >
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <TagFilter groups={tagGroups} value={tag} onChange={setPickedTag} />
        <SelectionBar />
      </div>
      <div
        className="flex-1 overflow-y-auto px-6 py-4"
        // A click on no row lets go of those picked. A menu or a dialog opened from here is
        // not in this element, though React sends its clicks this way.
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (e.currentTarget.contains(target) && !target.closest("[data-roving-index]")) {
            useConnectionSelectionStore.getState().clear();
          }
        }}
      >
        {tagGroup && tagGroup.connections.length > 0 && onTagAction && (
          <TagBar group={tagGroup} onAction={onTagAction} className={layout === "tile" ? undefined : "max-w-5xl"} />
        )}
        {layout === "folders" ? (
          <FolderTree
            connections={connections}
            credentials={credentials}
            query={listQuery}
            type={typeFilter}
            tag={tag}
            {...rowActions}
          />
        ) : connections.length > 0 && visibleConnections.length === 0 ? (
          <div data-testid="connections-no-match">
            <EmptyState icon={Server} title="No matching connections" hint={typeFilter === "all" && tag === null ? "Try another search" : "Try another search or filter"} />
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
      <ConnectionFormPanel
        credentials={credentials}
        onSubmit={onSubmit}
        onCloneSubmit={onCloneSubmit}
        onCreateCredential={onCreateCredential}
        onDiscardCredential={onDiscardCredential}
      />
      <BulkEditDialog />
    </>
  );
}
