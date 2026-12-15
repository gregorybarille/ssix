import { useShallow } from "zustand/react/shallow";
import { connectionsUsing } from "@/lib/credentialUse";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/button";

/**
 * The question before a credential is deleted. One that connections still use
 * cannot be: the question lists them, each with an Edit that opens its form and
 * brings the question back once that form closes.
 */
export function DeleteCredentialConfirm() {
  const { credential, close, editThenAskAgain } = useDialogsStore(
    useShallow((s) => ({
      credential: s.confirmDeleteCred,
      close: s.setConfirmDeleteCred,
      editThenAskAgain: s.editConnectionThenDeleteCredential,
    })),
  );
  const connections = useConnectionsStore((s) => s.connections);
  const deleteCredential = useCredentialsStore((s) => s.deleteCredential);
  const users = credential ? connectionsUsing(connections, credential.id) : [];
  return (
    <ConfirmDialog
      open={!!credential}
      onOpenChange={(o) => !o && close(null)}
      title="Delete credential?"
      description={
        !credential ? null : users.length === 0 ? (
          <>
            Delete credential <strong>{credential.name}</strong>? This cannot be undone.
          </>
        ) : (
          <>
            <strong>{credential.name}</strong> is used by{" "}
            {users.length === 1 ? "a connection" : `${users.length} connections`}, so it cannot be
            deleted yet. Edit {users.length === 1 ? "it" : "each"} to use another credential: this
            question comes back when the form closes.
          </>
        )
      }
      confirmLabel="Delete credential"
      confirmDisabled={users.length > 0}
      variant="destructive"
      testId="confirm-delete-credential"
      onConfirm={async () => {
        if (credential) await deleteCredential(credential.id);
      }}
    >
      {credential && users.length > 0 && (
        <ul
          aria-label={`Connections using ${credential.name}`}
          className="max-h-52 space-y-1 overflow-y-auto"
          data-testid="confirm-delete-credential-users"
        >
          {users.map((conn) => (
            <li key={conn.id} className="flex items-center justify-between gap-2" data-name={conn.name}>
              <span className="min-w-0 truncate text-sm">{conn.name}</span>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Edit ${conn.name}`}
                onClick={() => editThenAskAgain(conn, credential)}
                data-testid="confirm-delete-credential-edit"
              >
                Edit
              </Button>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}
