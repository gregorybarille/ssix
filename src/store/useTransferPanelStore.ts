import { create } from "zustand";

/**
 * Which import or export panel of Connections is open. A store, so an empty
 * list can open "From an SSH config file…" too; the header's Import menu
 * mounts the panels and closes them when the view goes.
 */
export const useTransferPanelStore = create<{
  open: "config" | "json" | "export" | null;
  setOpen: (open: "config" | "json" | "export" | null) => void;
}>((set) => ({ open: null, setOpen: (open) => set({ open }) }));
