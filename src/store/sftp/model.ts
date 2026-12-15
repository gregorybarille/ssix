import { arrangeEntries } from "@/lib/sftp";
import type { AppSettings, CommandError, EditSession, FileEntry, FolderSize, OnConflict, TransferInput } from "@/types";

export type PaneSide = "local" | "remote";

export interface PaneState {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  /** Selected rows by path, in the order they were picked. */
  selected: string[];
  /** The row a shift-click extends from. */
  anchor: string | null;
  loading: boolean;
  /** Why the last load failed; the entries are then the previous folder's. */
  error: string | null;
  /** The folder that load was for: another than `path` when a folder refused to open. */
  errorPath: string | null;
  omitted: number;
  truncated: boolean;
  /** Typed in the pane's filter; cleared when another folder opens. */
  filter: string;
  /** Folder sizes asked for, by path: null while counting. Cleared when another folder opens. */
  sizes: Record<string, FolderSize | null>;
}

export type FilesSettings = Pick<AppSettings, "files_show_hidden" | "files_sort" | "files_sort_descending">;

/** The setting that holds a pane's hidden files choice. */
export const hiddenKey = (side: PaneSide) => (side === "remote" ? "files_show_hidden_remote" : "files_show_hidden");

/** The Files settings as a pane applies them: `files_show_hidden` is the pane's own choice. */
export function paneSettings<S extends FilesSettings & Pick<AppSettings, "files_show_hidden_remote">>(
  side: PaneSide,
  settings: S,
): S {
  return { ...settings, files_show_hidden: settings[hiddenKey(side)] };
}

/** The rows a pane shows, in the order it shows them. */
export function visibleEntries(
  pane: Pick<PaneState, "entries" | "filter">,
  settings: FilesSettings,
): FileEntry[] {
  return arrangeEntries(pane.entries, {
    sort: settings.files_sort,
    descending: settings.files_sort_descending,
    showHidden: settings.files_show_hidden,
    filter: pane.filter,
  });
}

export type TransferStatus = "running" | "done" | "failed" | "cancelled" | "conflict";

export interface Transfer {
  id: string;
  input: TransferInput;
  name: string;
  status: TransferStatus;
  cancelling: boolean;
  bytesDone: number;
  bytesTotal: number;
  filesDone: number;
  filesTotal: number;
  skipped: number;
  kept: number;
  /** It reported progress: past its plan, so past the check of its target's name. */
  planned: boolean;
  notes: string[];
  notesDropped: number;
  error: string | null;
  conflict: { target: string; targetIsDir: boolean } | null;
}

/** The answer to a transfer's conflict: `skip` leaves it out. */
export type ConflictAnswer = "skip" | Exclude<OnConflict, "ask">;

export interface EditState {
  session: EditSession;
  connectionId: string;
  modified: boolean;
  missing: boolean;
  launchError: string | null;
  saving: boolean;
  saveError: string | null;
  /** The last save stopped because the server's file changed. */
  remoteChange: { deleted: boolean; size: number | null; modified: number | null } | null;
  /** When the copy last reached the server. */
  savedAt: number | null;
  /** The copy's text as the panel last read or wrote it, lines ending in `\n`; null until read. */
  text: string | null;
  /** What the panel's text box holds. */
  draft: string | null;
  /** The file's lines end in CRLF, and are written back that way. */
  crlf: boolean;
  /** Why the text box cannot show this file: the user's own editor can. */
  textError: string | null;
  /** Handed to the user's own editor: the panel shows its status, not the text. */
  external: boolean;
}

/** The text box's limit, as the backend's `TEXT_LIMIT`. */
export const EDIT_TEXT_LIMIT = 1024 * 1024;

/** The panel's text box holds what the copy does not have yet. */
export const draftChanged = (edit: EditState): boolean =>
  !edit.external && edit.draft !== null && edit.draft !== edit.text;

/** Closing would lose work: typed in the panel, or in the copy and not uploaded. */
export const editUnsaved = (edit: EditState): boolean =>
  draftChanged(edit) || (edit.modified && !edit.missing);

/**
 * The text a text box can hold without changing it: a lone CR, or CRLF mixed
 * with LF, would come back with other line ends (a text box keeps only `\n`).
 */
export function editableText(raw: string): { text: string; crlf: boolean } | null {
  const crlf = raw.includes("\r\n");
  const text = raw.replace(/\r\n/g, "\n");
  if (text.includes("\r") || (crlf && /(^|[^\r])\n/.test(raw))) return null;
  return { text, crlf };
}

/** The dialog or confirmation the view shows, opened from a pane. */
export type FileDialog =
  /** `dir`: the folder shown when it opened, where the new one goes. */
  | { kind: "mkdir" | "mkfile"; side: PaneSide; dir: string }
  | { kind: "rename"; side: PaneSide; entry: FileEntry }
  | { kind: "chmod"; side: PaneSide; entry: FileEntry }
  | { kind: "delete"; side: PaneSide; entries: FileEntry[] };

