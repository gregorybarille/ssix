/**
 * The connections deleted a moment ago, still in `data.json` while their Undo
 * is offered (`useUndoDeleteStore`). A list read from the backend leaves them
 * out, so a reload does not bring them back on screen.
 */
export const pendingDeleteIds = new Set<string>();

/**
 * The backend commands that read or change what a waiting delete still holds:
 * names a new connection may want, a credential's users, an import's matches,
 * a backup, a Git Sync commit or export. Before any of them, the delete is done for good
 * (`invoke` in `tauri.ts`), so the backend agrees with the screen.
 */
export const COMMANDS_AFTER_PENDING_DELETES: ReadonlySet<string> = new Set([
  "add_connection",
  "add_connections",
  "update_connection",
  "update_connections",
  "clone_connection",
  "move_connection_to_folder",
  "rename_folder",
  "delete_folder",
  "delete_credential",
  "import_ssh_config_preview",
  "import_ssh_config_apply",
  "import_connections_preview",
  "import_connections_apply",
  "export_connections",
  "export_connections_to_file",
  "create_backup",
  "restore_backup",
  // Not the status and diffs, read again as soon as the list changes: they would end Undo at once.
  "git_sync_commit",
  "git_sync_run",
  "git_sync_export_snapshot",
]);

let flusher: () => Promise<void> = async () => {};

/** Set by `useUndoDeleteStore`: deletes what is waiting, now. */
export function setPendingDeleteFlusher(flush: () => Promise<void>): void {
  flusher = flush;
}

/** Delete what is waiting now, if `command` needs the backend to agree with the screen. */
export async function settlePendingDeletesBefore(command: string): Promise<void> {
  if (pendingDeleteIds.size > 0 && COMMANDS_AFTER_PENDING_DELETES.has(command)) await flusher();
}
