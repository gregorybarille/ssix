import { create } from "zustand";

/**
 * The connections picked in the list with Ctrl/Cmd-click and Shift-click, for
 * the actions on several at once. A plain click still connects.
 */
interface ConnectionSelectionState {
  selected: ReadonlySet<string>;
  /** Where a Shift-click range starts: the last row picked or unpicked alone. */
  anchor: string | null;
  /** Ctrl/Cmd-click: in or out of the selection. */
  toggle: (id: string) => void;
  /** Shift-click: every row from the anchor to `id`, in the order shown. */
  extend: (id: string, shown: readonly string[]) => void;
  set: (ids: readonly string[]) => void;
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
    const { anchor, selected } = get();
    const from = anchor ? shown.indexOf(anchor) : -1;
    const to = shown.indexOf(id);
    if (from < 0 || to < 0) {
      get().toggle(id);
      return;
    }
    const [start, end] = from < to ? [from, to] : [to, from];
    set({ selected: new Set([...selected, ...shown.slice(start, end + 1)]) });
  },
  set: (ids) => set({ selected: new Set(ids), anchor: ids[ids.length - 1] ?? null }),
  clear: () => set({ selected: new Set(), anchor: null }),
}));

/** What a click on a row does with its modifier: pick it, or nothing (connect). */
export function selectionClick(
  e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  id: string,
  shown: readonly string[],
): boolean {
  const store = useConnectionSelectionStore.getState();
  if (e.shiftKey) {
    store.extend(id, shown);
    return true;
  }
  if (e.ctrlKey || e.metaKey) {
    store.toggle(id);
    return true;
  }
  return false;
}
