import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { useViewStore } from "@/store/useViewStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { log as appLog } from "@/lib/log";
import {
  arrangeEntries,
  baseName,
  createTransferChannel,
  isSessionLost,
  opensAsFolder,
  readableSftpError,
} from "@/lib/sftp";
import type {
  AppSettings,
  Connection,
  EditSaveOutcome,
  EditSession,
  EditStatus,
  FileEntry,
  FileListing,
  FolderSize,
  PaneTarget,
  SftpSessionInfo,
  TransferDirection,
  TransferEvent,
  OnConflict,
  TransferInput,
} from "@/types";

export type PaneSide = "local" | "remote";

interface PaneState {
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

type FilesSettings = Pick<AppSettings, "files_show_hidden" | "files_sort" | "files_sort_descending">;

/** The Files settings as a pane applies them: the server's pane may have its own hidden files choice. */
export function paneSettings<S extends FilesSettings>(
  side: PaneSide,
  settings: S,
  remoteShowHidden: boolean | null,
): S {
  return side === "remote" && remoteShowHidden !== null
    ? { ...settings, files_show_hidden: remoteShowHidden }
    : settings;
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

type TransferStatus = "running" | "done" | "failed" | "cancelled" | "conflict";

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

interface SftpState {
  connectionId: string | null;
  sessionId: string | null;
  label: string | null;
  /** Only the server's pane shows: the view was opened from a connection, not the sidebar. */
  remoteOnly: boolean;
  setRemoteOnly: (remoteOnly: boolean) => void;
  /**
   * Hidden files on the server's pane, from the first press of either pane's
   * button until the app quits; before that, as the saved setting.
   */
  remoteShowHidden: boolean | null;
  /** Show or hide a pane's hidden files; this computer's choice is the saved one. */
  toggleHidden: (side: PaneSide) => void;
  /** The Local pane's share of the width, in percent, as the divider was left; kept until the app quits. */
  paneSplit: number;
  setPaneSplit: (percent: number) => void;
  connecting: boolean;
  connectError: string | null;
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

const emptyPane = (): PaneState => ({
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

// A newer request replaces an older one: an answer that arrives after it is
// about a folder or connection the user has left.
const paneRequests: Record<PaneSide, number> = { local: 0, remote: 0 };
/** The folder each pane's latest request is for, until it settles. */
const pendingPaths: Record<PaneSide, string | null> = { local: null, remote: null };
/** The filter of the folder still listed while another loads, to put back if that fails. */
const listedFilter: Record<PaneSide, string | null> = { local: null, remote: null };
let connectRequests = 0;
/** The session was replaced and no folder has been listed on the new one yet. */
let justReconnected = false;
/** Finished rows kept; the oldest go as new ones finish. Failed and cancelled ones stay. */
const MAX_DONE_ROWS = 200;
/** Numbers rows for transfers the backend refused, which have no id from it. */
let refusedTransfers = 0;
/** Counts saves of the edited file, so a poll sent before one can be told apart. */
let editSaves = 0;
/** Open in editor is writing the panel's text: no second hand-over, and no upload, until it is done. */
let handingOver = false;
/** Transfers ending together share a listing, and one more if any ended during it. */
const targetRefresh: Record<PaneSide, { running: boolean; again: boolean }> = {
  local: { running: false, again: false },
  remote: { running: false, again: false },
};

/** Field by field, whatever fields an entry has. */
function sameEntry(a: FileEntry, b: FileEntry): boolean {
  const keys = Object.keys(a) as (keyof FileEntry)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * The fresh listing, with each unchanged entry the object already shown, and
 * the old array itself when nothing changed: memoized rows then skip, which
 * matters for a big folder listed again after every transfer into it.
 */
function keepUnchanged(old: FileEntry[], fresh: FileEntry[]): FileEntry[] {
  const byPath = new Map(old.map((entry) => [entry.path, entry]));
  let changed = old.length !== fresh.length;
  const entries = fresh.map((entry, index) => {
    const previous = byPath.get(entry.path);
    if (previous && sameEntry(previous, entry)) {
      if (old[index] !== previous) changed = true;
      return previous;
    }
    changed = true;
    return entry;
  });
  return changed ? entries : old;
}

export const useSftpStore = create<SftpState>((set, get) => {
  /**
   * Where a command for this pane runs. A remote pane with no session has
   * nowhere to run anything, and must never fall back to this computer.
   */
  const paneTarget = (side: PaneSide): PaneTarget => {
    if (side === "local") return { side };
    const { sessionId } = get();
    if (!sessionId) throw new Error("The server is not connected, so nothing was changed.");
    return { side, session_id: sessionId };
  };

  /** The open dialog if it is about this computer, which no session change touches. */
  const localDialog = () => {
    const { dialog } = get();
    return dialog?.side === "local" ? dialog : null;
  };

  const patchPane = (side: PaneSide, patch: Partial<PaneState>) =>
    set((state) => ({ [side]: { ...state[side], ...patch } }) as Partial<SftpState>);

  const settingsOf = (side: PaneSide) =>
    paneSettings(side, useSettingsStore.getState().settings, get().remoteShowHidden);

  /** A row filtered out or hidden is no longer picked: no action may reach a row not shown. */
  const keepVisibleSelection = (side: PaneSide) => {
    const pane = get()[side];
    if (pane.selected.length === 0) return;
    const shown = new Set(visibleEntries(pane, settingsOf(side)).map((e) => e.path));
    const selected = pane.selected.filter((p) => shown.has(p));
    if (selected.length !== pane.selected.length) {
      patchPane(side, { selected, anchor: pane.anchor && shown.has(pane.anchor) ? pane.anchor : null });
    }
  };
  useSettingsStore.subscribe((state, prev) => {
    if (state.settings.files_show_hidden !== prev.settings.files_show_hidden) {
      keepVisibleSelection("local");
      keepVisibleSelection("remote");
    }
  });

  /**
   * Put what the panel's text box holds in the copy, unless the copy has it.
   * False when it could not: the reason is the edit's save error.
   */
  const writeDraft = async (edit: EditState): Promise<boolean> => {
    if (!draftChanged(edit) || edit.draft === null) return true;
    const editId = edit.session.edit_id;
    const draft = edit.draft;
    try {
      await invoke("sftp_edit_write", {
        editId,
        text: edit.crlf ? draft.replace(/\n/g, "\r\n") : draft,
      });
      // What is typed meanwhile stays the draft, and still differs.
      patchEdit(editId, { text: draft, modified: true, saveError: null });
      return true;
    } catch (err) {
      patchEdit(editId, { saveError: errorMessage(err) });
      return false;
    }
  };

  /** Patch this edit if it is still the open one: an answer can outlive it. */
  const patchEdit = (editId: string, patch: Partial<EditState>) =>
    set((state) =>
      state.edit?.session.edit_id === editId ? { edit: { ...state.edit, ...patch } } : {},
    );

  /**
   * A lost session is replaced in the background; the caller reports the
   * error. A folder that takes the new session down too must not loop, so
   * that error stays on screen and the next try is the user's.
   */
  const reconnectIfLost = (message: string) => {
    const { connectionId, remote } = get();
    if (!isSessionLost(message) || !connectionId) return;
    if (justReconnected) {
      justReconnected = false;
      return;
    }
    justReconnected = true;
    void get().connect(connectionId, remote.path);
  };

  /** The sizes of rows still listed; the same object when none went, so no row list redraws. */
  const keepSizes = (sizes: PaneState["sizes"], exists: Set<string>) => {
    const kept = Object.entries(sizes).filter(([path]) => exists.has(path));
    return kept.length === Object.keys(sizes).length ? sizes : Object.fromEntries(kept);
  };

  /** Stop a pane's folder sizes still counting: a server's walk holds up its next listing. */
  const stopMeasuring = (side: PaneSide) => {
    const counting = Object.values(get()[side].sizes).some((size) => size === null);
    if (!counting || (side === "remote" && !get().sessionId)) return;
    invoke("sftp_cancel_sizes", { target: paneTarget(side) }).catch(() => {});
  };

  /** Run a change made through a dialog: its error is the dialog's to show. */
  const mutate = async (side: PaneSide, change: () => Promise<unknown>) => {
    try {
      await change();
    } catch (err) {
      const message = errorMessage(err);
      const readable = readableSftpError(message);
      if (side === "remote") {
        reconnectIfLost(message);
        // Reconnecting closes the dialog that would have shown this.
        if (get().dialog === null && isSessionLost(message)) {
          set({ changeError: `That change did not finish. ${readable}` });
        }
      }
      throw new Error(readable);
    }
    await get().refresh(side);
  };

  const patchTransfer = (id: string, base: Transfer, patch: Partial<Transfer>) =>
    set((state) =>
      state.transfers.some((t) => t.id === id)
        ? { transfers: state.transfers.map((t) => (t.id === id ? { ...t, ...patch } : t)) }
        : { transfers: [...state.transfers, { ...base, id, ...patch }] },
    );

  const pruneDone = () =>
    set((state) => {
      let extra = state.transfers.filter((t) => t.status === "done").length - MAX_DONE_ROWS;
      if (extra <= 0) return {};
      return { transfers: state.transfers.filter((t) => t.status !== "done" || extra-- <= 0) };
    });

  const refreshAfterTransfer = async (side: PaneSide) => {
    const state = targetRefresh[side];
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    do {
      state.again = false;
      await get().refresh(side);
    } while (state.again);
    state.running = false;
  };

  const refreshTargetOf = ({ input }: Transfer) => {
    const { connectionId, local, remote } = get();
    if (input.direction === "download") {
      if (local.path === input.target_dir) void refreshAfterTransfer("local");
    } else if (connectionId === input.connection_id && remote.path === input.target_dir) {
      void refreshAfterTransfer("remote");
    }
  };

  const applyEvent = (base: Transfer, event: TransferEvent) => {
    const { id } = event;
    switch (event.type) {
      case "progress":
        patchTransfer(id, base, {
          planned: true,
          bytesDone: event.bytes_done,
          bytesTotal: event.bytes_total,
          filesDone: event.files_done,
          filesTotal: event.files_total,
        });
        return;
      case "conflict": {
        patchTransfer(id, base, {
          status: "conflict",
          conflict: { target: event.target, targetIsDir: event.target_is_dir },
        });
        const remembered = get().conflictAnswer;
        if (remembered?.for.includes(id)) {
          void answerConflict({ ...base, id }, remembered.answer).then(forgetAnswerWhenIdle);
        }
        return;
      }
      case "done":
        patchTransfer(id, base, {
          status: "done",
          bytesDone: event.bytes,
          filesDone: event.files,
          skipped: event.skipped,
          kept: event.kept,
          notes: event.notes,
          notesDropped: event.notes_dropped,
        });
        pruneDone();
        break;
      case "cancelled":
        patchTransfer(id, base, { status: "cancelled" });
        break;
      case "failed":
        patchTransfer(id, base, { status: "failed", error: readableSftpError(event.error) });
        break;
    }
    // Finished one way or another: a folder may be partly there.
    refreshTargetOf(base);
    forgetAnswerWhenIdle();
  };

  /** The answer for the others lasts while a transfer it is for still runs. */
  const forgetAnswerWhenIdle = () => {
    const remembered = get().conflictAnswer;
    if (!remembered) return;
    const running = get().transfers.some(
      (t) => t.status === "running" && remembered.for.includes(t.id),
    );
    if (!running) set({ conflictAnswer: null });
  };

  const answerConflict = async (transfer: Transfer, answer: ConflictAnswer) => {
    get().dismissTransfer(transfer.id);
    if (answer !== "skip") await startTransfer({ ...transfer.input, on_conflict: answer });
  };

  const startTransfer = async (input: TransferInput) => {
    const base: Transfer = {
      id: "",
      input,
      name: baseName(input.source),
      status: "running",
      cancelling: false,
      bytesDone: 0,
      bytesTotal: 0,
      filesDone: 0,
      filesTotal: 0,
      skipped: 0,
      kept: 0,
      planned: false,
      notes: [],
      notesDropped: 0,
      error: null,
      conflict: null,
    };
    try {
      const channel = await createTransferChannel((event) => applyEvent(base, event));
      const id = await invoke<string>("sftp_start_transfer", { input, onEvent: channel });
      // Events may have added the row already; this only adds what they did not.
      patchTransfer(id, base, {});
    } catch (err) {
      refusedTransfers += 1;
      patchTransfer(`refused-${refusedTransfers}`, base, {
        status: "failed",
        error: readableSftpError(errorMessage(err)),
      });
    }
  };

  return {
    connectionId: null,
    sessionId: null,
    label: null,
    remoteOnly: false,
    setRemoteOnly: (remoteOnly) => set({ remoteOnly }),
    remoteShowHidden: null,
    toggleHidden: (side) => {
      const { settings, saveSettings } = useSettingsStore.getState();
      const remote = get().remoteShowHidden ?? settings.files_show_hidden;
      // Pinned by a press on Local too, so the server's pane does not follow it.
      set({ remoteShowHidden: side === "remote" ? !remote : remote });
      if (side === "remote") {
        keepVisibleSelection("remote");
        return;
      }
      saveSettings({ ...settings, files_show_hidden: !settings.files_show_hidden }).catch((error) =>
        appLog.error("settings", `Failed to save the hidden files choice: ${errorMessage(error)}`),
      );
    },
    paneSplit: 50,
    setPaneSplit: (paneSplit) => set({ paneSplit }),
    connecting: false,
    connectError: null,
    local: emptyPane(),
    remote: emptyPane(),
    transfers: [],
    conflictAnswer: null,
    edit: null,
    editOpening: false,
    editError: null,
    dialog: null,
    changeError: null,

    initLocal: async () => {
      if (get().local.path) return;
      try {
        await get().navigate("local", await invoke<string>("sftp_local_home"));
      } catch (err) {
        patchPane("local", { error: errorMessage(err) });
      }
    },

    connect: async (connectionId, path) => {
      const request = ++connectRequests;
      paneRequests.remote += 1;
      pendingPaths.remote = null;
      listedFilter.remote = null;
      const previous = get().sessionId;
      if (previous) invoke("sftp_disconnect", { sessionId: previous }).catch(() => {});
      set({
        connectionId,
        sessionId: null,
        label: null,
        connecting: true,
        connectError: null,
        // A server dialog holds paths from the session this one replaces.
        dialog: localDialog(),
        changeError: null,
        // Reconnecting to the same server keeps the rows until the new ones arrive;
        // another server's rows would be acted on with its names.
        remote:
          // Sizes counted on the old session would never settle.
          path && connectionId === get().connectionId
            ? { ...get().remote, error: null, errorPath: null, sizes: {} }
            : emptyPane(),
      });
      try {
        const info = await invoke<SftpSessionInfo>("sftp_connect", { connectionId });
        if (request !== connectRequests) {
          invoke("sftp_disconnect", { sessionId: info.session_id }).catch(() => {});
          return;
        }
        set({ sessionId: info.session_id, label: info.label, connecting: false });
        await get().navigate("remote", path || info.start_path);
      } catch (err) {
        if (request === connectRequests) {
          set({ connecting: false, connectError: errorMessage(err) });
        }
      }
    },

    disconnect: () => {
      connectRequests += 1;
      paneRequests.remote += 1;
      pendingPaths.remote = null;
      listedFilter.remote = null;
      const { sessionId } = get();
      if (sessionId) invoke("sftp_disconnect", { sessionId }).catch(() => {});
      set({
        connectionId: null,
        sessionId: null,
        label: null,
        connecting: false,
        connectError: null,
        dialog: localDialog(),
        changeError: null,
        remote: emptyPane(),
      });
    },

    retryConnect: async () => {
      const { connectionId } = get();
      if (connectionId) await get().connect(connectionId);
    },

    trustHostKey: async (host, port, fingerprint) => {
      const { connectionId } = get();
      if (!connectionId) return;
      try {
        await invoke("ssh_trust_host_key", { host, port, fingerprint });
      } catch (err) {
        set({ connectError: errorMessage(err) });
        return;
      }
      await get().connect(connectionId);
    },

    navigate: async (side, path) => {
      if (side === "remote" && !get().sessionId) return;
      const request = ++paneRequests[side];
      // Cleared as another folder is asked for, so what is typed while it loads
      // stays; a refresh of the folder on its way is not another one.
      const leaving = path !== (pendingPaths[side] ?? get()[side].path);
      if (leaving && pendingPaths[side] === null) listedFilter[side] = get()[side].filter;
      pendingPaths[side] = path;
      if (leaving) stopMeasuring(side);
      patchPane(side, {
        loading: true,
        error: null,
        errorPath: null,
        ...(leaving && { filter: "", sizes: {} }),
      });
      try {
        const listing = await invoke<FileListing>("sftp_list", {
          target: paneTarget(side),
          path,
        });
        if (request !== paneRequests[side]) return;
        pendingPaths[side] = null;
        if (side === "remote") justReconnected = false;
        const pane = get()[side];
        const stay = listing.path === pane.path;
        // Back in the folder still listed (or the same one spelled another way): its filter stays.
        const filter = stay && pane.filter === "" ? (listedFilter[side] ?? "") : pane.filter;
        listedFilter[side] = null;
        const exists = new Set(listing.entries.map((e) => e.path));
        patchPane(side, {
          path: listing.path,
          parent: listing.parent,
          entries: stay ? keepUnchanged(pane.entries, listing.entries) : listing.entries,
          omitted: listing.omitted,
          truncated: listing.truncated,
          selected: stay ? pane.selected.filter((p) => exists.has(p)) : [],
          sizes: stay ? keepSizes(pane.sizes, exists) : {},
          anchor: stay ? pane.anchor : null,
          filter,
          loading: false,
        });
        if (stay) keepVisibleSelection(side);
      } catch (err) {
        if (request !== paneRequests[side]) return;
        pendingPaths[side] = null;
        const message = errorMessage(err);
        // The folder still listed keeps its filter, unless something was typed since.
        const typed = get()[side].filter;
        const filter = typed === "" ? (listedFilter[side] ?? "") : typed;
        listedFilter[side] = null;
        patchPane(side, { loading: false, error: readableSftpError(message), errorPath: path, filter });
        keepVisibleSelection(side);
        if (side === "remote") reconnectIfLost(message);
      }
    },

    // A folder still loading is the one to show again, not the one it replaces.
    refresh: (side) => get().navigate(side, pendingPaths[side] ?? get()[side].path),

    dismissError: (side) => patchPane(side, { error: null, errorPath: null }),

    setFilter: (side, filter) => {
      patchPane(side, { filter });
      keepVisibleSelection(side);
    },

    measureFolders: async (side, paths) => {
      const folder = get()[side].path;
      const session = get().sessionId;
      // Sizes belong to the folder, and the server, they were asked in.
      const still = () =>
        get()[side].path === folder && (side === "local" || get().sessionId === session);
      const setSize = (path: string, size: FolderSize | null | undefined) => {
        if (!still()) return;
        const { [path]: _, ...rest } = get()[side].sizes;
        patchPane(side, { sizes: size === undefined ? rest : { ...rest, [path]: size } });
      };
      const fresh = paths.filter((path) => get()[side].sizes[path] !== null);
      for (const path of fresh) setSize(path, null);
      for (const path of fresh) {
        if (!still()) return;
        // No longer asked for: cancelled, or gone from the listing meanwhile.
        if (get()[side].sizes[path] !== null) continue;
        try {
          setSize(path, await invoke<FolderSize>("sftp_folder_size", { target: paneTarget(side), path }));
        } catch (err) {
          setSize(path, undefined);
          const message = errorMessage(err);
          if (message === "Cancelled") return;
          // Checked before a lost connection clears the session: that is the error to show.
          const shown = still();
          if (side === "remote") reconnectIfLost(message);
          if (shown) {
            set({ changeError: `Could not add up ${baseName(path)}. ${readableSftpError(message)}` });
          }
        }
      }
    },

    select: (side, path, mode) => {
      const pane = get()[side];
      if (mode === "toggle") {
        const on = pane.selected.includes(path);
        patchPane(side, {
          selected: on ? pane.selected.filter((p) => p !== path) : [...pane.selected, path],
          anchor: path,
        });
        return;
      }
      if (mode === "range" && pane.anchor) {
        const order = visibleEntries(pane, settingsOf(side)).map((e) => e.path);
        const [from, to] = [order.indexOf(pane.anchor), order.indexOf(path)];
        if (from >= 0 && to >= 0) {
          patchPane(side, {
            selected: order.slice(Math.min(from, to), Math.max(from, to) + 1),
          });
          return;
        }
      }
      patchPane(side, { selected: [path], anchor: path });
    },

    selectPaths: (side, paths) => patchPane(side, { selected: paths, anchor: paths[0] ?? null }),

    folderNames: async (side, dir) => {
      try {
        const listing = await invoke<FileListing>("sftp_list", { target: paneTarget(side), path: dir });
        return listing.entries.filter(opensAsFolder).map((entry) => entry.name).sort();
      } catch {
        return [];
      }
    },

    setDialog: (dialog) => {
      // What is listed without a session may be gone, and has nowhere to run.
      if (dialog?.side === "remote" && !get().sessionId) return;
      set({ dialog });
    },

    mkdir: (side, dir, name) =>
      mutate(side, () => invoke("sftp_mkdir", { target: paneTarget(side), dir, name })),

    mkfile: (side, dir, name) =>
      mutate(side, () => invoke("sftp_new_file", { target: paneTarget(side), dir, name })),

    rename: (side, entry, newName) =>
      mutate(side, () =>
        invoke("sftp_rename", { target: paneTarget(side), path: entry.path, newName }),
      ),

    chmod: (side, entry, mode) =>
      mutate(side, () =>
        invoke("sftp_chmod", { target: paneTarget(side), path: entry.path, mode }),
      ),

    // One at a time, so the first failure stops the rest and is reported. The
    // target is settled once: a session replaced partway must end the run.
    remove: async (side, entries) => {
      let done = 0;
      try {
        await mutate(side, async () => {
          const target = paneTarget(side);
          for (const entry of entries) {
            await invoke("sftp_delete", { target, path: entry.path });
            done += 1;
          }
        });
      } catch (err) {
        // What went before the failure is gone: a retry starts at the failed one.
        const { dialog } = get();
        if (done > 0 && dialog?.kind === "delete" && dialog.entries === entries) {
          set({ dialog: { ...dialog, entries: entries.slice(done) } });
        }
        // The pane must not show what is gone either.
        await get().refresh(side);
        throw err;
      }
    },

    transfer: async (side, entries, targetDir) => {
      const { connectionId, local, remote } = get();
      if (!connectionId) return;
      const direction: TransferDirection = side === "local" ? "upload" : "download";
      const target_dir = targetDir ?? (side === "local" ? remote.path : local.path);
      if (!target_dir) return;
      // In order and one at a time: each start is a blocking call in the
      // backend, and thousands at once would take a thread each.
      for (const { path } of entries) {
        await startTransfer({
          connection_id: connectionId,
          direction,
          source: path,
          target_dir,
          on_conflict: "ask",
        });
      }
    },

    uploadPaths: (paths, targetDir) =>
      get().transfer(
        "local",
        paths.map((path) => ({ path })),
        targetDir,
      ),

    cancelTransfer: async (id) => {
      set((state) => ({
        transfers: state.transfers.map((t) => (t.id === id ? { ...t, cancelling: true } : t)),
      }));
      await invoke("sftp_cancel_transfer", { id }).catch(() => {});
    },

    dismissTransfer: (id) =>
      set((state) => ({ transfers: state.transfers.filter((t) => t.id !== id) })),

    clearFinished: () =>
      set((state) => ({
        transfers: state.transfers.filter(
          (t) => t.status === "running" || t.status === "conflict",
        ),
      })),

    resolveConflict: async (id, answer, forOthers = false) => {
      const { transfers } = get();
      const transfer = transfers.find((t) => t.id === id && t.status === "conflict");
      if (!transfer) return;
      const answered = forOthers
        ? [transfer, ...transfers.filter((t) => t.status === "conflict" && t !== transfer)]
        : [transfer];
      if (forOthers) {
        const running = transfers.filter((t) => t.status === "running").map((t) => t.id);
        set({ conflictAnswer: { answer, for: running } });
      }
      // Every answered row goes first: one left waiting while another starts
      // would show its question again, and a click on it would start it twice.
      set((state) => ({ transfers: state.transfers.filter((t) => !answered.includes(t)) }));
      if (answer !== "skip") {
        for (const t of answered) await startTransfer({ ...t.input, on_conflict: answer });
      }
      forgetAnswerWhenIdle();
    },

    retryTransfer: async (id) => {
      const transfer = get().transfers.find((t) => t.id === id && t.status === "failed");
      if (!transfer) return;
      get().dismissTransfer(id);
      // Past its plan, the first try had found the name free, and what is there
      // now is its own: keep it and add the rest. Failed before, it must ask.
      const { on_conflict } = transfer.input;
      await startTransfer({
        ...transfer.input,
        on_conflict: on_conflict === "ask" && transfer.planned ? "add_missing" : on_conflict,
      });
    },

    openEdit: async (entry) => {
      const { connectionId, edit, editOpening } = get();
      if (!connectionId || edit || editOpening) return;
      set({ editOpening: true, editError: null });
      try {
        const session = await invoke<EditSession>("sftp_edit_open", {
          connectionId,
          remotePath: entry.path,
          // The pane's own session, when it has one: no second login.
          sessionId: get().sessionId,
        });
        set({
          editOpening: false,
          edit: {
            session,
            connectionId,
            modified: false,
            missing: false,
            launchError: null,
            saving: false,
            saveError: null,
            remoteChange: null,
            savedAt: null,
            text: null,
            draft: null,
            crlf: false,
            textError: null,
            external: false,
          },
        });
      } catch (err) {
        set({ editOpening: false, editError: readableSftpError(errorMessage(err)) });
        return;
      }
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      try {
        const raw = await invoke<unknown>("sftp_edit_read", { editId });
        if (typeof raw !== "string") throw new Error("It could not be read as text: open it in your editor.");
        const editable = editableText(raw);
        patchEdit(
          editId,
          editable
            ? { text: editable.text, draft: editable.text, crlf: editable.crlf }
            : { textError: "Its line ends (a lone CR, or CRLF mixed with LF) would change here: open it in your editor." },
        );
      } catch (err) {
        patchEdit(editId, { textError: errorMessage(err) });
      }
    },

    setEditDraft: (draft) => {
      const editId = get().edit?.session.edit_id;
      if (editId) patchEdit(editId, { draft });
    },

    openInEditor: async () => {
      const edit = get().edit;
      if (!edit || edit.saving || handingOver) return;
      const editId = edit.session.edit_id;
      // A poll from before the write would say the copy is unchanged.
      editSaves += 1;
      handingOver = true;
      try {
        // Again while something was typed during the write: the editor gets all of it.
        for (let now = get().edit; now?.session.edit_id === editId && draftChanged(now); now = get().edit) {
          if (!(await writeDraft(now))) return;
        }
        if (get().edit?.session.edit_id !== editId) return;
        patchEdit(editId, { external: true });
      } finally {
        handingOver = false;
      }
      await get().launchEditor();
    },

    launchEditor: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      try {
        await invoke("sftp_edit_launch", { editId });
        patchEdit(editId, { launchError: null });
      } catch (err) {
        patchEdit(editId, { launchError: errorMessage(err) });
      }
    },

    pollEdit: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      const saves = editSaves;
      try {
        const status = await invoke<EditStatus>("sftp_edit_status", { editId });
        // Read before a save that started since: it would mark the saved copy modified.
        if (saves !== editSaves || get().edit?.saving) return;
        patchEdit(editId, status);
      } catch {
        // The next poll tries again; saving reports anything that lasts.
      }
    },

    saveEdit: async (force) => {
      const edit = get().edit;
      if (!edit || edit.saving || handingOver) return;
      const editId = edit.session.edit_id;
      editSaves += 1;
      patchEdit(editId, { saving: true, saveError: null, remoteChange: null });
      // The panel's text first: the upload sends the copy.
      if (!(await writeDraft(edit))) {
        patchEdit(editId, { saving: false });
        return;
      }
      try {
        const result = await invoke<EditSaveOutcome>("sftp_edit_save", { editId, force });
        if (result.outcome === "saved") {
          patchEdit(editId, { saving: false, modified: false, savedAt: Date.now() });
          const { connectionId, remote } = get();
          if (connectionId === edit.connectionId && remote.path) await get().refresh("remote");
        } else {
          patchEdit(editId, {
            saving: false,
            remoteChange: {
              deleted: result.deleted,
              size: result.size,
              modified: result.modified,
            },
          });
        }
      } catch (err) {
        patchEdit(editId, { saving: false, saveError: readableSftpError(errorMessage(err)) });
      }
    },

    closeEdit: async () => {
      const edit = get().edit;
      if (!edit) return;
      set({ edit: null });
      await invoke("sftp_edit_close", { editId: edit.session.edit_id }).catch((err) => {
        set({ editError: errorMessage(err) });
      });
    },

    closeEditUnlessModified: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return false;
      // The last poll is up to two seconds old, and the editor may have saved
      // since. A copy that cannot be read may hold the only version of the work.
      let unsaved = true;
      try {
        const status = await invoke<EditStatus>("sftp_edit_status", { editId });
        patchEdit(editId, status);
        unsaved = status.modified && !status.missing;
      } catch {
        // Stays unsaved, so the user decides.
      }
      const now = get().edit;
      if (now?.session.edit_id !== editId) return false;
      if (unsaved || draftChanged(now)) return true;
      await get().closeEdit();
      return false;
    },

    dismissRemoteChange: () => {
      const editId = get().edit?.session.edit_id;
      if (editId) patchEdit(editId, { remoteChange: null });
    },

    dismissEditError: () => set({ editError: null }),

    dismissChangeError: () => set({ changeError: null }),
  };
});

// Leaving the Files view ends "this server only": the sidebar opens both panes.
useViewStore.subscribe((state, previous) => {
  if (previous.view === "files" && state.view !== "files" && useSftpStore.getState().remoteOnly) {
    useSftpStore.setState({ remoteOnly: false });
  }
});

/**
 * The Browse-files action: show a connection's files in the Files view, at
 * `path` when given (the folder a shell reported), else where it starts.
 */
export function browseFiles(connection: Connection, path?: string): void {
  const { connectionId, sessionId, connecting, connect, navigate } = useSftpStore.getState();
  const same = connectionId === connection.id;
  if (same && sessionId !== null) {
    if (path) void navigate("remote", path);
  } else if (!same || !connecting) {
    // While that same server is still connecting, a second login would replace the first.
    void connect(connection.id, path);
  }
  // Opened for one server: its pane alone, until Local is asked for or the view is
  // left. Only once the view changed: an unsaved form may keep the user where they are.
  useViewStore.getState().setView("files", () => useSftpStore.setState({ remoteOnly: true }));
}
