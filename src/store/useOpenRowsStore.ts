import { create } from "zustand";

/**
 * The connection rows whose details are shown, by id. Kept apart from the rows so
 * that opening one redraws that row alone, and the lists' keys can open them.
 */
interface OpenRowsState {
  open: ReadonlySet<string>;
  /** Shows or hides one row's details; `show` left out turns it over. */
  toggle: (id: string, show?: boolean) => void;
}

export const useOpenRowsStore = create<OpenRowsState>((set) => ({
  open: new Set(),
  toggle: (id, show) =>
    set((state) => {
      const shown = show ?? !state.open.has(id);
      if (shown === state.open.has(id)) return {};
      const open = new Set(state.open);
      if (shown) open.add(id);
      else open.delete(id);
      return { open };
    }),
}));
