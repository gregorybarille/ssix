import React from "react";
import { flushSync } from "react-dom";
import { ChevronRight, Edit, Folder, FolderOpen, Server, Trash2 } from "lucide-react";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { useFirstScreen } from "@/hooks/useFirstScreen";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { useTypeahead } from "@/hooks/useTypeahead";
import { errorMessage } from "@/lib/errors";
import {
  NO_FOLDER,
  buildFolderTree,
  collapsedAfterDelete,
  collapsedAfterRename,
  collapsedWithRevealed,
  connectionRowKey,
  describeFolderContents,
  flattenFolderTree,
  connectionsInFolder,
  folderContents,
  folderParent,
  folderRenameError,
  folderRowKey,
  knownFolderPaths,
  loadCollapsedFolders,
  parseFolderPath,
  pluralConnections,
  saveCollapsedFolders,
  type FolderTreeFolderRow,
  type FolderTreeRow,
} from "@/lib/folders";
import { filterConnections, tokenize, type TypeFilter } from "@/lib/search";
import { isForwardConnection } from "@/lib/sshTerms";
import { cn } from "@/lib/utils";
import { groupMenuItems, runGroupAction } from "@/services/groupActions";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { selectionClick, selectionKey, useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import type { Connection, Credential } from "@/types";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ConnectionRow } from "./ConnectionRow";
import { useOpenRowsStore } from "@/store/useOpenRowsStore";
import {
  useConnectionRowMenu,
  useStableRowActions,
  type ConnectionRowActions,
} from "@/hooks/useConnectionRowMenu";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { isDeleteKey } from "@/components/common/ItemMenu";
import { FolderPicker } from "./FolderPicker";
import { Button } from "@/components/ui/button";
import { DragChip } from "@/components/ui/drag-chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { ITEM, ITEM_BUTTON, ITEM_NAME, ITEM_TEXT, LIST_BOX } from "@/components/ui/item-list";
import { ErrorBanner } from "@/components/ui/error-banner";
import { SingleFieldDialog } from "@/components/ui/single-field-dialog";

interface FolderTreeProps extends Omit<ConnectionRowActions, "onMove"> {
  /** Every connection; the tree itself leaves out the forwards and what `query` rules out. */
  connections: Connection[];
  credentials: Credential[];
  /** The view's search text. */
  query: string;
  /** The view's type filter; a narrowed tree is folded apart, as a searched one is. */
  type?: TypeFilter;
  /** The view's tag filter, as `filterConnections` takes it. */
  tag?: string | null;
}

/** The left edge of a row at `level`; the depth limit keeps this bounded. */
// The same object for a level, which a memoized row compares by identity.
const INDENTS = new Map<number, React.CSSProperties>();
const indent = (level: number) => {
  let style = INDENTS.get(level);
  if (!style) {
    style = { marginLeft: (level - 1) * 16 };
    INDENTS.set(level, style);
  }
  return style;
};


/** The folder a dragged row would land in at this point. */
function dropFolderAt(x: number, y: number): string | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-folder]");
  return row?.dataset.dropFolder ?? null;
}

interface FolderRowProps
  extends Omit<React.ComponentProps<"div">, "onClick" | "onContextMenu" | "onKeyDown" | "onToggle"> {
  row: FolderTreeFolderRow;
  isDropTarget: boolean;
  // Handlers take the row, so the tree passes the same functions to every row
  // and a focus move or a menu redraws only the rows that changed.
  onToggle: (row: FolderTreeFolderRow) => void;
  onRename: (path: string) => void;
  onDelete: (path: string) => void;
  onRowContextMenu: (row: FolderTreeFolderRow, e: React.MouseEvent<HTMLElement>) => void;
  onRowKeyDown: (row: FolderTreeFolderRow, e: React.KeyboardEvent<HTMLElement>) => void;
}

