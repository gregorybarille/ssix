import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowDown,
  ArrowUp,
  FolderUp,
  Sigma,
  CornerLeftUp,
  Eye,
  EyeOff,
  File,
  FilePlus,
  FileSymlink,
  Folder,
  FolderPlus,
  FolderSymlink,
  ShieldCheck,
  Link,
  Laptop,
  TextCursorInput,
  RefreshCw,
  SquarePen,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { ErrorBanner } from "../ui/error-banner";
import { Input } from "../ui/input";
import { isDeleteKey } from "@/components/common/ItemMenu";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { DragChip } from "../ui/drag-chip";
import { useBandSelect } from "./useBandSelect";
import { ROW_REM, useRowWindow } from "./useRowWindow";
import { useFileDrag } from "./useFileDrag";
import { RowField, type RowFieldKind } from "./RowField";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { useRovingFocus, type RovingFocusItemProps } from "@/hooks/useRovingFocus";
import { useTypeahead } from "@/hooks/useTypeahead";
import {
  formatModeOctal,
  formatModeSymbolic,
  formatModified,
  MODIFIED_WIDTH,
  formatSize,
  mayOpenAsFolder,
  opensAsFolder,
} from "@/lib/sftp";
import { errorMessage } from "@/lib/errors";
import { pickPaths } from "@/lib/dialog";
import { log as appLog } from "@/lib/log";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store/useSettingsStore";
import {
  paneSettings,
  useSftpStore,
  visibleEntries,
  type PaneSide,
  type SelectMode,
} from "@/store/useSftpStore";
import type { FileEntry, FilesSort, FolderSize } from "@/types";

function entryIcon(entry: FileEntry): LucideIcon {
  if (entry.kind === "dir") return Folder;
  if (entry.kind === "symlink") {
    if (entry.target_is_dir === null) return Link;
    return entry.target_is_dir ? FolderSymlink : FileSymlink;
  }
  return File;
}

/** The keys file managers in the Norton Commander line use; Delete as well as F8. */
const COMMANDER_KEYS: Record<string, "rename" | "copy" | "mkdir" | "delete" | undefined> = {
  F2: "rename",
  F5: "copy",
  F7: "mkdir",
  F8: "delete",
  Delete: "delete",
};

/** Whether a press is on what drags a file: a row's icon or name. Anywhere else it starts a rectangle. */
const onDragHandle = (event: PointerEvent) => (event.target as Element).closest("[data-drag-handle]") !== null;

function editable(entry: FileEntry): boolean {
  return entry.kind === "file" || (entry.kind === "symlink" && entry.target_is_dir !== true);
}

type RowHandlers = Pick<FileRowProps, "onRowClick" | "onOpen" | "onPress" | "onMenu" | "onRowKeyDown" | "focusRow">;

/**
 * The rows, memoized apart from the pane: a drag label following the pointer
 * redraws the pane on every move, and must not walk thousands of rows each time.
 */
const FileRows = memo(function FileRows({
  side,
  entries,
  selectedPaths,
  sizes,
  showSize,
  editing,
  getItemProps,
  focusedIndex,
  listRef,
  ...handlers
}: RowHandlers & {
  side: PaneSide;
  entries: FileEntry[];
  selectedPaths: Set<string>;
  sizes: Record<string, FolderSize | null>;
  showSize: boolean;
  /** The row whose name or mode is being changed in place, if any. */
  editing: { path: string; kind: RowFieldKind } | null;
  getItemProps: (index: number) => RovingFocusItemProps;
  focusedIndex: number;
  listRef: RefObject<HTMLElement | null>;
}) {
  const [from, to] = useRowWindow(listRef, entries.length);
  const row = (index: number) => {
    const entry = entries[index];
    return (
      <FileRow
        key={entry.path}
        {...getItemProps(index)}
        {...(to - from < entries.length && { "aria-setsize": entries.length, "aria-posinset": index + 1 })}
        side={side}
        entry={entry}
        selected={selectedPaths.has(entry.path)}
        folderSize={sizes[entry.path]}
        showSize={showSize}
        editing={editing?.path === entry.path ? editing.kind : undefined}
        {...handlers}
      />
    );
  };
  // Out of the window too: the row the keys are on, and one being changed in place.
  const held = listRef.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.name : undefined;
  const kept = [held === undefined ? -1 : entries.findIndex((entry) => entry.name === held), focusedIndex, editing ? entries.findIndex((entry) => entry.path === editing.path) : -1];
  const indexes = new Set(kept.filter((index) => index >= 0 && index < entries.length));
  for (let index = from; index < to; index++) indexes.add(index);
  const drawn: React.ReactNode[] = [];
  let next = 0;
  // The rows left out take their height, and say which they are (`useBandSelect`).
  const gap = (until: number) => {
    if (until > next) {
      drawn.push(
        <div key={`gap-${next}`} aria-hidden="true" data-gap-from={next} style={{ height: `${(until - next) * ROW_REM}rem` }} />,
      );
    }
  };
  for (const index of [...indexes].sort((a, b) => a - b)) {
    gap(index);
    drawn.push(row(index));
    next = index + 1;
  }
  gap(entries.length);
  // As high as the folder while the rows are swapped: WebKit would clamp the scroll to what is left.
  return (
    <div role="presentation" style={{ minHeight: `${entries.length * ROW_REM}rem` }}>
      {drawn}
    </div>
  );
});

