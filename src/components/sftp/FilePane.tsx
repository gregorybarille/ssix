import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowDown,
  ArrowUp,
  CornerLeftUp,
  File,
  FileSymlink,
  Folder,
  FolderPlus,
  FolderSymlink,
  KeyRound,
  Link,
  Pencil,
  RefreshCw,
  SquarePen,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { ErrorBanner } from "../ui/error-banner";
import { Input } from "../ui/input";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "../ContextMenu";
import { DragChip } from "../ui/drag-chip";
import { useFileDrag } from "./useFileDrag";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { useRovingFocus, type RovingFocusItemProps } from "@/hooks/useRovingFocus";
import { useTypeahead } from "@/hooks/useTypeahead";
import {
  formatModeOctal,
  formatModeSymbolic,
  formatModified,
  formatSize,
  mayOpenAsFolder,
  opensAsFolder,
} from "@/lib/sftp";
import { cn } from "@/lib/utils";
import { useSftpStore, type PaneSide, type SelectMode } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

function entryIcon(entry: FileEntry): LucideIcon {
  if (entry.kind === "dir") return Folder;
  if (entry.kind === "symlink") {
    if (entry.target_is_dir === null) return Link;
    return entry.target_is_dir ? FolderSymlink : FileSymlink;
  }
  return File;
}

function editable(entry: FileEntry): boolean {
  return entry.kind === "file" || (entry.kind === "symlink" && entry.target_is_dir !== true);
}

type RowHandlers = Pick<FileRowProps, "onRowClick" | "onOpen" | "onPress" | "onMenu" | "onRowKeyDown">;

/**
 * The rows, memoized apart from the pane: a drag label following the pointer
 * redraws the pane on every move, and must not walk thousands of rows each time.
 */
const FileRows = memo(function FileRows({
  entries,
  selectedPaths,
  getItemProps,
  ...handlers
}: RowHandlers & {
  entries: FileEntry[];
  selectedPaths: Set<string>;
  getItemProps: (index: number) => RovingFocusItemProps;
}) {
  return entries.map((entry, index) => (
    <FileRow
      key={entry.path}
      {...getItemProps(index)}
      entry={entry}
      selected={selectedPaths.has(entry.path)}
      {...handlers}
    />
  ));
});

function chmodAllowed(entry: FileEntry): boolean {
  return entry.kind !== "symlink" && entry.mode !== null;
}

interface FileRowProps extends RovingFocusItemProps {
  entry: FileEntry;
  selected: boolean;
  onRowClick: (event: MouseEvent, entry: FileEntry) => void;
  onOpen: (entry: FileEntry) => void;
  onPress: (event: PointerEvent, entry: FileEntry) => void;
  onMenu: (event: MouseEvent, entry: FileEntry) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, entry: FileEntry) => void;
}

// Memoized: with thousands of rows, a selection or focus move redraws only
// the rows it changes. Every handler keeps its identity across renders.
const FileRow = memo(function FileRow({
  entry,
  selected,
  onRowClick,
  onOpen,
  onPress,
  onMenu,
  onRowKeyDown,
  ...itemProps
}: FileRowProps) {
  const Icon = entryIcon(entry);
  return (
    <div
      {...itemProps}
      role="listitem"
      aria-label={entry.name}
      aria-current={selected || undefined}
      className={cn(
        "flex cursor-default select-none items-center gap-2 rounded px-2 py-1 text-xs",
        "[content-visibility:auto] [contain-intrinsic-size:auto_26px]",
        // No hover while the keys are used: a row that comes to sit under a
        // pointer at rest would look selected (see `onListKeyDownCapture`).
        "group-not-data-keys/list:hover:bg-accent/50",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected && "bg-accent",
      )}
      data-testid="file-row"
      data-name={entry.name}
      data-kind={entry.kind}
      data-mode={formatModeOctal(entry.mode)}
      data-drop-dir={opensAsFolder(entry) ? entry.path : undefined}
      onClick={(e) => onRowClick(e, entry)}
      onDoubleClick={() => onOpen(entry)}
      onPointerDown={(e) => onPress(e, entry)}
      onContextMenu={(e) => onMenu(e, entry)}
      onKeyDown={(e) => onRowKeyDown(e, entry)}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" title={entry.name}>
        {entry.name}
      </span>
      <span className="hidden font-mono text-muted-foreground-soft xl:inline">
        {formatModeSymbolic(entry.mode)}
      </span>
      <span className="hidden whitespace-nowrap text-muted-foreground-soft lg:inline">
        {formatModified(entry.modified)}
      </span>
      <span className="w-16 shrink-0 text-right text-muted-foreground">
        {entry.kind === "file" && entry.size !== null ? formatSize(entry.size) : ""}
      </span>
    </div>
  );
});

