import type { StateCreator } from "zustand";
import type { Connection } from "@/types";
import type { DialogsState } from "../useDialogsStore";

/** The SCP dialogs, for one connection or a group of them. */
export interface ScpSlice {
  scpConnection: Connection | null;
  scpOpen: boolean;
  /** A transfer is running: its dialog keeps its target, so its outcome is shown. */
  scpBusy: boolean;
  setScpBusy: (busy: boolean) => void;
  // Bulk SCP dialog (operates on a tag group's connection set).
  // We deliberately store the connection list verbatim rather than
  // a tag key — the tags view computes the membership at click
  // time, and the dialog should freeze that snapshot for the
  // duration of the transfer (tags edited mid-batch shouldn't
  // change which hosts get hit).
  bulkScpOpen: boolean;
  bulkScpConnections: Connection[];
  bulkScpLabel: string;
  openScp: (conn: Connection) => void;
  setScpOpen: (open: boolean) => void;
  openBulkScp: (label: string, connections: Connection[]) => void;
  setBulkScpOpen: (open: boolean) => void;
}

export const createScpSlice: StateCreator<DialogsState, [], [], ScpSlice> = (set) => ({
  scpConnection: null,
  scpOpen: false,
  scpBusy: false,
  setScpBusy: (scpBusy) => set({ scpBusy }),
  bulkScpOpen: false,
  bulkScpConnections: [],
  bulkScpLabel: "",
  openScp: (conn) => set((s) => (s.scpBusy ? s : { scpConnection: conn, scpOpen: true })),
  setScpOpen: (open) => set({ scpOpen: open }),
  openBulkScp: (label, connections) =>
    set((s) =>
      s.scpBusy
        ? s
        : {
            bulkScpOpen: true,
            bulkScpLabel: label,
            bulkScpConnections: connections,
          },
    ),
  setBulkScpOpen: (open) =>
    set(
      open
        ? { bulkScpOpen: true }
        : { bulkScpOpen: false, bulkScpConnections: [], bulkScpLabel: "" },
    ),
});
