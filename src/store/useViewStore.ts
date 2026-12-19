import { create } from "zustand";
import type { NavItem } from "@/lib/views";
import type { FormSwitchGuard } from "@/store/useDialogsStore";

/**
 * View state was a single `useState` in App.tsx that
 * every store-bound action had to mutate via callbacks. Promoting it
 * to its own tiny store lets terminal/port forward/dialog stores switch
 * views directly without prop-drilling setters or wiring custom
 * events back to App.
 */
interface ViewState {
  view: NavItem;
  /**
   * Registered by each open editor (see `useLeaveViewGuard`): leaving the
   * view goes through every one in turn, so unsaved changes are not
   * dropped silently. Two can be open at once (bulk edit and the form).
   */
  leaveGuards: FormSwitchGuard[];
  /** `onChanged` runs once the view has changed: never, if the user keeps editing. */
  setView: (view: NavItem, onChanged?: () => void) => void;
  addLeaveGuard: (guard: FormSwitchGuard) => void;
  removeLeaveGuard: (guard: FormSwitchGuard) => void;
  /** The tab Settings shows: the one it was left on, while the app runs. */
  settingsTab: string;
  /** The id of a field Settings gives the keyboard to once it shows. */
  settingsField: string | null;
  setSettingsTab: (tab: string) => void;
  openSettings: (tab: string, field?: string) => void;
}

export const useViewStore = create<ViewState>((set, get) => ({
  view: "connections",
  leaveGuards: [],
  setView: (view, onChanged) => {
    const { view: current, leaveGuards } = get();
    const change = () => {
      set({ view });
      onChanged?.();
    };
    if (view === current) return change();
    // Each guard's proceed asks the next; any guard's Keep stops the switch.
    const guards = [...leaveGuards];
    const next = (i: number) => (i < guards.length ? guards[i](() => next(i + 1)) : change());
    next(0);
  },
  addLeaveGuard: (guard) => set((s) => ({ leaveGuards: [...s.leaveGuards, guard] })),
  removeLeaveGuard: (guard) => set((s) => ({ leaveGuards: s.leaveGuards.filter((g) => g !== guard) })),
  settingsTab: "appearance",
  settingsField: null,
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  openSettings: (settingsTab, field) =>
    get().setView("settings", () => set({ settingsTab, settingsField: field ?? null })),
}));
