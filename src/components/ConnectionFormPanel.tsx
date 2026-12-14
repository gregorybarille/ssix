import { memo } from "react";
import { useShallow } from "zustand/react/shallow";
import { isForwardType } from "@/lib/sshTerms";
import { useViewStore } from "@/store/useViewStore";
import { ConnectionForm } from "./ConnectionForm";
import { useDialogsStore } from "@/store/useDialogsStore";
import type { Connection, ConnectionInput, Credential } from "@/types";

/** What saving the connection form does, handed down from `App`. */
export interface ConnectionFormHandlers {
  onSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCloneSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCreateCredential: (data: Omit<Credential, "id">) => Promise<Credential>;
  onDiscardCredential: (id: string) => Promise<void>;
}

/**
 * The connection form, driven by the dialogs store: new, edit or clone, beside
 * the list of the view it was opened from. Connections and Port forwards each
 * mount it; only one view is on screen at a time, so one form is. Memoized:
 * Port forwards redraws every second while a forward carries traffic.
 */
export const ConnectionFormPanel = memo(function ConnectionFormPanel({
  credentials,
  onSubmit,
  onCloneSubmit,
  onCreateCredential,
  onDiscardCredential,
}: ConnectionFormHandlers & { credentials: Credential[] }) {
  const dialogs = useDialogsStore(
    useShallow((s) => ({
      connFormOpen: s.connFormOpen,
      editingConn: s.editingConn,
      cloningConn: s.cloningConn,
      newConnType: s.newConnType,
      setConnFormOpen: s.setConnFormOpen,
    })),
  );
  return (
    <ConnectionForm
      open={dialogs.connFormOpen}
      onOpenChange={dialogs.setConnFormOpen}
      connection={dialogs.cloningConn ?? dialogs.editingConn}
      credentials={credentials}
      onSubmit={async (data) => {
        const { connFormOpening, connFormSaved } = useDialogsStore.getState();
        await (dialogs.cloningConn ? onCloneSubmit : onSubmit)(data);
        connFormSaved(connFormOpening);
        // Saved as a kind Port forwards does not list: shown where it is listed.
        const view = useViewStore.getState();
        if (view.view === "forwards" && !isForwardType(data.type)) view.setView("connections");
      }}
      onCreateCredential={onCreateCredential}
      onDiscardCredential={onDiscardCredential}
      isClone={!!dialogs.cloningConn}
      initialType={dialogs.newConnType}
    />
  );
});
