import type { StateCreator } from "zustand";
import type { OpenMode } from "@/types";
import type { DialogsState } from "../useDialogsStore";

/** The connect picker (+ in the tab bar), and the command palette it is for Mod+K. */
export interface PickerSlice {
  pickerOpen: boolean;
  pickerMode: OpenMode;
  /** The picker ticks several connections, to open them as a broadcast group. */
  pickerGroup: boolean;
  /** It lists actions and snippets too. */
  pickerPalette: boolean;
  /** The broadcast group they join; a new one when absent. */
  pickerJoins?: number;
  openPicker: (mode?: OpenMode | "broadcast" | "palette", joins?: number) => void;
  setPickerOpen: (open: boolean) => void;
}

export const createPickerSlice: StateCreator<DialogsState, [], [], PickerSlice> = (set) => ({
  pickerOpen: false,
  pickerMode: "tab",
  pickerGroup: false,
  pickerPalette: false,
  // Not while it is open: the shortcut would turn a group being ticked into a single pick.
  openPicker: (mode = "tab", joins) =>
    set((s) =>
      s.pickerOpen
        ? {}
        : {
            pickerMode: mode === "broadcast" || mode === "palette" ? "tab" : mode,
            pickerPalette: mode === "palette",
            pickerGroup: mode === "broadcast",
            pickerJoins: mode === "broadcast" ? joins : undefined,
            pickerOpen: true,
          },
    ),
  setPickerOpen: (open) => set({ pickerOpen: open }),
});
