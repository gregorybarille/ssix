import { useBackupsStore } from "@/store/useBackupsStore";
import { useSecretsStore } from "@/store/useSecretsStore";

/**
 * Forget every saved secret, then show the "Before forget" backup the backend
 * took: two stores, so neither has to import the other (a restore already makes
 * the backups store refresh the secrets one).
 */
export async function forgetAllSecrets(): Promise<void> {
  await useSecretsStore.getState().forgetAll();
  await useBackupsStore.getState().fetchBackups();
}