const FolderRow = React.memo(function FolderRow({
  row,
  isDropTarget,
  onToggle,
  onRename,
  onDelete,
  onRowContextMenu,
  onRowKeyDown,
  style,
  ...rowProps
}: FolderRowProps) {
  const isSection = row.path === NO_FOLDER;
  const expandable = row.count > 0;
  const Icon = row.open && expandable ? FolderOpen : Folder;
  return (
    <div
      {...rowProps}
      role="treeitem"
      aria-level={row.level}
      aria-posinset={row.posInSet}
      aria-setsize={row.setSize}
      aria-expanded={expandable ? row.open : undefined}
      aria-label={`${row.label}, ${pluralConnections(row.count)}`}
      data-testid={isSection ? "folder-no-folder" : "folder-row"}
      data-name={isSection ? undefined : row.path}
      data-drop-folder={row.path}
      data-drop-target={isDropTarget || undefined}
      title={isSection ? undefined : row.path}
      style={{ ...style, ...indent(row.level) }}
      className={cn(
        ITEM,
        "flex items-center gap-2 rounded-md cursor-pointer",
        isDropTarget && "bg-accent ring-2 ring-primary",
      )}
      onClick={(e) => e.detail <= 1 && onToggle(row)}
      onContextMenu={(e) => onRowContextMenu(row, e)}
      onKeyDown={(e) => onRowKeyDown(row, e)}
    >
      <ChevronRight
        className={cn(
          "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
          row.open && "rotate-90",
          !expandable && "invisible",
        )}
        aria-hidden="true"
      />
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className={cn(ITEM_NAME, "min-w-0 truncate", isSection && "text-muted-foreground")}>
        {row.label}
      </span>
      <span className={cn(ITEM_TEXT, "shrink-0 text-muted-foreground-soft")} data-testid="folder-count">
        {row.count}
      </span>
      {!isSection && (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className={ITEM_BUTTON}
            tabIndex={-1}
            aria-label={`Rename folder ${row.path}…`}
            title="Rename folder…"
            data-testid="folder-rename"
            onClick={(e) => {
              e.stopPropagation();
              onRename(row.path);
            }}
          >
            <Edit className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn(ITEM_BUTTON, "text-destructive hover:text-destructive")}
            tabIndex={-1}
            aria-label={`Delete folder ${row.path}…`}
            title="Delete folder…"
            data-testid="folder-delete"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(row.path);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
});

/**
 * The Folders layout: connections grouped by their folder path, as an ARIA
 * tree. A search opens every folder that holds a match and hides the rest, and
 * what it folds is forgotten with the search, so the viewer's remembered state
 * comes back untouched when it is cleared. The tree is one tab stop, so the
 * buttons on its rows are for the pointer: Enter connects, and each row's menu
 * offers the other actions to the keyboard. See `docs/folders.md`.
 */
export const FolderTree = React.memo(function FolderTree({
  connections,
  credentials,
  query,
  type = "all",
  tag = null,
  ...rowActions
}: FolderTreeProps) {
  const moveConnectionToFolder = useConnectionsStore((s) => s.moveConnectionToFolder);
  const renameFolder = useConnectionsStore((s) => s.renameFolder);
  const deleteFolder = useConnectionsStore((s) => s.deleteFolder);

  const [collapsed, setCollapsed] = React.useState(loadCollapsedFolders);
  // What a change starts from. It can land after an await, or from the closure
  // of a drag that began a while ago, when a render's `collapsed` is old news.
  const latestCollapsed = React.useRef(collapsed);
  const [foldedInSearch, setFoldedInSearch] = React.useState<{ key: string; paths: Set<string> }>(
    { key: "", paths: new Set() },
  );
  const [moving, setMoving] = React.useState<Connection | null>(null);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const [moveError, setMoveError] = React.useState<string | null>(null);

  const shells = React.useMemo(
    () => connections.filter((connection) => !isForwardConnection(connection)),
    [connections],
  );
  const searching = type !== "all" || tag !== null || tokenize(query).length > 0;
  const searchKey = `${type} ${tag ?? ""} ${query}`;
  const foldedPaths = foldedInSearch.key === searchKey ? foldedInSearch.paths : null;
  const shownShells = React.useMemo(() => filterConnections(shells, query, type, tag), [shells, query, type, tag]);
  const rows = React.useMemo(
    () =>
      flattenFolderTree(buildFolderTree(shownShells), {
        isOpen: (path) => (searching ? !foldedPaths?.has(path) : !collapsed.has(path)),
        // An empty section is still a place to drop on; a search hides it
        // like every other folder with no match.
        keepEmptySection: !searching && shells.length > 0,
      }),
    [shells, shownShells, searching, foldedPaths, collapsed],
  );
  const knownFolders = React.useMemo(() => knownFolderPaths(connections), [connections]);

  const changeCollapsed = (change: (current: Set<string>) => Set<string>) => {
    const next = change(latestCollapsed.current);
    latestCollapsed.current = next;
    setCollapsed(next);
    saveCollapsedFolders(next);
  };

  const toggleFolder = (path: string) => {
    // Closing it hides its rows: picked, they would be acted on unseen.
    const open = searching ? !foldedPaths?.has(path) : !collapsed.has(path);
    if (open) {
      useConnectionSelectionStore.getState().removeMany(connectionsInFolder(connections, path).map((c) => c.id));
    }
    const flip = (paths: Set<string>) => {
      const next = new Set(paths);
      if (!next.delete(path)) next.add(path);
      return next;
    };
    if (searching) setFoldedInSearch({ key: searchKey, paths: flip(foldedPaths ?? new Set()) });
    else changeCollapsed(flip);
  };

  // A row whose folder is renamed or deleted loses its element, so the dialog's
  // own focus restore has nothing to return to.
  const focusAfterClose = React.useRef<string | null>(null);
  const latestRows = React.useRef<FolderTreeRow[]>(rows);
  latestRows.current = rows;

  const activateRow = (index: number, key: string) => {
    const row = rows[index];
    if (!row) return;
    if (row.kind === "folder") {
      if (row.count > 0) toggleFolder(row.path);
    } else if (key === " ") {
      useConnectionSelectionStore.getState().toggle(row.connection.id);
    } else {
      actions.onConnect?.(row.connection);
    }
  };
  const roving = useRovingFocus({ itemCount: rows.length, onActivate: activateRow });

  const moveFocusTo = (index: number) => {
    flushSync(() => roving.setFocusedIndex(index));
    roving.focusItem(index);
  };

  const closeAutoFocus = (event: Event) => {
    const key = focusAfterClose.current;
    focusAfterClose.current = null;
    if (key === null) return;
    const index = latestRows.current.findIndex((row) => row.key === key);
    event.preventDefault();
    moveFocusTo(Math.max(index, 0));
  };

  const typeahead = useTypeahead();

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (selectionKey(e, shownIds())) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const index = Number((e.target as HTMLElement).dataset.rovingIndex);
    const row = rows[index];
    // A key on a row's own buttons is theirs: they have no index.
    if (!row) return;

    const match = typeahead(e, () => rows.map((other) => other.label), index);
    if (match !== null) {
      if (match !== -1) moveFocusTo(match);
      return;
    }

    if (e.key === "ArrowRight") {
      e.preventDefault();
      // A connection opens on its details, as a folder on what it holds; with a modifier, it is left to others.
      if (row.kind !== "folder") {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) useOpenRowsStore.getState().toggle(row.connection.id, true);
        return;
      }
      if (row.count === 0) return;
      if (row.open) moveFocusTo(index + 1);
      else toggleFolder(row.path);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.kind === "folder" && row.open && row.count > 0) {
        toggleFolder(row.path);
      } else if (row.kind !== "folder" && useOpenRowsStore.getState().open.has(row.connection.id)) {
        useOpenRowsStore.getState().toggle(row.connection.id, false);
      } else if (row.parentKey !== null) {
        moveFocusTo(rows.findIndex((other) => other.key === row.parentKey));
      }
    } else {
      roving.onKeyDown(e);
    }
  };

  const actions = useStableRowActions({ ...rowActions, onMove: (connection) => setMoving(connection) });
  const { onRowContextMenu, onRowKeyDown, onRowMenuButton, menuButtonOpenFor, menu: rowMenu } = useConnectionRowMenu(
    credentials,
    actions,
  );
  const connectRow = useLatestCallback((connection: Connection) => actions.onConnect?.(connection));
  // Rows picked as in the list; a range and Ctrl/Cmd+A take the rows in the order shown.
  const selected = useConnectionSelectionStore((s) => s.selected);
  const shownIds = () => rows.flatMap((row) => (row.kind === "connection" ? [row.connection.id] : []));
  const selectClick = useLatestCallback((connection: Connection, e: React.MouseEvent) =>
    selectionClick(
      e,
      connection.id,
      shownIds(),
    ),
  );
  const pressRow = useLatestCallback(
    (connection: Connection, e: React.PointerEvent<HTMLElement>) => {
      // A press on one of the row's own buttons is that button's, and one in its open details
      // selects their text.
      if ((e.target as HTMLElement).closest("button, dl")) return;
      drag.startPress(
        e,
        () => connection.name,
        (target) => onDropOnFolder(connection, target),
      );
    },
  );

  const folderMenu = useContextMenu();
  const [menuFolder, setMenuFolder] = React.useState<FolderTreeFolderRow | null>(null);
  const folderMenuItems = (row: FolderTreeFolderRow): ContextMenuItem[] => {
    const named = row.path !== NO_FOLDER;
    // What a tag's menu does for its hosts, for the folder's, subfolders included.
    // What the tree shows of it: no port forwards, and only what the search leaves.
    const inFolder = connectionsInFolder(shownShells, row.path);
    return [
      // First as its button, the one beside its Delete folder…, which ends the menu.
      ...(named
        ? [
            {
              label: "Rename folder…",
              icon: <Edit className="h-3.5 w-3.5" />,
              onClick: () => setRenaming(row.path),
            },
            { separator: true as const },
          ]
        : []),
      ...groupMenuItems(
        inFolder,
        (action) =>
          runGroupAction(action, {
            // "in no folder" for the section of connections with none.
            label: named ? row.path : "",
            connections: inFolder,
            folder: true,
          }),
        { testPrefix: "folder-menu" },
      ),
      { separator: true },
      {
        label: row.open ? "Collapse" : "Expand",
        icon: row.open ? <Folder className="h-3.5 w-3.5" /> : <FolderOpen className="h-3.5 w-3.5" />,
        disabled: row.count === 0,
        onClick: () => toggleFolder(row.path),
      },
      ...(named
        ? [
            { separator: true as const },
            {
              label: "Delete folder…",
              icon: <Trash2 className="h-3.5 w-3.5" />,
              destructive: true,
              onClick: () => setDeleting(row.path),
            },
          ]
        : []),
    ];
  };

  // Not for the empty "No folder": nothing in its menu could be chosen.
  const openFolderMenu = (row: FolderTreeFolderRow, open: () => void) => {
    if (folderMenuItems(row).every((item) => item.separator || item.disabled)) return;
    setMenuFolder(row);
    open();
  };

  const toggleRow = useLatestCallback((row: FolderTreeFolderRow) => {
    if (row.count > 0) toggleFolder(row.path);
  });
  const onFolderContextMenu = useLatestCallback(
    (row: FolderTreeFolderRow, e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      openFolderMenu(row, () => folderMenu.open(e));
    },
  );
  const onFolderKeyDown = useLatestCallback(
    (row: FolderTreeFolderRow, e: React.KeyboardEvent<HTMLElement>) => {
      if (isContextMenuKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        const element = e.currentTarget;
        openFolderMenu(row, () => folderMenu.openAt(element));
        return;
      }
      // As its menu's Rename folder… and Delete folder…, which "No folder" has not.
      if (row.path === NO_FOLDER || e.target !== e.currentTarget) return;
      const open =
        e.key === "F2"
          ? setRenaming
          : isDeleteKey(e)
            ? setDeleting
            : null;
      if (!open) return;
      e.preventDefault();
      e.stopPropagation();
      open(row.path);
    },
  );

  const moveTo = async (connection: Connection, path: string | null) => {
    setMoveError(null);
    await moveConnectionToFolder(connection.id, path);
    // Show the folder it landed in, and the connection with it.
    changeCollapsed((current) => collapsedWithRevealed(current, path));
  };

  const itemSize = useSettingsStore((s) => s.settings.item_size);
  const drag = usePointerDrag<string>(dropFolderAt);

  const onDropOnFolder = (connection: Connection, target: string) => {
    const path = target === NO_FOLDER ? null : target;
    if (path === (connection.folder ?? null)) return;
    void moveTo(connection, path).catch((err: unknown) =>
      setMoveError(`Could not move ${connection.name}: ${errorMessage(err)}`),
    );
  };

  // Apart from the drag label, which redraws on every pointer move: the rows
  // change only with the drop target, not with each move.
  const dropTarget = drag.chip?.target ?? null;
  const shownRows = useFirstScreen(rows, roving.focusedIndex + 1);
  const rowElements = React.useMemo(
    () =>
      shownRows.map((row, index) =>
        row.kind === "folder" ? (
          <FolderRow
            key={row.key}
            {...roving.getItemProps(index)}
            row={row}
            isDropTarget={dropTarget === row.path}
            onToggle={toggleRow}
            onRename={setRenaming}
            onDelete={setDeleting}
            onRowContextMenu={onFolderContextMenu}
            onRowKeyDown={onFolderKeyDown}
          />
        ) : (
          <ConnectionRow
            key={row.key}
            {...roving.getItemProps(index)}
            onRowContextMenu={onRowContextMenu}
            onRowKeyDown={onRowKeyDown}
            onRowMenuButton={onRowMenuButton}
            menuOpen={menuButtonOpenFor === row.connection.id}
            role="treeitem"
            aria-level={row.level}
            aria-posinset={row.posInSet}
            aria-setsize={row.setSize}
            data-drop-folder={row.connection.folder ?? NO_FOLDER}
            className="rounded-md"
            style={indent(row.level)}
            conn={row.connection}
            credentials={credentials}
            actions={actions}
            actionTabIndex={-1}
            onActivate={connectRow}
            onRowPointerDown={pressRow}
            selected={selected.has(row.connection.id)}
            onSelectClick={selectClick}
          />
        ),
      ),
    [
      shownRows,
      roving.getItemProps,
      dropTarget,
      menuButtonOpenFor,
      credentials,
      actions,
      toggleRow,
      onFolderContextMenu,
      onFolderKeyDown,
      onRowContextMenu,
      onRowKeyDown,
      onRowMenuButton,
      connectRow,
      pressRow,
      selected,
      selectClick,
    ],
  );

  if (shells.length === 0) {
    // Port forwards alone: they are listed in Port forwards, not in folders.
    return connections.length > 0 ? (
      <EmptyState
        icon={Server}
        title="No shell connections"
        hint="Port forwards are not filed in folders: they are in the Port forwards view."
      />
    ) : (
      <EmptyState icon={Server} title="No connections yet" hint="Create your first SSH connection, or import those you already have" />
    );
  }

  const deletingContents =
    deleting !== null ? describeFolderContents(folderContents(connections, deleting)) : "";
  const deletingParent = deleting !== null ? folderParent(deleting) : null;

  return (
    <>
      {moveError && (
        <ErrorBanner message={moveError} className="mb-2" testId="folder-move-error" />
      )}
      {rows.length === 0 ? (
        <EmptyState
          icon={Server}
          title="No matching connections"
          hint={type === "all" && tag === null ? "Try another search" : "Try another search or filter"}
        />
      ) : (
        <div
            // New rows for another size, as in ConnectionList.
            key={itemSize}
            role="tree"
            aria-label="Connections by folder"
            data-testid="folder-tree"
            // Indented rows, so no line between them.
            className={cn(LIST_BOX, "divide-y-0 p-1 select-none")}
            onKeyDown={onTreeKeyDown}
          >
            {rowElements}
          </div>
      )}
      {drag.chip && <DragChip chip={drag.chip} testId="folder-drag-chip" />}
      {rowMenu}
      {folderMenu.state && menuFolder && (
        <ContextMenu
          position={folderMenu.state}
          onClose={() => {
            folderMenu.close();
            setMenuFolder(null);
          }}
          ariaLabel={`Actions for ${menuFolder.label}`}
          items={folderMenuItems(menuFolder)}
        />
      )}
      {moving && (
        <SingleFieldDialog
          key={moving.id}
          idPrefix="folder-move"
          title="Move to folder"
          description={`Choose a folder for ${moving.name}, or leave it empty for no folder.`}
          label="Folder"
          submitLabel="Move"
          required={false}
          initial={moving.folder ?? ""}
          renderInput={(props) => <FolderPicker {...props} folders={knownFolders} />}
          onSubmit={async (text) => {
            const parsed = parseFolderPath(text);
            if (parsed.error !== undefined) throw new Error(parsed.error);
            focusAfterClose.current = connectionRowKey(moving.id);
            await moveTo(moving, parsed.path);
          }}
          onClose={() => setMoving(null)}
          onCloseAutoFocus={closeAutoFocus}
        />
      )}
      {renaming !== null && (
        <SingleFieldDialog
          key={renaming}
          idPrefix="folder-rename"
          title="Rename folder"
          description={`Everything in ${renaming} and its subfolders moves with it. Use / to put it inside another folder.`}
          label="Path"
          submitLabel="Rename"
          initial={renaming}
          preview={(text) => {
            const { path } = parseFolderPath(text);
            return path && path !== renaming && knownFolders.includes(path)
              ? `${path} already exists: the two folders merge.`
              : null;
          }}
          onSubmit={async (text) => {
            const why = folderRenameError(renaming, text, connections);
            if (why) throw new Error(why);
            const to = parseFolderPath(text).path ?? renaming;
            if (to !== renaming) {
              const merges = knownFolders.includes(to);
              await renameFolder(renaming, to);
              setMoveError(null);
              changeCollapsed((current) => collapsedAfterRename(current, renaming, to, merges));
            }
            focusAfterClose.current = folderRowKey(to);
          }}
          onClose={() => setRenaming(null)}
          onCloseAutoFocus={closeAutoFocus}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete folder?"
        description={
          <>
            Delete <strong className="break-words">{deleting}</strong> and its subfolders? This{" "}
            {deletingParent ? "moves" : "takes"}{" "}
            <span data-testid="folder-delete-contents">{deletingContents}</span>{" "}
            {deletingParent ? (
              <>
                to <strong className="break-words">{deletingParent}</strong>.
              </>
            ) : (
              "out of any folder."
            )}{" "}
            No connection is deleted.
          </>
        }
        confirmLabel="Delete"
        variant="destructive"
        testId="folder-delete-dialog"
        onConfirm={async () => {
          if (deleting === null) return;
          await deleteFolder(deleting);
          setMoveError(null);
          changeCollapsed((current) => collapsedAfterDelete(current, deleting));
          focusAfterClose.current = folderRowKey(deletingParent ?? NO_FOLDER);
        }}
        onCloseAutoFocus={closeAutoFocus}
      />
    </>
  );
});
