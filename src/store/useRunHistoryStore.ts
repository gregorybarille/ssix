import { create } from "zustand";
import type { RunInput, RunRecord } from "@/types";
import { runAsync } from "@/lib/asyncAction";
import { invoke } from "@/lib/tauri";

interface RunHistoryState {
  /** The Run history panel is open. */
  open: boolean;
  /** Newest first, without what they printed: `get_run` has it. */
  runs: RunRecord[];
  isLoading: boolean;
  /** Why the last `fetchRuns` failed. */
  error: string | null;
  fetchRuns: () => Promise<void>;
  /** Keep a run that ended. */
  recordRun: (run: RunInput) => Promise<void>;
  deleteRun: (id: string) => Promise<void>;
  clearRuns: () => Promise<void>;
}

export const useRunHistoryStore = create<RunHistoryState>((set, get) => ({
  open: false,
  runs: [],
  isLoading: false,
  error: null,

  fetchRuns: () =>
    runAsync(set, async () => {
      set({ runs: await invoke<RunRecord[]>("get_runs") });
    }).then(() => undefined),

  recordRun: async (run) => {
    await invoke("record_run", { run });
    // Also what the Run panel suggests.
    await get().fetchRuns();
  },

  deleteRun: async (id) => {
    await invoke("delete_run", { id });
    set((state) => ({ runs: state.runs.filter((r) => r.id !== id) }));
  },

  clearRuns: async () => {
    try {
      await invoke("clear_runs");
      set({ runs: [] });
    } catch (err) {
      // Some may be gone: show what is left.
      await get().fetchRuns();
      throw err;
    }
  },
}));
