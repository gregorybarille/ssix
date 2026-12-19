import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { useSettingsStore } from "@/store/useSettingsStore";
import { baseName, createTransferChannel, isSessionLost } from "@/lib/sftp";
import type { FileEntry, PaneTarget, TransferEvent, TransferInput } from "@/types";
import { ConflictAnswer, EditState, PaneSide, PaneState, SftpState, Transfer, draftChanged, hiddenKey, paneSettings, visibleEntries } from "./model";
import type { StoreApi } from "zustand";

// A newer request replaces an older one: an answer that arrives after it is
// about a folder or connection the user has left.
export const paneRequests: Record<PaneSide, number> = { local: 0, remote: 0 };
/** The folder each pane's latest request is for, until it settles. */
export const pendingPaths: Record<PaneSide, string | null> = { local: null, remote: null };
/** The filter of the folder still listed while another loads, to put back if that fails. */
export const listedFilter: Record<PaneSide, string | null> = { local: null, remote: null };

/** Finished rows kept; the oldest go as new ones finish. Failed and cancelled ones stay. */
export const MAX_DONE_ROWS = 200;

/** Transfers ending together share a listing, and one more if any ended during it. */
export const targetRefresh: Record<PaneSide, { running: boolean; again: boolean }> = {
  local: { running: false, again: false },
  remote: { running: false, again: false },
};

/** Field by field, whatever fields an entry has. */
export function sameEntry(a: FileEntry, b: FileEntry): boolean {
  const keys = Object.keys(a) as (keyof FileEntry)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * The fresh listing, with each unchanged entry the object already shown, and
 * the old array itself when nothing changed: memoized rows then skip, which
 * matters for a big folder listed again after every transfer into it.
 */
export function keepUnchanged(old: FileEntry[], fresh: FileEntry[]): FileEntry[] {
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

/** The counters and flags the store's actions share across calls. */
export const runtime = {
  /** Numbers connect requests: an answer to an older one is ignored. */
  connectRequests: 0,
  /** The session was replaced and no folder has been listed on the new one yet. */
  justReconnected: false,
  /** Numbers rows for transfers the backend refused, which have no id from it. */
  refusedTransfers: 0,
  /** Counts saves of the edited file, so a poll sent before one can be told apart. */
  editSaves: 0,
  /** Open in editor is writing the panel's text: no second hand-over, and no upload, until it is done. */
  handingOver: false,
};

export type SftpSet = StoreApi<SftpState>["setState"];
export type SftpGet = StoreApi<SftpState>["getState"];

/**
 * What the slices share: the helpers that run inside the store, built once
 * with its `set` and `get`.
 */
export function createHelpers(set: SftpSet, get: SftpGet) {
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
    paneSettings(side, useSettingsStore.getState().settings);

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
    for (const side of ["local", "remote"] as const) {
      if (state.settings[hiddenKey(side)] !== prev.settings[hiddenKey(side)]) keepVisibleSelection(side);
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
  const reconnectIfLost = (err: unknown) => {
    const { connectionId, remote } = get();
    if (!isSessionLost(err) || !connectionId) return;
    if (runtime.justReconnected) {
      runtime.justReconnected = false;
      return;
    }
    runtime.justReconnected = true;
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
      const readable = errorMessage(err);
      if (side === "remote") {
        reconnectIfLost(err);
        // Reconnecting closes the dialog that would have shown this.
        if (get().dialog === null && isSessionLost(err)) {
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
        patchTransfer(id, base, { status: "failed", error: event.error.message });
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

  /** The backend keeps a whole download that met a conflict, for a Replace to
   * go on from; any other answer has it removed at once. */
  const conflictAnswered = (id: string, answer: ConflictAnswer) =>
    invoke("sftp_conflict_answered", {
      id,
      keep: answer === "replace" || answer === "replace_changed",
    }).catch(() => {});

  const answerConflict = async (transfer: Transfer, answer: ConflictAnswer) => {
    get().dismissTransfer(transfer.id);
    void conflictAnswered(transfer.id, answer);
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
      const id = await invoke<string>("sftp_start_transfer", {
        input,
        sessionId: get().sessionId,
        onEvent: channel,
      });
      // Events may have added the row already; this only adds what they did not.
      patchTransfer(id, base, {});
    } catch (err) {
      runtime.refusedTransfers += 1;
      patchTransfer(`refused-${runtime.refusedTransfers}`, base, {
        status: "failed",
        error: errorMessage(err),
      });
    }
  };

  return { paneTarget, localDialog, patchPane, settingsOf, keepVisibleSelection, writeDraft, patchEdit, reconnectIfLost, keepSizes, stopMeasuring, mutate, patchTransfer, pruneDone, refreshAfterTransfer, refreshTargetOf, applyEvent, forgetAnswerWhenIdle, conflictAnswered, answerConflict, startTransfer };
}

export type SftpHelpers = ReturnType<typeof createHelpers>;