/** A file's size, or a folder's once added up: "…" while counting, "+" when some of it could not be read. */
function sizeText(entry: FileEntry, folderSize: FolderSize | null | undefined): string {
  if (entry.kind === "file" && entry.size !== null) return formatSize(entry.size);
  if (folderSize === null) return "…";
  if (folderSize === undefined) return "";
  return `${formatSize(folderSize.bytes)}${folderSize.unreadable > 0 ? "+" : ""}`;
}

function chmodAllowed(entry: FileEntry): boolean {
  return entry.kind !== "symlink" && entry.mode !== null;
}

interface FileRowProps extends RovingFocusItemProps {
  side: PaneSide;
  entry: FileEntry;
  /** Its name or its mode, shown as a field to change in place. */
  editing?: RowFieldKind;
  selected: boolean;
  /** Added up on request; null while counting. */
  folderSize: FolderSize | null | undefined;
  showSize: boolean;
  onRowClick: (event: MouseEvent, entry: FileEntry) => void;
  onOpen: (entry: FileEntry) => void;
  onPress: (event: PointerEvent, entry: FileEntry) => void;
  onMenu: (event: MouseEvent, entry: FileEntry) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, entry: FileEntry) => void;
  focusRow: (name: string) => boolean;
}

// Memoized: with thousands of rows, a selection or focus move redraws only
// the rows it changes. Every handler keeps its identity across renders.
const FileRow = memo(function FileRow({
  side,
  entry,
  editing,
  selected,
  folderSize,
  showSize,
  onRowClick,
  onOpen,
  onPress,
  onMenu,
  onRowKeyDown,
  focusRow,
  ...itemProps
}: FileRowProps) {
  const Icon = entryIcon(entry);
  const folder = opensAsFolder(entry);
  return (
    <div
      {...itemProps}
      role="listitem"
      aria-label={entry.name}
      aria-current={selected || undefined}
      className={cn(
        // `min-h-6`: as high as a rename or mode field in it (`RowField`), whatever the font's line.
        "flex min-h-6 cursor-default select-none items-center gap-2 rounded px-2 py-1 text-xs",
        "[content-visibility:auto] [contain-intrinsic-size:auto_1rem]",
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
      {/* The icon and the name drag the file; a press anywhere else in the row starts a rectangle. */}
      <Icon
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          folder ? "fill-foreground/25 text-foreground" : "text-muted-foreground",
        )}
        aria-hidden="true"
        data-drag-handle
      />
      {editing === "rename" ? (
        <RowField kind="rename" side={side} entry={entry} focusRow={focusRow} />
      ) : (
        <span className={cn("min-w-0 flex-1 truncate", folder && "font-semibold")} title={entry.name}>
          <span data-drag-handle>{entry.name}</span>
        </span>
      )}
      {editing === "chmod" ? (
        // Shown however narrow the pane, where the mode would be.
        <span className="flex shrink-0">
          <RowField kind="chmod" side={side} entry={entry} focusRow={focusRow} />
        </span>
      ) : (
        <span className={cn(PERMISSIONS_COLUMN, "font-mono text-muted-foreground-soft")} data-testid="file-mode">
          {formatModeSymbolic(entry.mode)}
        </span>
      )}
      <span
        className={cn(MODIFIED_COLUMN, "whitespace-nowrap tabular-nums text-muted-foreground-soft")}
        style={{ width: MODIFIED_WIDTH }}
        data-testid="file-modified"
      >
        {formatModified(entry.modified)}
      </span>
      {showSize && (
        <span
          className={cn(SIZE_COLUMN, "whitespace-nowrap text-right tabular-nums text-muted-foreground")}
          title={
            folderSize
              ? `${folderSize.files} ${folderSize.files === 1 ? "file" : "files"}${
                  folderSize.unreadable > 0
                    ? `; ${folderSize.unreadable} could not be read, so it holds more`
                    : ""
                }`
              : undefined
          }
          data-testid="file-size"
        >
          {sizeText(entry, folderSize)}
        </span>
      )}
    </div>
  );
});

interface ToolButtonProps {
  label: string;
  icon: LucideIcon;
  testId: string;
  disabled?: boolean;
  destructive?: boolean;
  pressed?: boolean;
  onClick: () => void;
}

/** Show or hide the Local pane; a keyboard user lands on the button that undoes it. */
function setLocalShown(shown: boolean) {
  const from = shown ? "files-show-local" : "files-hide-local";
  const to = shown ? "files-hide-local" : "files-show-local";
  const hadFocus = document.activeElement?.getAttribute("data-testid") === from;
  flushSync(() => useSftpStore.getState().setRemoteOnly(!shown));
  if (hadFocus) document.querySelector<HTMLElement>(`[data-testid="${to}"]`)?.focus();
}