interface ToolButtonProps {
  label: string;
  icon: LucideIcon;
  testId: string;
  disabled?: boolean;
  destructive?: boolean;
  onClick: () => void;
}

function ToolButton({ label, icon: Icon, testId, disabled, destructive, onClick }: ToolButtonProps) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-7 w-7 shrink-0", destructive && "text-destructive hover:text-destructive")}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid={testId}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );
}

interface PathFieldProps {
  side: PaneSide;
  title: string;
  path: string;
  /** Why the last folder did not load: the field then shows the folder still listed. */
  error: string | null;
  disabled: boolean;
  onGo: (path: string) => void;
}

/** The folder typed into a pane. Its draft lives here, so typing leaves the rows alone. */
function PathField({ side, title, path, error, disabled, onGo }: PathFieldProps) {
  const [draft, setDraft] = useState(path);
  // Whether the last listing was the path typed here: only its failure resets the draft.
  const typed = useRef(false);
  useEffect(() => {
    typed.current = false;
    setDraft(path);
  }, [path]);
  useEffect(() => {
    if (error && typed.current) {
      typed.current = false;
      setDraft(path);
    }
  }, [error, path]);
  return (
    <Input
      value={draft}
      disabled={disabled}
      className="h-7 min-w-0 flex-1 font-mono text-xs"
      aria-label={`Folder on ${title}`}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        // A folder's name can end with a space, so only the start is trimmed:
        // no full path begins with one, and a pasted path often does.
        if (e.key === "Enter" && draft.trim()) {
          typed.current = true;
          onGo(draft.trimStart());
        }
      }}
      data-testid={`files-path-${side}`}
    />
  );
}

interface FilePaneProps {
  side: PaneSide;
  title: string;
  /** Shown instead of the rows while the pane has nothing to list. */
  placeholder?: React.ReactNode;
}

