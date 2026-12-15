import type { StateCreator } from "zustand";
import type { Connection, ConnectionType, Credential } from "@/types";
import type { NavItem } from "@/lib/views";
import { useViewStore } from "../useViewStore";
import type { DialogsState, FormSwitchGuard } from "../useDialogsStore";
import { guarded } from "./shared";

/** The connection and credential forms: which is open, on what, and what to do when it closes. */
export interface FormsSlice {
  connFormOpen: boolean;
  /**
   * Registered by the open connection form. The list stays visible beside
   * the form panel, so "Edit" on another row must not silently replace
   * unsaved changes.
   */
  connFormGuard: FormSwitchGuard | null;
  credFormGuard: FormSwitchGuard | null;
  setConnFormGuard: (guard: FormSwitchGuard | null) => void;
  setCredFormGuard: (guard: FormSwitchGuard | null) => void;
  /** Where the connection form goes back to when closed without a save; see `openEditConnection`. */
  connFormFrom: NavItem | null;
  /** Counts the connection form's openings, so a late save touches only its own. */
  connFormOpening: number;
  /** Its delete question comes back when the connection form closes; see `editConnectionThenDeleteCredential`. */
  deleteCredAfterEdit: Credential | null;
  editingConn: Connection | null;
  cloningConn: Connection | null;
  /** The kind a new connection's form starts on ("+ Forward" starts on a forward). */
  newConnType: ConnectionType;
  credFormOpen: boolean;
  editingCred: Credential | null;
  /** `from` as for editing; `type` the kind the form starts on, direct by default. */
  openNewConnection: (from?: NavItem, type?: ConnectionType) => void;
  /**
   * `from`: the view the form was opened from, outside Connections. Closing it
   * without a save goes back there; a save stays in Connections.
   */
  openEditConnection: (conn: Connection, from?: NavItem) => void;
  /**
   * From the delete question of a credential in use: edit one of the connections
   * that use it, and ask again once that form closes, saved or not.
   */
  editConnectionThenDeleteCredential: (conn: Connection, cred: Credential) => void;
  openCloneConnection: (conn: Connection, from?: NavItem) => void;
  /** The form opened as `opening` saved: closing it now stays in Connections. */
  connFormSaved: (opening: number) => void;
  setConnFormOpen: (open: boolean) => void;
  openNewCredential: () => void;
  openEditCredential: (cred: Credential) => void;
  setCredFormOpen: (open: boolean) => void;
}

export const createFormsSlice: StateCreator<DialogsState, [], [], FormsSlice> = (set, get) => ({
  connFormOpen: false,
  connFormGuard: null,
  credFormGuard: null,
  setConnFormGuard: (guard) => set({ connFormGuard: guard }),
  setCredFormGuard: (guard) => set({ credFormGuard: guard }),
  connFormFrom: null,
  connFormOpening: 0,
  deleteCredAfterEdit: null,
  editingConn: null,
  cloningConn: null,
  newConnType: "direct",
  credFormOpen: false,
  editingCred: null,
  openNewConnection: (from, type = "direct") =>
    guarded(get().connFormOpen, get().connFormGuard, () =>
      set((s) => ({
        editingConn: null,
        cloningConn: null,
        newConnType: type,
        connFormOpen: true,
        connFormFrom: from ?? null,
        connFormOpening: s.connFormOpening + 1,
        deleteCredAfterEdit: null,
      })),
    ),
  openEditConnection: (conn, from) =>
    guarded(get().connFormOpen, get().connFormGuard, () =>
      set((s) => ({
        editingConn: conn,
        cloningConn: null,
        connFormOpen: true,
        connFormFrom: from ?? null,
        connFormOpening: s.connFormOpening + 1,
        // Edit pressed again on the connection being edited changes nothing.
        deleteCredAfterEdit:
          s.connFormOpen && s.editingConn?.id === conn.id ? s.deleteCredAfterEdit : null,
      })),
    ),
  editConnectionThenDeleteCredential: (conn, cred) => {
    set({ confirmDeleteCred: null });
    // Through the leave guard: a credential form open beside the list may hold unsaved changes.
    useViewStore.getState().setView("connections", () => {
      get().openEditConnection(conn);
      // Only if the form did open for it: an open form the user keeps editing stays.
      if (get().editingConn === conn) set({ deleteCredAfterEdit: cred });
    });
  },
  openCloneConnection: (conn, from) =>
    guarded(get().connFormOpen, get().connFormGuard, () =>
      set((s) => ({
        cloningConn: conn,
        editingConn: null,
        connFormOpen: true,
        connFormFrom: from ?? null,
        connFormOpening: s.connFormOpening + 1,
        deleteCredAfterEdit: null,
      })),
    ),
  connFormSaved: (opening) => {
    if (get().connFormOpening === opening) set({ connFormFrom: null });
  },
  setConnFormOpen: (open) => {
    if (open) {
      set({ connFormOpen: true });
      return;
    }
    const { connFormFrom: from, deleteCredAfterEdit: askAgain } = get();
    set({
      connFormOpen: false,
      editingConn: null,
      cloningConn: null,
      connFormFrom: null,
      deleteCredAfterEdit: null,
    });
    if (askAgain) {
      // The credential this edit was for: its delete question again, after a save
      // too. Once what closed the form is done: a change of view closes it first,
      // and the question does not follow the user to the view they picked.
      queueMicrotask(() => {
        if (get().connFormOpen || useViewStore.getState().view !== "connections") return;
        set({ confirmDeleteCred: askAgain });
        useViewStore.setState({ view: "credentials" });
      });
      return;
    }
    // Straight to it: the form is closing, so its leave guard has nothing to ask.
    // A view the user picked meanwhile is set after this, and wins.
    if (from) useViewStore.setState({ view: from });
  },
  openNewCredential: () =>
    guarded(get().credFormOpen, get().credFormGuard, () =>
      set({ editingCred: null, credFormOpen: true }),
    ),
  openEditCredential: (cred) =>
    guarded(get().credFormOpen, get().credFormGuard, () =>
      set({ editingCred: cred, credFormOpen: true }),
    ),
  setCredFormOpen: (open) =>
    set(open ? { credFormOpen: true } : { credFormOpen: false, editingCred: null }),
});