export type SelectMode = "replace" | "toggle" | "range";

export interface SftpState {
  connectionId: string | null;
  sessionId: string | null;
  label: string | null;
  /** Only the server's pane shows: the view was opened from a connection, not the sidebar. */
  remoteOnly: boolean;
  setRemoteOnly: (remoteOnly: boolean) => void;
  /** Show or hide a pane's hidden files; each pane's choice is a saved setting. */
  toggleHidden: (side: PaneSide) => void;
  /** The Local pane's share of the width, in percent, as the divider was left; kept until the app quits. */
  paneSplit: number;
  setPaneSplit: (percent: number) => void;
  connecting: boolean;
  connectError: CommandError | null;
  local: PaneState;
  remote: PaneState;
  transfers: Transfer[];
  /**
   * "Do the same for the others": the answer, and the transfers running when it
   * was given, whose later conflicts it answers. A transfer started after is asked.
   */
  conflictAnswer: { answer: ConflictAnswer; for: string[] } | null;
  edit: EditState | null;
  editOpening: boolean;
  editError: string | null;
  dialog: FileDialog | null;
  /** A change the lost session stopped, whose dialog closed with that session. */
  changeError: string | null;

  initLocal: () => Promise<void>;
  /** Open a session to the connection and show `path`, or where it starts. */
  connect: (connectionId: string, path?: string) => Promise<void>;
  disconnect: () => void;
  /** Try the failed connection again; picking it in the list again would change nothing. */
  retryConnect: () => Promise<void>;
  /** Accept the host key a connection now presents, and connect again. */
  trustHostKey: (host: string, port: number, fingerprint: string) => Promise<void>;
  navigate: (side: PaneSide, path: string) => Promise<void>;
  refresh: (side: PaneSide) => Promise<void>;
  dismissError: (side: PaneSide) => void;
  setFilter: (side: PaneSide, filter: string) => void;
  select: (side: PaneSide, path: string, mode: SelectMode) => void;
  /** Pick exactly these rows, as a rectangle dragged over them does. */
  selectPaths: (side: PaneSide, paths: string[]) => void;
  /** The folders in `dir`, by name, to complete a path being typed; none when it cannot be listed. */
  folderNames: (side: PaneSide, dir: string) => Promise<string[]>;
  /** Add up what these folders hold, one after the other; shown in their Size cells. */
  measureFolders: (side: PaneSide, paths: string[]) => Promise<void>;
  setDialog: (dialog: FileDialog | null) => void;
  mkdir: (side: PaneSide, dir: string, name: string) => Promise<void>;
  /** A new, empty file. */
  mkfile: (side: PaneSide, dir: string, name: string) => Promise<void>;
  rename: (side: PaneSide, entry: FileEntry, newName: string) => Promise<void>;
  chmod: (side: PaneSide, entry: FileEntry, mode: number) => Promise<void>;
  remove: (side: PaneSide, entries: FileEntry[]) => Promise<void>;
  /** Copy entries from `side` to the other pane's folder, or `targetDir`. */
  transfer: (
    side: PaneSide,
    entries: Pick<FileEntry, "path">[],
    targetDir?: string,
  ) => Promise<void>;
  uploadPaths: (paths: string[], targetDir?: string) => Promise<void>;
  cancelTransfer: (id: string) => Promise<void>;
  dismissTransfer: (id: string) => void;
  clearFinished: () => void;
  /**
   * Answer a transfer's conflict: anything but `skip` starts it again with that
   * answer. `forOthers` gives the same answer to every other conflict waiting,
   * and to those the transfers running now meet later.
   */
  resolveConflict: (id: string, answer: ConflictAnswer, forOthers?: boolean) => Promise<void>;
  /** Start a failed transfer again; a file a failure cut short goes on where it stopped. */
  retryTransfer: (id: string) => Promise<void>;
  openEdit: (entry: FileEntry) => Promise<void>;
  launchEditor: () => Promise<void>;
  /** Hand the edit to the user's own editor, with what was typed in the panel. */
  openInEditor: () => Promise<void>;
  setEditDraft: (draft: string) => void;
  pollEdit: () => Promise<void>;
  saveEdit: (force: boolean) => Promise<void>;
  closeEdit: () => Promise<void>;
  /** Close the edit unless its copy has changes to lose; true means ask first. */
  closeEditUnlessModified: () => Promise<boolean>;
  dismissRemoteChange: () => void;
  dismissEditError: () => void;
  dismissChangeError: () => void;
}

export const emptyPane = (): PaneState => ({
  path: "",
  parent: null,
  entries: [],
  selected: [],
  anchor: null,
  loading: false,
  error: null,
  errorPath: null,
  omitted: 0,
  truncated: false,
  filter: "",
  sizes: {},
});
