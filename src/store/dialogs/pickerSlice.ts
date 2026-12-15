import type { StateCreator } from "zustand";
import type { OpenMode } from "@/types";
import type { DialogsState } from "../useDialogsStore";

/** The connect picker (Mod+K, + in the tab bar): how it opens its choice. */
export interface PickerSlice {
  pickerOpen: boolean;
  pickerMode: OpenMode;
  /** The picker ticks several connections, to open them as a broadcast group. */
  pickerGroup: boolean;
  /** The broadcast group they join; a new one when absent. */
  pickerJoins?: number;
  openPicker: (mode?: OpenMode | "broadcast", joins?: number) => void;
  setPickerOpen: (open: boolean) => void;
}

export const createPickerSlice: StateCreator<DialogsState, [], [], PickerSlice> = (set) => ({
  pickerOpen: false,
  pickerMode: "tab",
  pickerGroup: false,
  // Not while it is open: the shortcut would turn a group being ticked into a single pick.
  openPicker: (mode = "tab", joins) =>
    set((s) =>
      s.pickerOpen
        ? {}
        : {
            pickerMode: mode === "broadcast" ? "tab" : mode,
            pickerGroup: mode === "broadcast",
            pickerJoins: mode === "broadcast" ? joins : undefined,
            pickerOpen: true,
          },
    ),
  setPickerOpen: (open) => set({ pickerOpen: open }),
});
