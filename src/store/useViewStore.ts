import { create } from "zustand";
import type { NavItem } from "@/lib/views";

/**
 * Asks before the view changes; `proceed` goes on, with what closes the
 * editor once every guard has agreed (none closes if a later one keeps).
 */
export type LeaveGuard = (proceed: (close?: () => void) => void) => void;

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
  leaveGuards: LeaveGuard[];
  /** `onChanged` runs once the view has changed: never, if the user keeps editing. */
  setView: (view: NavItem, onChanged?: () => void) => void;
  addLeaveGuard: (guard: LeaveGuard) => void;
  removeLeaveGuard: (guard: LeaveGuard) => void;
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
    // Each guard's proceed asks the next; any guard's Keep stops the switch,
    // and leaves open the editors whose changes were already let go.
    const guards = [...leaveGuards];
    const closes: (() => void)[] = [];
    const next = (i: number) => {
      if (i < guards.length)
        return guards[i]((close) => {
          if (close) closes.push(close);
          next(i + 1);
        });
      for (const close of closes) close();
      change();
    };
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
