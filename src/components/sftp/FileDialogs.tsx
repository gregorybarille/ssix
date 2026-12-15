import { useShallow } from "zustand/react/shallow";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ConflictDialog } from "./ConflictDialog";
import { SingleFieldDialog } from "../ui/single-field-dialog";
import { requireFree, requireName } from "@/lib/fileNames";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSftpStore, type PaneSide } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

function whereLabel(side: PaneSide): string {
  return side === "local" ? "this computer" : "the server";
}

function deleteTitle(entries: FileEntry[]): string {
  return entries.length === 1 ? `Delete ${entries[0].name}?` : `Delete ${entries.length} items?`;
}

/**
 * The dialogs the panes open, and the question a conflicting transfer asks.
 * Rename and Permissions are not here: they change the row in place (`RowField`).
 */
export function FileDialogs() {
  const { dialog, setDialog, mkdir, mkfile, remove, resolveConflict } = useSftpStore(
    useShallow((s) => ({
      dialog: s.dialog,
      setDialog: s.setDialog,
      mkdir: s.mkdir,
      mkfile: s.mkfile,
      remove: s.remove,
      resolveConflict: s.resolveConflict,
    })),
  );
  // One question at a time: answering this one brings up the next.
  const conflicted = useSftpStore((s) => s.transfers.find((t) => t.status === "conflict"));
  const othersPending = useSftpStore((s) =>
    s.transfers.some(
      (t) => t !== conflicted && (t.status === "running" || t.status === "conflict"),
    ),
  );
  const connections = useConnectionsStore((s) => s.connections);
  const close = () => setDialog(null);
  // Where what would be replaced is: the transfer's own server, not the one shown now.
  const conflictPlace =
    conflicted?.input.direction === "download"
      ? "this computer"
      : (connections.find((c) => c.id === conflicted?.input.connection_id)?.name ?? "the server");

  return (
    <>
      {(dialog?.kind === "mkdir" || dialog?.kind === "mkfile") && (
        <SingleFieldDialog
          // A new dialog for the other kind, should one replace the other.
          key={dialog.kind}
          idPrefix="files-name"
          title={dialog.kind === "mkdir" ? "New folder" : "New file"}
          description={`Create ${dialog.kind === "mkdir" ? "a folder" : "an empty file"} in ${dialog.dir} on ${whereLabel(dialog.side)}.`}
          label="Name"
          submitLabel="Create"
          onSubmit={(text) => {
            // The listing knows the folder only while the pane still shows it.
            const pane = useSftpStore.getState()[dialog.side];
            const taken = pane.path === dialog.dir ? pane.entries : [];
            const create = dialog.kind === "mkdir" ? mkdir : mkfile;
            return create(dialog.side, dialog.dir, requireFree(requireName(text, dialog.side), taken));
          }}
          // Only this dialog: the panel is not modal, so a slow create can end after
          // another dialog was opened, which must stay.
          onClose={() => useSftpStore.getState().dialog === dialog && close()}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && close()}
          title={deleteTitle(dialog.entries)}
          description={`This permanently deletes it from ${whereLabel(dialog.side)}, with everything inside any folder. Symbolic links are removed, not what they point to.`}
          confirmLabel={
            dialog.entries.length > 1
              ? `Delete ${dialog.entries.length} items`
              : { dir: "Delete folder", file: "Delete file", symlink: "Delete link", other: "Delete item" }[
                  dialog.entries[0].kind
                ]
          }
          variant="destructive"
          onConfirm={() => remove(dialog.side, dialog.entries)}
          testId="files-delete-confirm"
        />
      )}
      {/* Never over another dialog: a click meant for it could land on Replace. */}
      {conflicted?.conflict && !dialog && (
        <ConflictDialog
          key={conflicted.id}
          transfer={{ ...conflicted, conflict: conflicted.conflict }}
          place={conflictPlace}
          othersPending={othersPending}
          onAnswer={(answer, forOthers) => void resolveConflict(conflicted.id, answer, forOthers)}
        />
      )}
    </>
  );
}
