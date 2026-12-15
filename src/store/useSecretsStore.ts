import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { shouldOfferProtection } from "@/lib/secrets";
import type { SecretsStatus, StoreKind } from "@/types";
import { useCredentialsStore } from "./useCredentialsStore";

export type SecretsDialog = "unlock" | "master-password";

interface SecretsState {
  /** Null before the first answer. */
  status: SecretsStatus | null;
  /** Why the last status read failed. */
  error: string | null;
  dialog: SecretsDialog | null;
  /** Asked or offered in this run: "Not now" holds until the next start. */
  prompted: boolean;
  /** Read the status, and ask to unlock or offer a master password, once per run. */
  checkProtection: () => Promise<void>;
  fetchStatus: () => Promise<SecretsStatus | null>;
  /** These throw what the backend refused, for the form to show. */
  unlock: (password: string) => Promise<void>;
  setMasterPassword: (password: string) => Promise<void>;
  useKeychain: () => Promise<void>;
  /** `alongside` runs with the credentials refresh, once the secrets are gone. */
  forgetAll: (alongside?: () => Promise<unknown>) => Promise<void>;
  openDialog: (dialog: SecretsDialog | null) => void;
}

/** Settings › Security and the unlock panel (`secrets_*` commands). */
export const useSecretsStore = create<SecretsState>((set, get) => {
  // Credentials list whether a secret is saved, and an unlock may have moved
  // an older file's inline secrets out of their rows.
  const changed = async (status: SecretsStatus) => {
    set({ status, error: null });
    await useCredentialsStore.getState().fetchCredentials();
  };
  const changeStore = async (store: StoreKind, password: string | null) =>
    changed(await invoke<SecretsStatus>("secrets_change_store", { store, password }));
  return {
    status: null,
    error: null,
    dialog: null,
    prompted: false,
    checkProtection: async () => {
      if (get().prompted) return;
      const status = await get().fetchStatus();
      if (!status || get().prompted) return;
      const dialog = status.locked
        ? "unlock"
        : shouldOfferProtection(status)
          ? "master-password"
          : null;
      if (dialog) set({ dialog, prompted: true });
      // Already encrypted: nothing to offer this run, so stop asking (a keyring
      // whose prompt was dismissed would prompt again on every check).
      else if (status.store !== "plain") set({ prompted: true });
    },
    fetchStatus: async () => {
      try {
        const status = await invoke<SecretsStatus>("secrets_status");
        set({ status, error: null });
        return status;
      } catch (err) {
        const error = errorMessage(err);
        appLog.warn("secrets", `Could not read where secrets are kept: ${error}`);
        set({ error });
        return null;
      }
    },
    unlock: async (password) => changed(await invoke<SecretsStatus>("secrets_unlock", { password })),
    setMasterPassword: (password) => changeStore("password", password),
    useKeychain: () => changeStore("keychain", null),
    forgetAll: async (alongside) => {
      const status = await invoke<SecretsStatus>("secrets_forget_all");
      await Promise.all([changed(status), alongside?.()]);
      // Where the keychain will not take the next secrets, they would be saved
      // unencrypted: offer a new master password now.
      if (status.store === "plain" && (status.default_store === "password" || !status.keychain_available)) {
        set({ dialog: "master-password" });
      }
    },
    openDialog: (dialog) => set({ dialog }),
  };
});
