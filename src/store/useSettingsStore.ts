import { create } from "zustand";
import { AppSettings } from "@/types";
import { BUNDLED_FONT } from "@/lib/bundledFont";
import { invoke } from "@/lib/tauri";
import { DEFAULT_HIGHLIGHT_RULES } from "@/lib/settingsValidation";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { startTheme } from "@/lib/startTheme";

interface SettingsState {
  settings: AppSettings;
  isLoading: boolean;
  /**
   * Why the last `fetchSettings` failed (the defaults are shown meanwhile).
   * `saveSettings` failures go to its caller, not here.
   */
  error: string | null;
  /**
   * Whether `get_settings` succeeded once. Until then the store holds the
   * defaults, and a save would write them over what is stored.
   */
  loaded: boolean;
  /** How many times `get_settings` succeeded: each replaces what a failed save was about. */
  loads: number;
  fetchSettings: () => Promise<void>;
  saveSettings: (settings: AppSettings) => Promise<void>;
}

const DEFAULT_SETTINGS: AppSettings = {
  font_size: 14,
  font_family: BUNDLED_FONT,
  color_scheme: "blue",
  theme: startTheme(),
  connection_layout: "list",
  credential_layout: "list",
  tunnel_layout: "list",
  snippet_layout: "list",
  item_size: "normal",
  show_addresses: true,
  default_open_mode: "tab",
  auto_copy_selection: false,
  git_sync_repo_path: undefined,
  git_sync_remote: "origin",
  git_sync_branch: undefined,
  git_sync_pull_on_start: false,
  lint_shell_code: true,
  suggest_commands: true,
  command_done_color: "green",
  command_done_sound: false,
  backup_enabled: true,
  backup_interval_hours: 24,
  backup_keep: 10,
  keepalive_interval: 30,
  auto_reconnect: true,
  share_logins: true,
  reconnect_max_attempts: 5,
  session_log_enabled: false,
  close_on_exit: false,
  sidebar_top: [],
  sidebar_bottom: [],
  update_check: true,
  sidebar_hidden: [],
  sidebar_labels: false,
  files_show_hidden: true,
  files_show_hidden_remote: true,
  files_sort: "name",
  files_sort_descending: false,
  files_show_size: true,
  highlight_rules: DEFAULT_HIGHLIGHT_RULES,
  highlight_timestamps: true,
};

const SETTINGS_NOT_LOADED =
  "Settings are not saved: they were not loaded, and the defaults shown would replace yours. Retry loading them first.";

/** The save last sent; the next waits for it. */
let lastSave: Promise<unknown> = Promise.resolve();

/** Resolves once every save started so far has finished, failed or not. */
export const settingsSaved = () => lastSave;

// Same async-action pattern as the other stores.
export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  isLoading: false,
  error: null,
  loaded: false,
  loads: 0,

  fetchSettings: () =>
    runAsync(set, async () => {
      const settings = await invoke<AppSettings>("get_settings");
      set((state) => ({ settings, loaded: true, loads: state.loads + 1 }));
    }).then(() => undefined),

  // Optimistic: the store reflects the new value at once, so a preview
  // (theme, font) does not flash back to the old value while the save is
  // in flight; a rejected save restores the previous settings. Either only
  // while the store still holds this call's value: a later save has the say.
  // What comes back is what is stored, another instance's changes included.
  saveSettings: (settings) => {
    if (!get().loaded) return Promise.reject(SETTINGS_NOT_LOADED);
    return runAsyncRethrow(set, async () => {
      const previous = get().settings;
      set({ settings });
      try {
        // `base`: only the keys changed from it are written, so another
        // instance's save since then is not reverted.
        // One save at a time, in order: run out of order, a later save's
        // reply would bring back what an earlier one changed.
        const run = lastSave.then(() =>
          invoke<AppSettings>("save_settings", { settings, base: previous }),
        );
        lastSave = run.catch(() => undefined);
        const saved = await run;
        if (get().settings === settings) set({ settings: saved });
      } catch (err) {
        if (get().settings === settings) set({ settings: previous });
        throw err;
      }
    }, { recordError: false });
  },
}));
