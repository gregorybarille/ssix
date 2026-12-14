import { create } from "zustand";

/** The connections the bulk edit panel edits; null while it is closed. */
export const useBulkEditStore = create<{
  ids: string[] | null;
  open: (ids: string[]) => void;
  close: () => void;
}>((set) => ({
  ids: null,
  open: (ids) => set({ ids }),
  close: () => set({ ids: null }),
}));