function ToolButton({ label, icon: Icon, testId, disabled, destructive, pressed, onClick }: ToolButtonProps) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-7 w-7 shrink-0", destructive && "hover:text-destructive focus-visible:text-destructive")}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      data-testid={testId}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );
}

// A row's columns and their titles share these, so each value sits under its title.
const PERMISSIONS_COLUMN = "hidden w-20 shrink-0 @xl:inline";
const MODIFIED_COLUMN = "hidden shrink-0 @lg:inline";
const SIZE_COLUMN = "w-16 shrink-0";

const SORT_COLUMNS: { sort: FilesSort; label: string; className: string }[] = [
  { sort: "name", label: "Name", className: "min-w-0 flex-1 justify-start" },
  { sort: "modified", label: "Modified", className: cn(MODIFIED_COLUMN, "@lg:inline-flex justify-start") },
  { sort: "size", label: "Size", className: cn(SIZE_COLUMN, "justify-end") },
];

/** Column titles that sort the rows; a second click on one reverses it. */
function SortHeader({ side }: { side: PaneSide }) {
  const sort = useSettingsStore((s) => s.settings.files_sort);
  const showSize = useSettingsStore((s) => s.settings.files_show_size);
  const descending = useSettingsStore((s) => s.settings.files_sort_descending);
  const sortBy = (column: FilesSort) => {
    const { settings, saveSettings } = useSettingsStore.getState();
    const files_sort_descending = column === settings.files_sort && !settings.files_sort_descending;
    saveSettings({ ...settings, files_sort: column, files_sort_descending }).catch((error) =>
      appLog.error("settings", `Failed to save the Files sort: ${errorMessage(error)}`),
    );
  };
  return (
    <div className="flex items-center gap-2 border-b border-border px-3 py-0.5 text-xs text-muted-foreground">
      {/* Hidden sizes keep their title while the rows are sorted by them, so it can be undone. */}
      {SORT_COLUMNS.filter((column) => showSize || column.sort !== "size" || column.sort === sort).map((column) => {
        const active = column.sort === sort;
        const Arrow = descending ? ArrowDown : ArrowUp;
        return (
          <Fragment key={column.sort}>
          {/* Not a sort the pane offers: a title only. */}
          {column.sort === "modified" && <span className={PERMISSIONS_COLUMN}>Permissions</span>}
          <button
            type="button"
            className={cn(
              "flex items-center gap-1 rounded px-0 py-0.5 hover:text-foreground",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              column.className,
              // The sorting column shows in a narrow window too, so it can be reversed.
              active && "inline-flex text-foreground",
            )}
            aria-label={
              active
                ? `${column.label}, sorted ${descending ? "descending" : "ascending"}`
                : `Sort by ${column.label.toLowerCase()}`
            }
            onClick={() => sortBy(column.sort)}
            style={column.sort === "modified" ? { width: MODIFIED_WIDTH } : undefined}
            data-testid={`files-sort-${column.sort}-${side}`}
          >
            {column.label}
            {active && <Arrow className="h-3 w-3" aria-hidden="true" />}
          </button>
          </Fragment>
        );
      })}
    </div>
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
  /** The names of the folders in a folder, to complete what is typed. */
  foldersIn: (dir: string) => Promise<string[]>;
}

/**
 * The folder typed into a pane. Its draft lives here, so typing leaves the rows alone.
 * A folder's name being typed is completed with the first one that starts that way,
 * the added part selected: typing on replaces it, and so does Backspace.
 */
function PathField({ side, title, path, error, disabled, onGo, foldersIn }: PathFieldProps) {
  const [draft, setDraft] = useState(path);
  // Whether the last listing was the path typed here: only its failure resets the draft.
  const typed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // What was typed, without a completion: only a text that grew is completed, so a delete stays one.
  const typedText = useRef(path);
  // One folder's names are asked for once, however many letters of a name follow.
  const listed = useRef<{ dir: string; names: Promise<string[]> } | null>(null);
  const completed = useRef<[number, number] | null>(null);
  useEffect(() => {
    typed.current = false;
    typedText.current = path;
    setDraft(path);
  }, [path]);
  useEffect(() => {
    if (error && typed.current) {
      typed.current = false;
      typedText.current = path;
      setDraft(path);
    }
  }, [error, path]);
  // Once the completed text is in the field, its added part is selected.
  useLayoutEffect(() => {
    if (!completed.current) return;
    inputRef.current?.setSelectionRange(...completed.current);
    completed.current = null;
  });
  const complete = async (text: string) => {
    // Windows paths, on this computer only: a server's name may hold a backslash.
    const cut = Math.max(text.lastIndexOf("/"), side === "local" ? text.lastIndexOf("\\") : -1) + 1;
    const [dir, start] = [text.slice(0, cut), text.slice(cut)];
    if (!dir || !start) return;
    if (listed.current?.dir !== dir) listed.current = { dir, names: foldersIn(dir) };
    const name = (await listed.current.names).find((folder) => folder.startsWith(start));
    // Typed on, or left, while the folder was listed: the answer is for a text that is gone.
    if (!name || typedText.current !== text || document.activeElement !== inputRef.current) return;
    completed.current = [text.length, cut + name.length + 1];
    setDraft(`${dir}${name}${text[cut - 1]}`);
  };
  return (
    <Input
      ref={inputRef}
      value={draft}
      disabled={disabled}
      className="h-7 min-w-0 flex-1 font-mono text-xs"
      aria-label={`Folder on ${title}`}
      // Listed again once the field is come back to: a folder made meanwhile, or another server.
      onBlur={() => (listed.current = null)}
      onChange={(e) => {
        const text = e.target.value;
        // A delete is never completed, even one that leaves more than was typed: the
        // Backspace after a completion kept with End or Right.
        const deleted = (e.nativeEvent as InputEvent).inputType?.startsWith("delete");
        const grew =
          !deleted && text.length > typedText.current.length && e.target.selectionStart === text.length;
        // A completion not drawn yet is for a text that is gone: selecting its part
        // now would select what was just typed, for the next key to replace.
        completed.current = null;
        typedText.current = text;
        setDraft(text);
        if (grew && !(e.nativeEvent as InputEvent).isComposing) void complete(text);
      }}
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
  /** Beside the title: the list that picks whose files these are. */
  picker?: React.ReactNode;
  /** After the title: where the files are, such as the server's `user@host:port`. */
  subtitle?: string;
  /** Shown instead of the rows while the pane has nothing to list. */
  placeholder?: React.ReactNode;
  /**
   * The server's pane shown without this computer's: a copy asks where to go
   * on this computer instead of using the hidden pane's folder.
   */
  alone?: boolean;
}

/** One side of the Files view: a folder's rows, and what can be done with them. */
export function FilePane({ side, title, picker, subtitle, placeholder, alone = false }: FilePaneProps) {
  const {
    pane,
    otherPath,
    connected,
    editBusy,
    rowEdit,
    navigate,
    refresh,
    dismissError,
    toggleHidden,
    setFilter,
    select,
    setDialog,
    selectPaths,
    folderNames,
    transfer,
    openEdit,
    measureFolders,
    uploadPaths,
  } = useSftpStore(
    useShallow((s) => ({
      pane: s[side],
      otherPath: s[side === "local" ? "remote" : "local"].path,
      connected: s.sessionId !== null,
      editBusy: s.edit !== null || s.editOpening,
      // A row of this pane being renamed, or its mode changed, in place.
      rowEdit:
        (s.dialog?.kind === "rename" || s.dialog?.kind === "chmod") && s.dialog.side === side
          ? s.dialog
          : null,
      navigate: s.navigate,
      refresh: s.refresh,
      dismissError: s.dismissError,
      toggleHidden: s.toggleHidden,
      setFilter: s.setFilter,
      select: s.select,
      selectPaths: s.selectPaths,
      folderNames: s.folderNames,
      setDialog: s.setDialog,
      transfer: s.transfer,
      openEdit: s.openEdit,
      measureFolders: s.measureFolders,
      uploadPaths: s.uploadPaths,
    })),
  );
  const showSize = useSettingsStore((s) => s.settings.files_show_size);
  const { path, parent, selected, loading, error, errorPath, omitted, truncated, filter } = pane;
  const editing = useMemo(
    () => (rowEdit ? { path: rowEdit.entry.path, kind: rowEdit.kind as RowFieldKind } : null),
    [rowEdit],
  );
  // A row being changed in place goes with the folder it was in, and with the pane: hidden,
  // it would hold back every conflict question with nothing on screen to close.
  useEffect(() => {
    const endRowEdit = () => {
      const { dialog, setDialog: clear } = useSftpStore.getState();
      if ((dialog?.kind === "rename" || dialog?.kind === "chmod") && dialog.side === side) clear(null);
    };
    endRowEdit();
    return endRowEdit;
  }, [path, side]);
  const saved = useSettingsStore(
    useShallow((s) => ({
      files_show_hidden: s.settings.files_show_hidden,
      files_show_hidden_remote: s.settings.files_show_hidden_remote,
      files_sort: s.settings.files_sort,
      files_sort_descending: s.settings.files_sort_descending,
    })),
  );
  const files = useMemo(() => paneSettings(side, saved), [side, saved]);
  // What the pane shows, in its order: every row index below counts in it.
  const entries = useMemo(
    () => visibleEntries({ entries: pane.entries, filter }, files),
    [pane.entries, filter, files],
  );
  // And once a filter or a refresh no longer shows it: its field must not come back
  // later, with what was typed, and take the focus.
  useEffect(() => {
    if (rowEdit && !entries.some((e) => e.path === rowEdit.entry.path)) {
      useSftpStore.getState().setDialog(null);
    }
  }, [entries, rowEdit]);
  const total = pane.entries.length;
  const isRemote = side === "remote";
  const usable = !isRemote || connected;
  const copyVerb = alone ? "Download to…" : isRemote ? "Download" : "Upload";
  // Where the toolbar's words and its filter and icons no longer fit: four word buttons alone, two beside the other pane.
  const toolbarWords = alone ? "@max-[36rem]:sr-only" : "@max-[26rem]:sr-only";
  const CopyIcon = isRemote ? ArrowDown : ArrowUp;

  const selectedPaths = useMemo(() => new Set(selected), [selected]);
  const chosen = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.path)),
    [entries, selectedPaths],
  );
  const single = chosen.length === 1 ? chosen[0] : null;
  const canCopy = connected && (alone || otherPath !== "") && chosen.length > 0;
  /** Still the server the picker was opened for (a lost connection keeps its id). */
  const sameServer = (server: string | null) => useSftpStore.getState().connectionId === server;
  /** Copy rows to the other side: alone, to a folder of this computer the user picks. */
  const copy = async (targets: FileEntry[]) => {
    if (!alone) return transfer(side, targets);
    const server = useSftpStore.getState().connectionId;
    const [dir] = await pickPaths({ directory: true, title: "Download to", defaultPath: otherPath || undefined });
    // The paths picked belong to that server: another one opened meanwhile must not get them.
    if (dir && sameServer(server)) await transfer(side, targets, dir);
  };
  /** Send files (or a folder) of this computer, picked by the user, into a server folder. */
  const uploadInto = async (dir: string, folder: boolean) => {
    const server = useSftpStore.getState().connectionId;
    const paths = await pickPaths({
      directory: folder,
      multiple: !folder,
      title: folder ? "Upload a folder" : "Upload files",
      defaultPath: otherPath || undefined,
    });
    if (paths.length > 0 && sameServer(server)) {
      await uploadPaths(paths, dir);
    }
  };

  const openEntry = (entry: FileEntry) => {
    if (mayOpenAsFolder(entry)) void navigate(side, entry.path);
    // A file on the server opens as Edit does.
    else if (isRemote && usable && editable(entry) && !editBusy) void openEdit(entry);
  };

  // Keyboard use. A folder opened from the keyboard takes the focus to its
  // first row once listed (or, going up, to the folder left), since the row
  // that had it is gone. The selection follows a keyboard move, and the row
  // the list is entered on is selected when nothing else is.
  const listRef = useRef<HTMLDivElement>(null);
  const parentRowRef = useRef<HTMLDivElement>(null);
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
      else {
        // As a double-click: a file on the server opens to edit.
        select(side, entry.path, "replace");
        openEntry(entry);
      }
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
    // Drawn at once: in a long folder, the row may not be in the page yet.
    requestAnimationFrame(() => flushSync(() => moveFocusTo(Math.max(index, 0))));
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
    // Commander keys, on the selection (or the focused row when nothing is picked); ⌘⌫ deletes too.
    const bare = !event.ctrlKey && !event.altKey && !event.shiftKey;
    const action = bare && isDeleteKey(event) ? "delete" : bare && !event.metaKey ? COMMANDER_KEYS[event.key] : undefined;
    if (action) {
      event.preventDefault();
      // A held key repeats: one copy or dialog per press.
      if (!usable || event.repeat) return;
      // On "..", the first row Up left selected is not what the keys are about;
      // a selection made on purpose still is, as in Commander-style tools.
      const leftBehind = chosen.length === 1 && chosen[0] === entries[0];
      if (event.target === parentRowRef.current && leftBehind && action !== "mkdir") return;
      const targets = chosen.length > 0 ? chosen : onRow ? [entries[index]] : [];
      if (action === "mkdir") {
        if (path) setDialog({ kind: "mkdir", side, dir: path });
      } else if (action === "rename") {
        if (targets.length === 1) setDialog({ kind: "rename", side, entry: targets[0] });
      } else if (action === "copy") {
        if (connected && (alone || otherPath !== "") && targets.length > 0) void copy(targets);
      } else if (targets.length > 0) {
        setDialog({ kind: "delete", side, entries: targets });
      }
      return;
    }
    // On no row (an empty folder, or ".."): the folder's menu.
    if (!onRow && isContextMenuKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      setCtxEntry("folder");
      ctx.openAt(event.target as HTMLElement);
      return;
    }
    if (event.key === "Backspace" && parent && !modified && !event.shiftKey) {
      event.preventDefault();
      openFromKeyboard(parent, path);
      return;
    }
    // Above the first row: the parent folder's.
    if (onRow && index === 0 && event.key === "ArrowUp" && !modified && !event.shiftKey && parentRowRef.current) {
      event.preventDefault();
      parentRowRef.current.focus();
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

  // A rectangle dragged over the rows picks those it touches, added to the selection with a modifier held.
  const bandRef = useRef<HTMLDivElement>(null);
  const bandBase = useRef<string[]>([]);
  const startBand = useBandSelect(listRef, bandRef, (range, additive, started) => {
    if (started) bandBase.current = additive ? useSftpStore.getState()[side].selected : [];
    const touched = range ? entries.slice(range[0], range[1] + 1).map((entry) => entry.path) : [];
    selectPaths(side, [...new Set([...bandBase.current, ...touched])]);
  });

  const ctx = useContextMenu();
  // A row's menu, or the open folder's (a right-click beside the rows).
  const [ctxEntry, setCtxEntry] = useState<FileEntry | "folder" | null>(null);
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
    // The toolbar's buttons for the rows picked, in its order; then the rest.
    items.push({
      label: copyVerb,
      icon: <CopyIcon className="h-3.5 w-3.5" />,
      disabled: !connected || (!alone && otherPath === ""),
      onClick: () => void copy(menuTargets(entry)),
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
      label: "Rename…",
      icon: <TextCursorInput className="h-3.5 w-3.5" />,
      disabled: !usable,
      onClick: () => setDialog({ kind: "rename", side, entry }),
    });
    items.push({
      label: "Permissions…",
      icon: <ShieldCheck className="h-3.5 w-3.5" />,
      disabled: !usable || !chmodAllowed(entry),
      onClick: () => setDialog({ kind: "chmod", side, entry }),
    });
    items.push({ separator: true });
    if (alone && opensAsFolder(entry)) {
      items.push(
        {
          label: "Upload files here…",
          icon: <ArrowUp className="h-3.5 w-3.5" />,
          disabled: !connected,
          onClick: () => void uploadInto(entry.path, false),
        },
        {
          label: "Upload a folder here…",
          icon: <FolderUp className="h-3.5 w-3.5" />,
          disabled: !connected,
          onClick: () => void uploadInto(entry.path, true),
        },
      );
    }
    const folders = menuTargets(entry).filter((target) => target.kind === "dir");
    // With the Size column off there is nowhere to show it.
    if (folders.length > 0 && showSize) {
      items.push({
        label: "Calculate size",
        icon: <Sigma className="h-3.5 w-3.5" />,
        disabled: !usable,
        onClick: () => void measureFolders(side, folders.map((folder) => folder.path)),
      });
    }
    items.push({ separator: true });
    items.push({
      label: "Delete…",
      icon: <Trash2 className="h-3.5 w-3.5" />,
      destructive: true,
      disabled: !usable,
      onClick: () => setDialog({ kind: "delete", side, entries: menuTargets(entry) }),
    });
    return items;
  };
  /** The open folder's menu: the pane's own buttons for it, in their order. */
  const folderItems = (): ContextMenuItem[] => [
    {
      label: "Refresh",
      icon: <RefreshCw className="h-3.5 w-3.5" />,
      disabled: !usable || !path,
      onClick: () => void refresh(side),
      testId: "files-folder-menu-refresh",
    },
    { separator: true },
    ...(alone
      ? [
          {
            label: "Upload files…",
            icon: <ArrowUp className="h-3.5 w-3.5" />,
            disabled: !connected || !path,
            onClick: () => void uploadInto(path, false),
            testId: "files-folder-menu-upload",
          },
          {
            label: "Upload a folder…",
            icon: <FolderUp className="h-3.5 w-3.5" />,
            disabled: !connected || !path,
            onClick: () => void uploadInto(path, true),
            testId: "files-folder-menu-upload-folder",
          },
        ]
      : []),
    {
      label: "Show hidden files",
      icon: files.files_show_hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />,
      checked: files.files_show_hidden,
      onClick: () => toggleHidden(side),
      testId: "files-folder-menu-hidden",
    },
    {
      label: "New file…",
      icon: <FilePlus className="h-3.5 w-3.5" />,
      disabled: !usable || !path,
      onClick: () => setDialog({ kind: "mkfile", side, dir: path }),
      testId: "files-folder-menu-mkfile",
    },
    {
      label: "New folder…",
      icon: <FolderPlus className="h-3.5 w-3.5" />,
      disabled: !usable || !path,
      onClick: () => setDialog({ kind: "mkdir", side, dir: path }),
      testId: "files-folder-menu-mkdir",
    },
  ];

  const focusRow = useLatestCallback((name: string) => {
    const index = entries.findIndex((entry) => entry.name === name);
    if (index < 0) return false;
    // Drawn at once: renamed, it may sort where a long folder has no row in the page.
    flushSync(() => setFocusedIndex(index));
    focusItem(index);
    return true;
  });
  const onRowClick = useLatestCallback((event: MouseEvent, entry: FileEntry) => {
    const mode: SelectMode = event.shiftKey
      ? "range"
      : event.metaKey || event.ctrlKey
        ? "toggle"
        : "replace";
    select(side, entry.path, mode);
  });
  const openRow = useLatestCallback(openEntry);
  const pressRow = useLatestCallback((event: PointerEvent, entry: FileEntry) => {
    if (!onDragHandle(event)) return;
    drag.startPress(
      event,
      () => dragPaths(entry),
      () => {
        const count = dragPaths(entry).length;
        return count === 1 ? entry.name : `${count} items`;
      },
    );
  });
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
      className="@container flex min-h-0 min-w-0 flex-1 flex-col rounded-md border border-border"
      aria-label={title}
      aria-describedby={subtitle ? `files-subtitle-${side}` : undefined}
      data-testid={`files-pane-${side}`}
      data-path={path}
      data-drop-side={side}
    >
      {/* The side on top, and the whole path below it, where it has room. */}
      <header className="flex flex-col gap-1 border-b border-border px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-2 pl-1">
          <h2 className="shrink-0 text-xs font-semibold">{title}</h2>
          {picker}
          {subtitle && (
            <span
              className="min-w-0 truncate text-xs text-muted-foreground"
              id={`files-subtitle-${side}`}
              title={subtitle}
              data-testid={`files-subtitle-${side}`}
            >
              {subtitle}
            </span>
          )}
          <div className="flex-1" />
          {/* Where the pane is, as in other two-pane file managers: hidden from itself, shown from the other. */}
          {side === "local" && (
            <ToolButton
              label="Hide this computer's pane"
              icon={X}
              testId="files-hide-local"
              onClick={() => setLocalShown(false)}
            />
          )}
          {alone && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 gap-1 text-xs"
              aria-label="Show the Local pane"
              title="Show this computer's pane"
              onClick={() => setLocalShown(true)}
              data-testid="files-show-local"
            >
              <Laptop className="h-3.5 w-3.5" aria-hidden="true" />
              Local
            </Button>
          )}
          <ToolButton
            label="Refresh"
            icon={RefreshCw}
            testId={`files-refresh-${side}`}
            disabled={!usable || !path}
            onClick={() => void refresh(side)}
          />
        </div>
        <PathField
          side={side}
          title={title}
          path={path}
          error={error}
          disabled={!usable}
          onGo={(typed) => void navigate(side, typed)}
          foldersIn={(dir) => folderNames(side, dir)}
        />
      </header>
      {/* One line: in a narrow pane the buttons show their icon alone, then the line scrolls, its bar under the buttons (`own-scrollbar`). */}
      <div
        className="own-scrollbar @container flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border px-2 py-1"
        data-files-toolbar
      >
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={!canCopy}
          onClick={() => void copy(chosen)}
          title={copyVerb}
          aria-label={copyVerb}
          data-testid={`files-transfer-${side}`}
        >
          <CopyIcon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className={toolbarWords}>{copyVerb}</span>
        </Button>
        {alone && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={!connected || !path}
            onClick={() => void uploadInto(path, false)}
            title="Upload files…"
            aria-label="Upload files…"
            data-testid="files-upload-here"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span className={toolbarWords}>Upload…</span>
          </Button>
        )}
        {alone && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={!connected || !path}
            onClick={() => void uploadInto(path, true)}
            title="Upload a folder…"
            aria-label="Upload a folder…"
            data-testid="files-upload-folder-here"
          >
            <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span className={toolbarWords}>Folder…</span>
          </Button>
        )}
        {isRemote && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={!usable || !single || !editable(single) || editBusy}
            onClick={() => single && void openEdit(single)}
            title="Edit"
            aria-label="Edit"
            data-testid="files-edit"
          >
            <SquarePen className="h-3.5 w-3.5" aria-hidden="true" />
            <span className={toolbarWords}>Edit</span>
          </Button>
        )}
        {/* Filter and icons kept on the right; the filter gives way first, down to 4rem. */}
        <div className="ml-auto flex grow items-center justify-end gap-1">
          <Input
            value={filter}
            disabled={!usable}
            placeholder="Filter"
            className="h-7 min-w-16 max-w-28 grow basis-16 text-xs placeholder:text-placeholder"
            aria-label={`Filter files on ${title}`}
            onChange={(e) => setFilter(side, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter) {
                e.preventDefault();
                e.stopPropagation();
                setFilter(side, "");
              } else if (e.key === "ArrowDown" && entries.length > 0) {
                e.preventDefault();
                moveFocusTo(0);
              }
            }}
            data-testid={`files-filter-${side}`}
          />
          <ToolButton
            label="Show hidden files"
            icon={files.files_show_hidden ? Eye : EyeOff}
            testId={`files-hidden-${side}`}
            pressed={files.files_show_hidden}
            onClick={() => toggleHidden(side)}
          />
          <ToolButton
            label="New file…"
            icon={FilePlus}
            testId={`files-mkfile-${side}`}
            disabled={!usable || !path}
            onClick={() => setDialog({ kind: "mkfile", side, dir: path })}
          />
          <ToolButton
            label="New folder…"
            icon={FolderPlus}
            testId={`files-mkdir-${side}`}
            disabled={!usable || !path}
            onClick={() => setDialog({ kind: "mkdir", side, dir: path })}
          />
          {/* What acts on the rows picked: greyed out until some are. */}
          <ToolButton
            label="Rename…"
            icon={TextCursorInput}
            testId={`files-rename-${side}`}
            disabled={!usable || !single}
            onClick={() => single && setDialog({ kind: "rename", side, entry: single })}
          />
          <ToolButton
            label="Permissions…"
            icon={ShieldCheck}
            testId={`files-chmod-${side}`}
            disabled={!usable || !single || !chmodAllowed(single)}
            onClick={() => single && setDialog({ kind: "chmod", side, entry: single })}
          />
          <ToolButton
            label="Delete…"
            icon={Trash2}
            testId={`files-delete-${side}`}
            destructive
            disabled={!usable || chosen.length === 0}
            onClick={() => setDialog({ kind: "delete", side, entries: chosen })}
          />
        </div>
      </div>
      {error && (
        <ErrorBanner
          className="m-2"
          message={error}
          // A folder that refused to open leaves this one listed: there is nothing to try again.
          {...(errorPath !== null && path !== "" && errorPath !== path
            ? { onDismiss: () => dismissError(side) }
            : { onRetry: () => void (errorPath ? navigate(side, errorPath) : refresh(side)) })}
          testId={`files-error-${side}`}
        />
      )}
      {usable && <SortHeader side={side} />}
      {!usable ? (
        <div className="flex-1 overflow-y-auto">{placeholder}</div>
      ) : (
        <div
          className="group/list relative min-h-0 flex-1 overflow-y-auto p-1"
          role="list"
          aria-label={`Files on ${title}`}
          aria-busy={loading}
          ref={listRef}
          tabIndex={-1}
          onKeyDownCapture={onListKeyDownCapture}
          onKeyDown={onListKeyDown}
          onFocus={onListFocus}
          onPointerDownCapture={onListPointerDown}
          onPointerDown={(e) => !onDragHandle(e) && startBand(e)}
          onPointerMove={(e) => delete e.currentTarget.dataset.keys}
          // A row opens its own menu; beside the rows, the folder's.
          onContextMenu={(e) => {
            setCtxEntry("folder");
            ctx.open(e);
          }}
          data-testid={`files-list-${side}`}
        >
          {parent && (
            <div
              ref={parentRowRef}
              role="listitem"
              // Up from the first row is the way here; with no row, Tab is.
              tabIndex={entries.length === 0 ? 0 : -1}
              aria-label="Parent folder"
              // Files dropped on it go to the parent, as on any folder's row.
              data-drop-dir={parent}
              className={cn(
                "flex cursor-default select-none items-center gap-2 rounded px-2 py-1 text-xs",
                "group-not-data-keys/list:hover:bg-accent/50",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
              // A double click is the habit from the rows below: its second click goes nowhere.
              onClick={(event) => event.detail <= 1 && void navigate(side, parent)}
              onKeyDown={(event) => {
                // Only the keys it answers stop here; the rest reach the list and the app.
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  openFromKeyboard(parent, path);
                } else if (event.key === "ArrowDown" && entries.length > 0) {
                  event.preventDefault();
                  event.stopPropagation();
                  moveFocusTo(0);
                }
              }}
              data-testid={`files-up-${side}`}
            >
              <CornerLeftUp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="font-mono">..</span>
            </div>
          )}
          <FileRows
            side={side}
            entries={entries}
            selectedPaths={selectedPaths}
            sizes={pane.sizes}
            showSize={showSize}
            editing={editing}
            getItemProps={roving.getItemProps}
            focusedIndex={roving.focusedIndex}
            listRef={listRef}
            onRowClick={onRowClick}
            onOpen={openRow}
            onPress={pressRow}
            onMenu={menuRow}
            onRowKeyDown={onRowKeyDown}
            focusRow={focusRow}
          />
          <div
            ref={bandRef}
            hidden
            aria-hidden="true"
            className="pointer-events-none absolute z-10 rounded-sm border border-primary bg-primary/15"
            data-testid={`files-band-${side}`}
          />
          {entries.length === 0 && !loading && !error && (
            <p className="p-3 text-center text-xs text-muted-foreground" data-testid={`files-empty-${side}`}>
              {total === 0
                ? "This folder is empty."
                : filter
                  ? "Nothing here matches the filter."
                  : "Only hidden files here."}
            </p>
          )}
        </div>
      )}
      <footer
        className="flex flex-wrap gap-x-3 border-t border-border px-3 py-1 text-xs text-muted-foreground-soft"
        data-testid={`files-footer-${side}`}
      >
        <span>
          {entries.length < total ? `${entries.length} of ${total}` : total} {total === 1 ? "item" : "items"}
          {chosen.length > 0 && `, ${chosen.length} selected`}
        </span>
        {truncated && <span>Only the first {total} are shown.</span>}
        {omitted > 0 && <span>{omitted} with names that cannot be shown safely are left out.</span>}
      </footer>
      {ctx.state && ctxEntry && (
        <ContextMenu
          position={ctx.state}
          onClose={() => {
            ctx.close();
            setCtxEntry(null);
          }}
          ariaLabel={ctxEntry === "folder" ? `Actions for this folder on ${title}` : `Actions for ${ctxEntry.name}`}
          items={ctxEntry === "folder" ? folderItems() : buildItems(ctxEntry)}
        />
      )}
      {drag.chip && <DragChip chip={drag.chip} testId="files-drag-chip" />}
    </section>
  );
}