/** One side of the Files view: a folder's rows, and what can be done with them. */
export function FilePane({ side, title, placeholder }: FilePaneProps) {
  const {
    pane,
    otherPath,
    connected,
    editBusy,
    navigate,
    refresh,
    select,
    setDialog,
    transfer,
    openEdit,
  } = useSftpStore(
    useShallow((s) => ({
      pane: s[side],
      otherPath: s[side === "local" ? "remote" : "local"].path,
      connected: s.sessionId !== null,
      editBusy: s.edit !== null || s.editOpening,
      navigate: s.navigate,
      refresh: s.refresh,
      select: s.select,
      setDialog: s.setDialog,
      transfer: s.transfer,
      openEdit: s.openEdit,
    })),
  );
  const { entries, path, parent, selected, loading, error, omitted, truncated } = pane;
  const isRemote = side === "remote";
  const usable = !isRemote || connected;
  const copyVerb = isRemote ? "Download" : "Upload";
  const CopyIcon = isRemote ? ArrowDown : ArrowUp;

  const selectedPaths = useMemo(() => new Set(selected), [selected]);
  const chosen = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.path)),
    [entries, selectedPaths],
  );
  const single = chosen.length === 1 ? chosen[0] : null;
  const canCopy = connected && otherPath !== "" && chosen.length > 0;

  const openEntry = (entry: FileEntry) => {
    if (mayOpenAsFolder(entry)) void navigate(side, entry.path);
  };

  // Keyboard use. A folder opened from the keyboard takes the focus to its
  // first row once listed (or, going up, to the folder left), since the row
  // that had it is gone. The selection follows a keyboard move, and the row
  // the list is entered on is selected when nothing else is.
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfterLoad = useRef<{ from: string; target: string | null } | null>(null);
  const keyMove = useRef<{ extend: boolean } | null>(null);
  const pointerFocus = useRef(false);
  const typeahead = useTypeahead();

  const openFromKeyboard = (dir: string, target: string | null) => {
    focusAfterLoad.current = { from: path, target };
    void navigate(side, dir);
  };
  const roving = useRovingFocus({
    itemCount: entries.length,
    onActivate: (index) => {
      const entry = entries[index];
      if (!entry) return;
      if (mayOpenAsFolder(entry)) openFromKeyboard(entry.path, null);
      else select(side, entry.path, "replace");
    },
  });
  const { setFocusedIndex, focusItem } = roving;
  // A move onto the row already focused gives no focus event: forget it then,
  // or the next time the list is entered would take it for this one.
  const forgetKeyMove = () => queueMicrotask(() => (keyMove.current = null));
  const moveFocusTo = (index: number, extend = false) => {
    keyMove.current = { extend };
    setFocusedIndex(index);
    queueMicrotask(() => focusItem(index));
    forgetKeyMove();
  };

  // A new folder is entered on its first row.
  useEffect(() => setFocusedIndex(0), [path, setFocusedIndex]);
  useEffect(() => {
    const wanted = focusAfterLoad.current;
    if (!wanted || loading) return;
    focusAfterLoad.current = null;
    if (path === wanted.from) return;
    // Taken elsewhere (the path field, a button) while it loaded: leave it there.
    const active = document.activeElement;
    if (active && active !== document.body && !listRef.current?.contains(active)) return;
    if (entries.length === 0) {
      listRef.current?.focus();
      return;
    }
    const index = wanted.target ? entries.findIndex((e) => e.path === wanted.target) : 0;
    // A frame later: WebKit can leave a content-visibility row that is focused
    // before it was ever painted unpainted once the focus moves on.
    requestAnimationFrame(() => moveFocusTo(Math.max(index, 0)));
  }, [path, loading, entries]);

  const onListFocus = (event: FocusEvent<HTMLDivElement>) => {
    const byPointer = pointerFocus.current;
    pointerFocus.current = false;
    const move = keyMove.current;
    keyMove.current = null;
    const entry = entries[Number((event.target as HTMLElement).dataset.rovingIndex)];
    if (!entry || byPointer) return;
    if (move) {
      select(side, entry.path, move.extend ? "range" : "replace");
    } else if (
      !listRef.current?.contains(event.relatedTarget as Node | null) &&
      useSftpStore.getState()[side].selected.length === 0
    ) {
      select(side, entry.path, "replace");
    }
  };
  const onListPointerDown = () => {
    // The focus a press gives comes in the same task; a click selects by itself.
    pointerFocus.current = true;
    setTimeout(() => (pointerFocus.current = false), 0);
  };
  // Heard before the row's own keys, so a space can belong to a name being typed.
  const onListKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    // Set on the element itself, so no row redraws for it; a pointer move clears it.
    event.currentTarget.dataset.keys = "";
    const index = Number((event.target as HTMLElement).dataset.rovingIndex);
    if (entries[index] === undefined) return;
    const match = typeahead(event, () => entries.map((e) => e.name), index);
    if (match === null) return;
    event.stopPropagation();
    if (match !== -1) moveFocusTo(match);
  };
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = Number((event.target as HTMLElement).dataset.rovingIndex);
    const onRow = entries[index] !== undefined;
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (event.key === "Backspace" && parent && !modified && !event.shiftKey) {
      event.preventDefault();
      openFromKeyboard(parent, path);
      return;
    }
    // With Ctrl (or Cmd) held, a move leaves the selection as it is, for Space to add to.
    const moves = ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key);
    // Stretching stops at the ends rather than wrap round to the other.
    const atEnd =
      (event.key === "ArrowDown" && index === entries.length - 1) ||
      (event.key === "ArrowUp" && index === 0);
    if (onRow && event.shiftKey && atEnd) {
      event.preventDefault();
      return;
    }
    if (onRow && moves && !event.ctrlKey && !event.metaKey) {
      keyMove.current = { extend: event.shiftKey };
    }
    roving.onKeyDown(event);
    forgetKeyMove();
  };

  const drag = useFileDrag(side, (paths, dir) => {
    void transfer(
      side,
      paths.map((p) => ({ path: p })),
      dir,
    );
  });
  // Dragging a row that is part of the selection takes the selection along.
  const dragPaths = (entry: FileEntry) => {
    const { selected: current } = useSftpStore.getState()[side];
    return current.includes(entry.path) ? current : [entry.path];
  };

  const ctx = useContextMenu();
  const [ctxEntry, setCtxEntry] = useState<FileEntry | null>(null);
  const openMenuFor = (entry: FileEntry) => {
    if (!selectedPaths.has(entry.path)) select(side, entry.path, "replace");
    setCtxEntry(entry);
  };
  /** The rows an action from this entry's menu applies to. */
  const menuTargets = (entry: FileEntry) =>
    selectedPaths.has(entry.path) ? chosen : [entry];
  const buildItems = (entry: FileEntry): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (mayOpenAsFolder(entry)) {
      items.push({
        label: "Open",
        icon: <Folder className="h-3.5 w-3.5" />,
        onClick: () => openEntry(entry),
      });
    }
    items.push({
      label: copyVerb,
      icon: <CopyIcon className="h-3.5 w-3.5" />,
      disabled: !connected || otherPath === "",
      onClick: () => void transfer(side, menuTargets(entry)),
    });
    if (isRemote && editable(entry)) {
      items.push({
        label: "Edit",
        icon: <SquarePen className="h-3.5 w-3.5" />,
        disabled: !usable || editBusy,
        onClick: () => void openEdit(entry),
      });
    }
    items.push({
      label: "Rename",
      icon: <Pencil className="h-3.5 w-3.5" />,
      disabled: !usable,
      onClick: () => setDialog({ kind: "rename", side, entry }),
    });
    items.push({
      label: "Permissions",
      icon: <KeyRound className="h-3.5 w-3.5" />,
      disabled: !usable || !chmodAllowed(entry),
      onClick: () => setDialog({ kind: "chmod", side, entry }),
    });
    items.push({ separator: true });
    items.push({
      label: "Delete",
      icon: <Trash2 className="h-3.5 w-3.5" />,
      destructive: true,
      disabled: !usable,
      onClick: () => setDialog({ kind: "delete", side, entries: menuTargets(entry) }),
    });
    return items;
  };

  const onRowClick = useLatestCallback((event: MouseEvent, entry: FileEntry) => {
    const mode: SelectMode = event.shiftKey
      ? "range"
      : event.metaKey || event.ctrlKey
        ? "toggle"
        : "replace";
    select(side, entry.path, mode);
  });
  const openRow = useLatestCallback(openEntry);
  const pressRow = useLatestCallback((event: PointerEvent, entry: FileEntry) =>
    drag.startPress(
      event,
      () => dragPaths(entry),
      () => {
        const count = dragPaths(entry).length;
        return count === 1 ? entry.name : `${count} items`;
      },
    ),
  );
  const menuRow = useLatestCallback((event: MouseEvent, entry: FileEntry) => {
    openMenuFor(entry);
    ctx.open(event);
  });
  const onRowKeyDown = useLatestCallback(
    (event: KeyboardEvent<HTMLDivElement>, entry: FileEntry) => {
      if (isContextMenuKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        openMenuFor(entry);
        ctx.openAt(event.currentTarget);
      } else if (event.key === " ") {
        // Enter opens; Space picks, without leaving the folder.
        event.preventDefault();
        event.stopPropagation();
        select(side, entry.path, "toggle");
      }
    },
  );

  return (
    <section
      className="flex min-h-0 min-w-0 flex-col rounded-md border border-border"
      aria-label={title}
      data-testid={`files-pane-${side}`}
      data-path={path}
      data-drop-side={side}
    >
      <header className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <h2 className="max-w-32 shrink-0 truncate pl-1 pr-2 text-xs font-semibold" title={title}>
          {title}
        </h2>
        <ToolButton
          label="Parent folder"
          icon={CornerLeftUp}
          testId={`files-up-${side}`}
          disabled={!usable || !parent}
          onClick={() => parent && void navigate(side, parent)}
        />
        <PathField
          side={side}
          title={title}
          path={path}
          error={error}
          disabled={!usable}
          onGo={(typed) => void navigate(side, typed)}
        />
        <ToolButton
          label="Refresh"
          icon={RefreshCw}
          testId={`files-refresh-${side}`}
          disabled={!usable || !path}
          onClick={() => void refresh(side)}
        />
      </header>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={!canCopy}
          onClick={() => void transfer(side, chosen)}
          data-testid={`files-transfer-${side}`}
        >
          <CopyIcon className="h-3.5 w-3.5" aria-hidden="true" />
          {copyVerb}
        </Button>
        {isRemote && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={!usable || !single || !editable(single) || editBusy}
            onClick={() => single && void openEdit(single)}
            data-testid="files-edit"
          >
            <SquarePen className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </Button>
        )}
        <div className="flex-1" />
        <ToolButton
          label="New folder"
          icon={FolderPlus}
          testId={`files-mkdir-${side}`}
          disabled={!usable || !path}
          onClick={() => setDialog({ kind: "mkdir", side, dir: path })}
        />
        <ToolButton
          label="Rename"
          icon={Pencil}
          testId={`files-rename-${side}`}
          disabled={!usable || !single}
          onClick={() => single && setDialog({ kind: "rename", side, entry: single })}
        />
        <ToolButton
          label="Permissions"
          icon={KeyRound}
          testId={`files-chmod-${side}`}
          disabled={!usable || !single || !chmodAllowed(single)}
          onClick={() => single && setDialog({ kind: "chmod", side, entry: single })}
        />
        <ToolButton
          label="Delete"
          icon={Trash2}
          testId={`files-delete-${side}`}
          destructive
          disabled={!usable || chosen.length === 0}
          onClick={() => setDialog({ kind: "delete", side, entries: chosen })}
        />
      </div>
      {error && (
        <ErrorBanner
          className="m-2"
          message={error}
          onRetry={() => void refresh(side)}
          testId={`files-error-${side}`}
        />
      )}
      {!usable ? (
        <div className="flex-1 overflow-y-auto">{placeholder}</div>
      ) : (
        <div
          className="group/list min-h-0 flex-1 overflow-y-auto p-1"
          role="list"
          aria-label={`Files on ${title}`}
          aria-busy={loading}
          ref={listRef}
          tabIndex={-1}
          onKeyDownCapture={onListKeyDownCapture}
          onKeyDown={onListKeyDown}
          onFocus={onListFocus}
          onPointerDownCapture={onListPointerDown}
          onPointerMove={(e) => delete e.currentTarget.dataset.keys}
          data-testid={`files-list-${side}`}
        >
          <FileRows
            entries={entries}
            selectedPaths={selectedPaths}
            getItemProps={roving.getItemProps}
            onRowClick={onRowClick}
            onOpen={openRow}
            onPress={pressRow}
            onMenu={menuRow}
            onRowKeyDown={onRowKeyDown}
          />
          {entries.length === 0 && !loading && !error && (
            <p className="p-3 text-center text-xs text-muted-foreground" data-testid={`files-empty-${side}`}>
              This folder is empty.
            </p>
          )}
        </div>
      )}
      <footer
        className="flex flex-wrap gap-x-3 border-t border-border px-3 py-1 text-xs text-muted-foreground-soft"
        data-testid={`files-footer-${side}`}
      >
        <span>
          {entries.length} {entries.length === 1 ? "item" : "items"}
          {chosen.length > 0 && `, ${chosen.length} selected`}
        </span>
        {truncated && <span>Only the first {entries.length} are shown.</span>}
        {omitted > 0 && <span>{omitted} with names that cannot be shown safely are left out.</span>}
      </footer>
      {ctx.state && ctxEntry && (
        <ContextMenu
          position={ctx.state}
          onClose={() => {
            ctx.close();
            setCtxEntry(null);
          }}
          ariaLabel={`Actions for ${ctxEntry.name}`}
          items={buildItems(ctxEntry)}
        />
      )}
      {drag.chip && <DragChip chip={drag.chip} testId="files-drag-chip" />}
    </section>
  );
}
