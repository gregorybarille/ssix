import { useConnectionsStore } from "./useConnectionsStore";
import { useCredentialsStore } from "./useCredentialsStore";
import { useScriptsStore } from "./useScriptsStore";
import { useSecretsStore } from "./useSecretsStore";
import { useSettingsStore } from "./useSettingsStore";
import { useSnippetsStore } from "./useSnippetsStore";

/** Read everything saved again, after the backend replaced it: a restore, a Git Sync import. */
export async function reloadSavedData(): Promise<void> {
  await Promise.all([
    useConnectionsStore.getState().fetchConnections(),
    useCredentialsStore.getState().fetchCredentials(),
    useSettingsStore.getState().fetchSettings(),
    useScriptsStore.getState().fetchScripts(),
    useSnippetsStore.getState().fetchSnippets(),
    // A restore can bring a sealed store into a plain one.
    useSecretsStore.getState().fetchStatus(),
  ]);
}
