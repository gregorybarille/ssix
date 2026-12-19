import { create } from "zustand";
import { BackupInfo, BackupList, RestoreDiff } from "@/types";
import { invoke } from "@/lib/tauri";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { freshListGuard } from "@/lib/freshList";
import { reloadSavedData } from "./reloadSavedData";

// A list read before a backup was made or deleted would put the list back as it was.
const list = freshListGuard();
const listBackups = () => invoke<BackupList>("list_backups");

interface BackupsState {
  dir: string;
  backups: BackupInfo[];
  isLoading: boolean;
  /** Why the last `fetchBackups` failed. Actions report to their caller. */
  error: string | null;
  fetchBackups: () => Promise<void>;
  createBackup: () => Promise<BackupInfo>;
  /**
   * Replace `~/.ssix` with the backup, then reload everything shown from
   * it. Resolves to the backup of the files it replaced, if any.
   */
  /**
   * `password`: the master password the backup's secrets were saved under;
   * `keepSecrets`: restore without them, keeping the secrets saved now.
   */
  restoreBackup: (
    name: string,
    options?: { password?: string; keepSecrets?: boolean },
  ) => Promise<BackupInfo | null>;
  deleteBackup: (name: string) => Promise<void>;
  /** What restoring `name` would change; nothing is changed. */
  previewRestore: (name: string, password?: string) => Promise<RestoreDiff>;
}

export const useBackupsStore = create<BackupsState>((set, get) => ({
  dir: "",
  backups: [],
  isLoading: false,
  error: null,

  fetchBackups: () =>
    runAsync(set, async () => {
      const { dir, backups } = await list.read(listBackups, listBackups);
      set({ dir, backups });
      list.changed();
    }).then(() => undefined),

  createBackup: () =>
    runAsyncRethrow(set, async () => {
      const created = await invoke<BackupInfo>("create_backup");
      list.changed();
      await get().fetchBackups();
      return created;
    }, { recordError: false }),

  restoreBackup: (name, options = {}) =>
    runAsyncRethrow(set, async () => {
      const previous = await invoke<BackupInfo | null>("restore_backup", {
        name,
        password: options.password ?? null,
        keepSecrets: options.keepSecrets ?? false,
      });
      list.changed();
      await Promise.all([
        get().fetchBackups(),
        reloadSavedData(),
      ]);
      return previous;
    }, { recordError: false }),

  previewRestore: (name, password) =>
    invoke<RestoreDiff>("preview_restore", { name, password: password ?? null }),

  deleteBackup: (name) =>
    runAsyncRethrow(set, async () => {
      await invoke("delete_backup", { name });
      set((state) => ({ backups: state.backups.filter((b) => b.name !== name) }));
      list.changed();
    }, { recordError: false }),
}));
