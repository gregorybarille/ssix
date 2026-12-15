import { useEffect } from "react";
import { create } from "zustand";
import { createConfirmSlice, type ConfirmSlice } from "./dialogs/confirmSlice";
import { createFormsSlice, type FormsSlice } from "./dialogs/formsSlice";
import { createPickerSlice, type PickerSlice } from "./dialogs/pickerSlice";
import { createScpSlice, type ScpSlice } from "./dialogs/scpSlice";

/** What a tag group's confirmation does with the hosts left ticked. */
export type TagActionKind = "connect" | "broadcast" | "scp" | "disconnect" | "delete";

export type ClosePaneTarget =
  | { kind: "pane"; sessionId: string; name: string }
  | { kind: "tab"; tabId: string; name: string }
  /** Several tabs closed with one menu action, and so asked about once. */
  | { kind: "tabs"; tabIds: string[] };

export type FormSwitchGuard = (proceed: () => void) => void;

/**
 * Which dialogs and side panels are open, and on what. One store, built from a
 * slice per flow in `./dialogs/`: the forms, the connect picker, the SCP dialogs
 * and the confirmations.
 */
export type DialogsState = FormsSlice & PickerSlice & ScpSlice & ConfirmSlice;

export const useDialogsStore = create<DialogsState>()((...a) => ({
  ...createFormsSlice(...a),
  ...createPickerSlice(...a),
  ...createScpSlice(...a),
  ...createConfirmSlice(...a),
}));

/** Hold the SCP dialogs on their target for as long as `busy` is true. */
export function useHoldScpTarget(busy: boolean) {
  const setScpBusy = useDialogsStore((s) => s.setScpBusy);
  useEffect(() => {
    if (!busy) return;
    setScpBusy(true);
    return () => setScpBusy(false);
  }, [busy, setScpBusy]);
}
