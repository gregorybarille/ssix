import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { readableSftpError } from "@/lib/sftp";
import type { EditSaveOutcome, EditSession, EditStatus } from "@/types";
import { SftpState, draftChanged, editableText } from "./model";
import { runtime, SftpGet, SftpHelpers, SftpSet } from "./context";

/** Editing a remote file: the panel, the system editor, saving it back. */
export function createEditSlice(
  set: SftpSet,
  get: SftpGet,
  { writeDraft, patchEdit }: SftpHelpers,
): Pick<SftpState, "openEdit" | "setEditDraft" | "openInEditor" | "launchEditor" | "pollEdit" | "saveEdit" | "closeEdit" | "closeEditUnlessModified" | "dismissRemoteChange" | "dismissEditError"> {
  return {
    openEdit: async (entry) => {
      const { connectionId, edit, editOpening } = get();
      if (!connectionId || edit || editOpening) return;
      set({ editOpening: true, editError: null });
      try {
        const session = await invoke<EditSession>("sftp_edit_open", {
          connectionId,
          remotePath: entry.path,
          // The pane's own session, when it has one: no second login.
          sessionId: get().sessionId,
        });
        set({
          editOpening: false,
          edit: {
            session,
            connectionId,
            modified: false,
            missing: false,
            launchError: null,
            saving: false,
            saveError: null,
            remoteChange: null,
            savedAt: null,
            text: null,
            draft: null,
            crlf: false,
            textError: null,
            external: false,
          },
        });
      } catch (err) {
        set({ editOpening: false, editError: readableSftpError(errorMessage(err)) });
        return;
      }
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      try {
        const raw = await invoke<unknown>("sftp_edit_read", { editId });
        if (typeof raw !== "string") throw new Error("It could not be read as text: open it in your editor.");
        const editable = editableText(raw);
        patchEdit(
          editId,
          editable
            ? { text: editable.text, draft: editable.text, crlf: editable.crlf }
            : { textError: "Its line ends (a lone CR, or CRLF mixed with LF) would change here: open it in your editor." },
        );
      } catch (err) {
        patchEdit(editId, { textError: errorMessage(err) });
      }
    },

    setEditDraft: (draft) => {
      const editId = get().edit?.session.edit_id;
      if (editId) patchEdit(editId, { draft });
    },

    openInEditor: async () => {
      const edit = get().edit;
      if (!edit || edit.saving || runtime.handingOver) return;
      const editId = edit.session.edit_id;
      // A poll from before the write would say the copy is unchanged.
      runtime.editSaves += 1;
      runtime.handingOver = true;
      try {
        // Again while something was typed during the write: the editor gets all of it.
        for (let now = get().edit; now?.session.edit_id === editId && draftChanged(now); now = get().edit) {
          if (!(await writeDraft(now))) return;
        }
        if (get().edit?.session.edit_id !== editId) return;
        patchEdit(editId, { external: true });
      } finally {
        runtime.handingOver = false;
      }
      await get().launchEditor();
    },

    launchEditor: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      try {
        await invoke("sftp_edit_launch", { editId });
        patchEdit(editId, { launchError: null });
      } catch (err) {
        patchEdit(editId, { launchError: errorMessage(err) });
      }
    },

    pollEdit: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return;
      const saves = runtime.editSaves;
      try {
        const status = await invoke<EditStatus>("sftp_edit_status", { editId });
        // Read before a save that started since: it would mark the saved copy modified.
        if (saves !== runtime.editSaves || get().edit?.saving) return;
        patchEdit(editId, status);
      } catch {
        // The next poll tries again; saving reports anything that lasts.
      }
    },

    saveEdit: async (force) => {
      const edit = get().edit;
      if (!edit || edit.saving || runtime.handingOver) return;
      const editId = edit.session.edit_id;
      runtime.editSaves += 1;
      patchEdit(editId, { saving: true, saveError: null, remoteChange: null });
      // The panel's text first: the upload sends the copy.
      if (!(await writeDraft(edit))) {
        patchEdit(editId, { saving: false });
        return;
      }
      try {
        const result = await invoke<EditSaveOutcome>("sftp_edit_save", { editId, force });
        if (result.outcome === "saved") {
          patchEdit(editId, { saving: false, modified: false, savedAt: Date.now() });
          const { connectionId, remote } = get();
          if (connectionId === edit.connectionId && remote.path) await get().refresh("remote");
        } else {
          patchEdit(editId, {
            saving: false,
            remoteChange: {
              deleted: result.deleted,
              size: result.size,
              modified: result.modified,
            },
          });
        }
      } catch (err) {
        patchEdit(editId, { saving: false, saveError: readableSftpError(errorMessage(err)) });
      }
    },

    closeEdit: async () => {
      const edit = get().edit;
      if (!edit) return;
      set({ edit: null });
      await invoke("sftp_edit_close", { editId: edit.session.edit_id }).catch((err) => {
        set({ editError: errorMessage(err) });
      });
    },

    closeEditUnlessModified: async () => {
      const editId = get().edit?.session.edit_id;
      if (!editId) return false;
      // The last poll is up to two seconds old, and the editor may have saved
      // since. A copy that cannot be read may hold the only version of the work.
      let unsaved = true;
      try {
        const status = await invoke<EditStatus>("sftp_edit_status", { editId });
        patchEdit(editId, status);
        unsaved = status.modified && !status.missing;
      } catch {
        // Stays unsaved, so the user decides.
      }
      const now = get().edit;
      if (now?.session.edit_id !== editId) return false;
      if (unsaved || draftChanged(now)) return true;
      await get().closeEdit();
      return false;
    },

    dismissRemoteChange: () => {
      const editId = get().edit?.session.edit_id;
      if (editId) patchEdit(editId, { remoteChange: null });
    },

    dismissEditError: () => set({ editError: null }),
  };
}
