import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, BUTTON_ROW } from "../ui/button";
import { ErrorBanner } from "../ui/error-banner";
import { FieldError, invalidAria } from "@/components/connections/ConnectionFormFields";
import { Textarea } from "../ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { formatModified, formatSize } from "@/lib/sftp";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import {
  EDIT_TEXT_LIMIT,
  draftChanged,
  useSftpStore,
  type EditState,
} from "@/store/useSftpStore";

/** How often to look at the temporary copy for the editor's changes. */
const POLL_MS = 2_000;

function statusLine(edit: EditState): string {
  if (edit.saving) return "Uploading…";
  if (draftChanged(edit)) return "Changed here, not uploaded yet.";
  // The panel's text box holds the work: uploading writes the copy again.
  if (edit.missing && !inPanel(edit)) {
    return "The temporary copy is gone, so there is nothing left to upload.";
  }
  if (edit.modified) {
    return inPanel(edit) ? "Changed, not uploaded yet." : "Changed in your editor, not uploaded yet.";
  }
  if (edit.savedAt) return "Uploaded. The server has your latest changes.";
  return "No changes yet.";
}

function remoteChangeText(change: NonNullable<EditState["remoteChange"]>): string {
  if (change.deleted) {
    return "The file was deleted on the server after you opened it. Overwriting creates it again from your copy.";
  }
  const when = formatModified(change.modified);
  const size = change.size === null ? "" : formatSize(change.size);
  const details = [when, size].filter(Boolean).join(", ");
  return `The file on the server changed after you opened it${details ? ` (${details})` : ""}. Overwriting loses those changes.`;
}

/** Edited in the panel's text box, not handed to the user's own editor. */
const inPanel = (edit: EditState) => !edit.external && edit.draft !== null;

/** The panel's text is over the limit the backend takes: said under the box, before Upload. */
function draftError(edit: EditState): string | undefined {
  if (!inPanel(edit) || edit.draft === null) return undefined;
  const bytes = new TextEncoder().encode(edit.draft).length + (edit.crlf ? edit.draft.split("\n").length - 1 : 0);
  return bytes > EDIT_TEXT_LIMIT
    ? `Too long for this panel (the limit is ${EDIT_TEXT_LIMIT / (1024 * 1024)} MiB): shorten it to upload it.`
    : undefined;
}

/**
 * A file being edited in the panel's text box, or in the user's own editor. Both
 * change a temporary copy only; nothing reaches the server until Upload, and an
 * upload over a file someone else changed asks first.
 */
export function EditPanel() {
  const {
    edit,
    pollEdit,
    openInEditor,
    setEditDraft,
    saveEdit,
    closeEdit,
    closeEditUnlessModified,
    dismissRemoteChange,
  } = useSftpStore(
    useShallow((s) => ({
      edit: s.edit,
      pollEdit: s.pollEdit,
      openInEditor: s.openInEditor,
      setEditDraft: s.setEditDraft,
      saveEdit: s.saveEdit,
      closeEdit: s.closeEdit,
      closeEditUnlessModified: s.closeEditUnlessModified,
      dismissRemoteChange: s.dismissRemoteChange,
    })),
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The edit's own server: the view may have moved on to another.
  const server = useConnectionsStore(
    (s) => s.connections.find((c) => c.id === edit?.connectionId)?.name ?? "the server",
  );

  const editId = edit?.session.edit_id;
  useEffect(() => {
    if (!editId) return;
    void pollEdit();
    const timer = setInterval(() => void pollEdit(), POLL_MS);
    return () => clearInterval(timer);
  }, [editId, pollEdit]);

  if (!edit) return null;
  const { session } = edit;
  const panel = inPanel(edit);
  const tooLong = draftError(edit);
  const requestClose = () => {
    void closeEditUnlessModified().then((ask) => {
      if (ask) setConfirmDiscard(true);
    });
  };
  const canUpload =
    !edit.saving && !tooLong && (panel ? draftChanged(edit) || edit.modified : edit.modified && !edit.missing);

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          data-testid="files-edit-panel"
          data-temp-path={session.temp_path}
          // Radix hears Escape on the document first: a rename field or the filter beside the
          // panel is cancelling its own text, not asking to close the edit.
          onEscapeKeyDown={(event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target && !target.closest('[data-testid="files-edit-panel"]') && target.closest("input, textarea"))
              event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-all">Editing {session.name}</DialogTitle>
            <DialogDescription className="break-all">
              {session.remote_path} on {server}
            </DialogDescription>
          </DialogHeader>
          {panel && edit.draft !== null && (
            <div className="flex min-h-48 flex-1 flex-col">
              <Textarea
                value={edit.draft}
                onChange={(event) => setEditDraft(event.target.value)}
                // Its own height, not its content's: a long file scrolls inside it.
                className="min-h-0 flex-1 resize-none text-xs field-sizing-fixed md:text-xs"
                spellCheck={false}
                autoFocus
                aria-label={`Text of ${session.name}`}
                {...invalidAria(tooLong, "files-edit-text-error")}
                data-testid="files-edit-text"
              />
              <FieldError id="files-edit-text-error" message={tooLong} testId="files-edit-text-error" />
            </div>
          )}
          <div className="space-y-2 text-sm">
            <p data-testid="files-edit-status" role="status" aria-live="polite">
              {statusLine(edit)}
            </p>
            {edit.textError && !edit.external && (
              <p className="text-xs text-muted-foreground" data-testid="files-edit-text-refused">
                This file cannot be shown here. {edit.textError}
              </p>
            )}
            {!panel && (
              <>
                <p className="text-xs text-muted-foreground">
                  Your editor works on a private temporary copy, removed when you close this panel:
                </p>
                <p className="text-xs font-mono text-muted-foreground-soft break-all">
                  {session.temp_path}
                </p>
              </>
            )}
          </div>
          {edit.launchError && (
            <ErrorBanner
              message={`Could not open an editor: ${edit.launchError}`}
              testId="files-edit-launch-error"
            />
          )}
          {edit.saveError && <ErrorBanner message={edit.saveError} testId="files-edit-error" />}
          <div className={BUTTON_ROW}>
            <Button
              disabled={!canUpload}
              onClick={() => void saveEdit(false)}
              data-testid="files-edit-save"
            >
              Upload
            </Button>
            <Button
              variant="outline"
              disabled={edit.saving || !!tooLong || (edit.missing && !panel)}
              onClick={() => void openInEditor()}
              title="Open in your text editor"
              aria-label="Open in editor"
              data-testid="files-edit-open-editor"
            >
              Editor
            </Button>
            <Button variant="outline" onClick={requestClose} data-testid="files-edit-close">
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard your changes?"
        description={`Your changes to ${session.name} have not been uploaded, and closing removes them with the temporary copy.`}
        confirmLabel="Discard"
        variant="destructive"
        onConfirm={closeEdit}
        testId="files-edit-discard"
      />
      <ConfirmDialog
        open={edit.remoteChange !== null}
        onOpenChange={(open) => !open && dismissRemoteChange()}
        title={`${session.name} changed on the server`}
        description={edit.remoteChange ? remoteChangeText(edit.remoteChange) : ""}
        confirmLabel="Overwrite"
        variant="destructive"
        onConfirm={() => saveEdit(true)}
        testId="files-edit-conflict"
      />
    </>
  );
}
