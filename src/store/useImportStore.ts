import { create } from "zustand";
import type { ImportPreview, ImportResult, ImportSource } from "@/types";
import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { useConnectionsStore } from "./useConnectionsStore";
import { useCredentialsStore } from "./useCredentialsStore";

/** What a preview reads: a file of a program, and whether to take its passwords. */
export interface ImportRequest {
  /** Blank means the backend's default for the source. */
  path: string;
  source: ImportSource;
  importPasswords: boolean;
}

interface ImportState {
  /** The last preview loaded. Dropped when the dialog closes. */
  preview: ImportPreview | null;
  isLoading: boolean;
  /**
   * An import is being stored. Kept apart from `isLoading`, and through `reset`:
   * it cannot be stopped, and a panel opened meanwhile must not start another.
   */
  isApplying: boolean;
  /** Why the last preview could not be loaded; apply failures go to the caller. */
  error: string | null;
  /** Read the sessions `request` names; saves nothing. */
  loadPreview: (request: ImportRequest) => Promise<void>;
  /**
   * Store the picked items of the preview of `request`. Rejects, saving
   * nothing, when the file changed since the preview; then load it again.
   */
  applyImport: (request: ImportRequest, keys: string[]) => Promise<ImportResult>;
  /** Where `source` keeps its sessions on this computer, if it is there. */
  usualPath: (source: ImportSource) => Promise<string | null>;
  reset: () => void;
}

/** Blank means the backend's default, `~/.ssh/config`. */
const pathArgument = (path: string) => path.trim() || null;

// Each load has a number so that a preview for a path the user has moved on
// from (or a dialog they closed) can never overwrite the current one, and only
// the latest load ends the busy state: `runAsync` would end it for whichever
// answers first, and Import would come back while a newer read is running.
let latestLoad = 0;

export const useImportStore = create<ImportState>((set) => ({
  preview: null,
  isLoading: false,
  isApplying: false,
  error: null,

  loadPreview: async ({ path, source, importPasswords }) => {
    const load = ++latestLoad;
    set({ isLoading: true, error: null });
    try {
      const preview = await invoke<ImportPreview>("import_ssh_config_preview", {
        path: pathArgument(path),
        source,
        importPasswords,
      });
      if (load === latestLoad) set({ preview, isLoading: false });
    } catch (err) {
      // A file that can no longer be read has no preview to act on.
      if (load === latestLoad) set({ preview: null, error: errorMessage(err), isLoading: false });
    }
  },

  applyImport: async ({ path, source, importPasswords }, keys) => {
    set({ isApplying: true });
    try {
      const result = await invoke<ImportResult>("import_ssh_config_apply", {
        input: { path: pathArgument(path), source, import_passwords: importPasswords, keys },
      });
      await Promise.all([
        useConnectionsStore.getState().fetchConnections(),
        useCredentialsStore.getState().fetchCredentials(),
      ]);
      return result;
    } finally {
      set({ isApplying: false });
    }
  },

  usualPath: async (source) => {
    try {
      return await invoke<string | null>("import_default_path", { source });
    } catch {
      // Nothing found is the same as nowhere to look: the user picks the file.
      return null;
    }
  },

  reset: () => {
    latestLoad++;
    set({ preview: null, isLoading: false, error: null });
  },
}));
