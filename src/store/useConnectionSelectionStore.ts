import { create } from "zustand";

/**
 * The connections picked in the list with Ctrl/Cmd-click and Shift-click, for
 * the actions on several at once. A plain click still connects, except in
 * Select mode, where it picks too and each row shows a tick box.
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
  /**
   * A whole group (a tag's tile): all in when any is out, else all out, except
   * `keep`: those another picked group holds stay picked with it.
   */
  toggleMany: (ids: readonly string[], keep?: ReadonlySet<string>) => void;
  /** Let go of these, picked or not (rows a folder hid as it closed). */
  removeMany: (ids: readonly string[]) => void;
  clear: () => void;
  /** Select mode: a plain click picks a row rather than connecting. */
  selecting: boolean;
  /** Turning it off lets go of the rows picked too. */
  setSelecting: (on: boolean) => void;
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
  toggleMany: (ids, keep) =>
    set((state) => {
      const selected = new Set(state.selected);
      if (ids.every((id) => selected.has(id))) ids.forEach((id) => keep?.has(id) || selected.delete(id));
      else ids.forEach((id) => selected.add(id));
      return { selected, anchor: null };
    }),
  removeMany: (ids) =>
    set((state) => {
      if (!ids.some((id) => state.selected.has(id))) return {};
      const selected = new Set(state.selected);
      ids.forEach((id) => selected.delete(id));
      return { selected, anchor: state.anchor && ids.includes(state.anchor) ? null : state.anchor };
    }),
  clear: () => set({ selected: new Set(), anchor: null }),
  selecting: false,
  setSelecting: (on) => set(on ? { selecting: true } : { selecting: false, selected: new Set(), anchor: null }),
}));

/**
 * Escape in a list: lets go of the rows picked, then leaves Select mode. True
 * when it did one, so nothing else hears the key.
 */
export function escapeSelection(): boolean {
  const store = useConnectionSelectionStore.getState();
  if (store.selected.size > 0) {
    store.clear();
    return true;
  }
  if (store.selecting) {
    store.setSelecting(false);
    return true;
  }
  return false;
}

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
  if (e.ctrlKey || e.metaKey || store.selecting) {
    store.toggle(id);
    return true;
  }
  return false;
}
