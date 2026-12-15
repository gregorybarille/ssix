import type { StateCreator } from "zustand";
import type { Connection, Credential } from "@/types";
import type { ClosePaneTarget, DialogsState, TagActionKind } from "../useDialogsStore";
import { sameTarget, stillOpen } from "./shared";

/** The questions asked before acting: deletes, closing terminals, a group's action. */
export interface ConfirmSlice {
  confirmDeleteConn: Connection | null;
  confirmDeleteCred: Credential | null;
  // What "Close terminal?" will close on confirm: one pane, or every
  // pane of a split tab. `name` is the human label shown in the prompt.
  /** The question on screen. Both panes of a split can end at once: the rest wait here. */
  confirmClosePane: ClosePaneTarget | null;
  closePaneQueue: ClosePaneTarget[];
  /** Counts the questions that took over from an answered one. */
  closePaneTurn: number;
  // Tag-group bulk action confirmation. We always confirm before
  // running Connect-all or SCP-all on a tag group regardless of
  // host count — these actions can spawn dozens of SSH sessions
  // or transfer files to many hosts in one click, so a misclick
  // is genuinely costly. The payload carries the action kind plus
  // the connection snapshot, and the App resolves it on confirm.
  confirmTagAction: {
    kind: TagActionKind;
    label: string;
    connections: Connection[];
    /** Picked in the list rather than sharing a tag: no tag to name. */
    selection?: boolean;
    /** The connections of a folder, `label` its path. */
    folder?: boolean;
    /** One connection, from its row's menu: named, not counted. */
    row?: boolean;
  } | null;
  setConfirmDeleteConn: (conn: Connection | null) => void;
  setConfirmDeleteCred: (cred: Credential | null) => void;
  /** Ask about closing this, once, and after any question already waiting. */
  askClosePane: (target: ClosePaneTarget) => void;
  /** The question on screen is settled: on to the next one about something still open. */
  closePaneAnswered: () => void;
  setConfirmTagAction: (
    payload:
      | {
          kind: TagActionKind;
          label: string;
          connections: Connection[];
          selection?: boolean;
          folder?: boolean;
          row?: boolean;
        }
      | null,
  ) => void;
}

export const createConfirmSlice: StateCreator<DialogsState, [], [], ConfirmSlice> = (set) => ({
  confirmDeleteConn: null,
  confirmDeleteCred: null,
  confirmClosePane: null,
  closePaneQueue: [],
  closePaneTurn: 0,
  confirmTagAction: null,
  setConfirmDeleteConn: (conn) => set({ confirmDeleteConn: conn }),
  setConfirmDeleteCred: (cred) => set({ confirmDeleteCred: cred }),
  askClosePane: (target) =>
    set((state) => {
      if (!state.confirmClosePane) return { confirmClosePane: target };
      const asked = [state.confirmClosePane, ...state.closePaneQueue];
      if (asked.some((other) => sameTarget(other, target))) return state;
      return { closePaneQueue: [...state.closePaneQueue, target] };
    }),
  closePaneAnswered: () =>
    set((state) => {
      const [next, ...rest] = state.closePaneQueue.filter(stillOpen);
      return {
        confirmClosePane: next ?? null,
        closePaneQueue: rest,
        closePaneTurn: state.closePaneTurn + (next ? 1 : 0),
      };
    }),
  setConfirmTagAction: (payload) => set({ confirmTagAction: payload }),
});
