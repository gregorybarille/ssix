import { create } from "zustand";

/**
 * The connections picked, as files are in a file manager: a click picks one row,
 * Ctrl/Cmd-click or Space adds or takes out one, Shift-click picks a range.
 */
interface ConnectionSelectionState {
  selected: ReadonlySet<string>;
  /** Where a Shift-click range starts: the last row picked or unpicked alone. */
  anchor: string | null;
  /** Ctrl/Cmd-click: in or out of the selection. */
  toggle: (id: string) => void;
  /** Shift-click: the rows from the anchor to `id`, in the order shown, and no other. */
  extend: (id: string, shown: readonly string[]) => void;
  set: (ids: readonly string[]) => void;
  /** Let go of these, picked or not (rows a folder hid as it closed). */
  removeMany: (ids: readonly string[]) => void;
  clear: () => void;
}

export const useConnectionSelectionStore = create<ConnectionSelectionState>((set, get) => ({
  selected: new Set(),
  anchor: null,
  toggle: (id) =>
    set((state) => {
      const selected = new Set(state.selected);
      if (!selected.delete(id)) selected.add(id);
      return { selected, anchor: id };
    }),
  extend: (id, shown) => {
    const { anchor } = get();
    const from = anchor ? shown.indexOf(anchor) : -1;
    const to = shown.indexOf(id);
    if (from < 0 || to < 0) {
      get().set([id]);
      return;
    }
    const [start, end] = from < to ? [from, to] : [to, from];
    set({ selected: new Set(shown.slice(start, end + 1)) });
  },
  set: (ids) => set({ selected: new Set(ids), anchor: ids[ids.length - 1] ?? null }),
  removeMany: (ids) =>
    set((state) => {
      if (!ids.some((id) => state.selected.has(id))) return {};
      const selected = new Set(state.selected);
      ids.forEach((id) => selected.delete(id));
      return { selected, anchor: state.anchor && ids.includes(state.anchor) ? null : state.anchor };
    }),
  clear: () => set({ selected: new Set(), anchor: null }),
}));

/**
 * The selection's keys in a list: Escape lets go of the rows picked, Ctrl/Cmd+A
 * picks them all. True when it took the key, so nothing else hears it.
 */
export function selectionKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  shown: readonly string[],
): boolean {
  const store = useConnectionSelectionStore.getState();
  if (e.key === "Escape" && store.selected.size > 0) {
    store.clear();
    return true;
  }
  if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    store.set(shown);
    return true;
  }
  return false;
}

/** A click on a row: it alone, or what its modifier says. */
export function selectionClick(
  e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  id: string,
  shown: readonly string[],
): void {
  const store = useConnectionSelectionStore.getState();
  if (e.shiftKey) store.extend(id, shown);
  else if (e.ctrlKey || e.metaKey) store.toggle(id);
  else store.set([id]);
}
