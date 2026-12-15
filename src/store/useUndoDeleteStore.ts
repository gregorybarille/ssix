import { create } from "zustand";
import { errorMessage } from "@/lib/errors";
import { pendingDeleteIds, setPendingDeleteFlusher } from "@/lib/pendingDeletes";
import type { Connection } from "@/types";
import { useConnectionSelectionStore } from "./useConnectionSelectionStore";
import { useConnectionsStore } from "./useConnectionsStore";
import { useGitSyncStore } from "./useGitSyncStore";
import { usePortForwardsStore } from "./usePortForwardsStore";
import { useDialogsStore } from "./useDialogsStore";
import { useTerminalsStore } from "./useTerminalsStore";

/** How long Undo is offered before the connections are deleted for good. */
export const UNDO_DELETE_MS = 8000;

interface UndoDeleteState {
  /** What the toast offers to bring back, or why a delete failed. */
  toast: { message: string; undo: boolean } | null;
  /**
   * Take the connections off the lists at once and delete them once Undo has
   * been offered for {@link UNDO_DELETE_MS}. Their port forwards stop now (the
   * row with their Stop button is gone); Undo starts them again. A delete
   * already waiting is done for good first.
   */
  deleteWithUndo: (connections: readonly Connection[]) => Promise<void>;
  /** Bring them back: nothing was deleted yet. */
  undo: () => Promise<void>;
  /** Delete what is waiting now, and wait for a delete under way: the window is closing. */
  flush: () => Promise<void>;
  /** The pointer or the keyboard is on the toast: the time does not run out under it. */
  hold: (held: boolean) => void;
  dismiss: () => void;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let waiting: Connection[] = [];
// The forwards the waiting delete stopped: Undo starts them again.
let stoppedForwards: string[] = [];
// The delete under way, which a flush or the next delete waits for.
let running: Promise<void> = Promise.resolve();

const named = (connections: readonly Connection[]) =>
  connections.length === 1 ? connections[0].name : `${connections.length} connections`;

export const useUndoDeleteStore = create<UndoDeleteState>((set, get) => {
  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const startTimer = () => {
    stopTimer();
    timer = setTimeout(() => void commit(), UNDO_DELETE_MS);
  };

  /** Delete what is waiting, after any delete already under way. */
  const commit = (): Promise<void> => {
    stopTimer();
    const going = waiting;
    waiting = [];
    stoppedForwards = [];
    // Undo can no longer bring them back: it goes now, not once they are deleted.
    if (going.length > 0 && get().toast?.undo) set({ toast: null });
    running = running.then(async () => {
      if (going.length === 0) return;
      const failed: string[] = [];
      for (const conn of going) {
        try {
          // The store's delete: stops what is left, deletes, and counts the change.
          await useConnectionsStore.getState().deleteConnection(conn.id);
        } catch (e) {
          failed.push(`${conn.name} (${errorMessage(e)})`);
        }
        pendingDeleteIds.delete(conn.id);
      }
      // The list on screen did not change, so Git Sync would not ask again by itself.
      void useGitSyncStore.getState().fetchStatus();
      if (failed.length > 0) {
        // Not deleted: back on the lists, and said why, unless a newer delete is offering Undo.
        await useConnectionsStore.getState().fetchConnections();
        if (!get().toast?.undo) set({ toast: { message: `Could not delete ${failed.join(", ")}.`, undo: false } });
      }
    });
    return running;
  };
  setPendingDeleteFlusher(commit);

  return {
    toast: null,
    deleteWithUndo: async (connections) => {
      if (connections.length === 0) return;
      await commit();
      waiting = [...connections];
      for (const conn of connections) pendingDeleteIds.add(conn.id);
      useConnectionsStore.setState((state) => ({
        connections: state.connections.filter((c) => !pendingDeleteIds.has(c.id)),
      }));
      // Gone from the lists, gone from the picks: brought back, they come back unpicked.
      useConnectionSelectionStore.getState().clear();
      const ids = new Set(connections.map((c) => c.id));
      // A form open on one of them would save a connection about to go: it closes.
      const dialogs = useDialogsStore.getState();
      const formOn = dialogs.editingConn ?? dialogs.cloningConn;
      if (dialogs.connFormOpen && formOn && ids.has(formOn.id)) dialogs.setConnFormOpen(false);
      // A dropped terminal of one of them stops trying to come back; Retry is still there.
      const terminals = useTerminalsStore.getState();
      for (const pane of terminals.tabs.flatMap((t) => t.panes)) {
        if (pane.reconnect && pane.connection && ids.has(pane.connection.id)) {
          void terminals.cancelReconnect(pane.sessionId).catch(() => {});
        }
      }
      stoppedForwards = [
        ...new Set<string>(
          usePortForwardsStore
            .getState()
            .sessions.filter((s) => ids.has(s.connection.id) && !s.error)
            .map((s) => s.connection.id),
        ),
      ];
      await Promise.all(connections.map((c) => usePortForwardsStore.getState().stopForwardsOf(c.id)));
      // A failure of the delete before stays said, ahead of this one.
      const before = get().toast;
      const failure = before && !before.undo ? `${before.message} ` : "";
      set({ toast: { message: `${failure}Deleted ${named(connections)}.`, undo: true } });
      startTimer();
    },
    undo: async () => {
      // Too late: the delete has started (the toast is already going).
      if (waiting.length === 0) return;
      stopTimer();
      for (const conn of waiting) pendingDeleteIds.delete(conn.id);
      waiting = [];
      const restart = stoppedForwards;
      stoppedForwards = [];
      set({ toast: null });
      // Read again rather than put the old copies back: they may have changed meanwhile.
      await useConnectionsStore.getState().fetchConnections();
      // The forwards the delete stopped run again, as saved now.
      const saved = useConnectionsStore.getState().connections;
      for (const id of restart) {
        const conn = saved.find((c) => c.id === id);
        if (conn) void usePortForwardsStore.getState().startForward(conn).catch(() => {});
      }
    },
    flush: () => commit(),
    hold: (held) => {
      if (waiting.length === 0) return;
      if (held) stopTimer();
      else startTimer();
    },
    dismiss: () => {
      // Dismissing the Undo is choosing the delete: it is done now.
      if (get().toast?.undo) {
        void commit();
        return;
      }
      set({ toast: null });
    },
  };
});
