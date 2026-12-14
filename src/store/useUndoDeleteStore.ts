import { create } from "zustand";
import { errorMessage } from "@/lib/errors";
import { invoke } from "@/lib/tauri";
import { pendingDeleteIds } from "@/lib/pendingDeletes";
import type { Connection } from "@/types";
import { useConnectionsStore } from "./useConnectionsStore";
import { usePortForwardsStore } from "./usePortForwardsStore";

/** How long Undo is offered before the connections are deleted for good. */
export const UNDO_DELETE_MS = 8000;

interface UndoDeleteState {
  /** What the toast offers to bring back, or why the delete failed. */
  toast: { message: string; undo: boolean } | null;
  /**
   * Take the connections off the lists at once and delete them once Undo has
   * been offered for {@link UNDO_DELETE_MS}. Their port forwards stop now: the
   * row with their Stop button is gone. A delete already waiting goes first.
   */
  deleteWithUndo: (connections: readonly Connection[]) => Promise<void>;
  /** Bring them back: nothing was deleted yet. */
  undo: () => Promise<void>;
  /** Delete what is waiting now: the window is closing. */
  flush: () => Promise<void>;
  dismiss: () => void;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let waiting: Connection[] = [];

const named = (connections: readonly Connection[]) =>
  connections.length === 1 ? connections[0].name : `${connections.length} connections`;

export const useUndoDeleteStore = create<UndoDeleteState>((set, get) => {
  const commit = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const going = waiting;
    waiting = [];
    if (going.length === 0) return;
    set({ toast: null });
    const failed: string[] = [];
    for (const conn of going) {
      try {
        await invokeDelete(conn.id);
      } catch (e) {
        failed.push(`${conn.name}: ${errorMessage(e)}`);
      }
      pendingDeleteIds.delete(conn.id);
    }
    if (failed.length > 0) {
      // Not deleted: back on the lists, and said why.
      await useConnectionsStore.getState().fetchConnections();
      set({ toast: { message: `Could not delete ${failed.join("; ")}`, undo: false } });
    }
  };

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
      await Promise.all(connections.map((c) => usePortForwardsStore.getState().stopForwardsOf(c.id)));
      set({ toast: { message: `Deleted ${named(connections)}.`, undo: true } });
      timer = setTimeout(() => void commit(), UNDO_DELETE_MS);
    },
    undo: async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      for (const conn of waiting) pendingDeleteIds.delete(conn.id);
      waiting = [];
      set({ toast: null });
      // Read again rather than put the old copies back: they may have changed meanwhile.
      await useConnectionsStore.getState().fetchConnections();
    },
    flush: () => commit(),
    dismiss: () => {
      if (get().toast?.undo) return;
      set({ toast: null });
    },
  };
});

/** The backend delete, with its credential clean-up, as `deleteConnection` does it. */
async function invokeDelete(id: string): Promise<void> {
  await invoke("delete_connection", { id });
}
