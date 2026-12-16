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
   * Registered by the open editor (see `useLeaveViewGuard`): leaving its
   * view goes through it, so unsaved changes are not dropped silently.
   */
  leaveGuard: FormSwitchGuard | null;
  /** `onChanged` runs once the view has changed: never, if the user keeps editing. */
  setView: (view: NavItem, onChanged?: () => void) => void;
  setLeaveGuard: (guard: FormSwitchGuard | null) => void;
  /** The tab Settings shows: the one it was left on, while the app runs. */
  settingsTab: string;
  /** The id of a field Settings gives the keyboard to once it shows. */
  settingsField: string | null;
  setSettingsTab: (tab: string) => void;
  openSettings: (tab: string, field?: string) => void;
}

export const useViewStore = create<ViewState>((set, get) => ({
  view: "connections",
  leaveGuard: null,
  setView: (view, onChanged) => {
    const { view: current, leaveGuard } = get();
    const change = () => {
      set({ view });
      onChanged?.();
    };
    if (view !== current && leaveGuard) leaveGuard(change);
    else change();
  },
  setLeaveGuard: (leaveGuard) => set({ leaveGuard }),
  settingsTab: "appearance",
  settingsField: null,
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  openSettings: (settingsTab, field) =>
    get().setView("settings", () => set({ settingsTab, settingsField: field ?? null })),
}));
