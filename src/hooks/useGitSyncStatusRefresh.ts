import { useEffect, useMemo, useRef } from "react";
import { pullFromGit } from "@/services/gitPull";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { settingsSaved, useSettingsStore } from "@/store/useSettingsStore";

/**
 * Re-fetches the Git Sync status whenever the data it would export changes.
 * Every field is exported (a connection's tags and color, the settings), so the
 * signature is the whole content, not only names. Content, not identity: a list
 * fetched again unchanged (opening the snippet palette) asks nothing, as each
 * status request also ends the Git Sync view's busy state.
 */
export function useGitSyncStatusRefresh() {
  const connections = useConnectionsStore((s) => s.connections);
  const credentials = useCredentialsStore((s) => s.credentials);
  const scripts = useScriptsStore((s) => s.scripts);
  const snippets = useSnippetsStore((s) => s.snippets);
  const settings = useSettingsStore((s) => s.settings);
  const fetchStatus = useGitSyncStore((s) => s.fetchStatus);

  const exported = useMemo(
    () => JSON.stringify([connections, credentials, scripts, snippets, settings]),
    [connections, credentials, scripts, snippets, settings],
  );
  // After the save in flight: the backend reads the repository from the stored settings.
  useEffect(() => {
    void settingsSaved().then(fetchStatus);
  }, [exported, fetchStatus]);
}

/** Asks for the item-by-item changes and the history each time the status comes in. */
export function useGitSyncChanges() {
  const status = useGitSyncStore((s) => s.status);
  const fetchChanges = useGitSyncStore((s) => s.fetchChanges);
  useEffect(() => {
    void fetchChanges();
  }, [status, fetchChanges]);
}

/**
 * "Pull when SSIX starts": once per run, when the settings first load with it on.
 * Turning it on later does nothing until the next start.
 */
export function useGitSyncPullOnStart() {
  const loaded = useSettingsStore((s) => s.loaded);
  const asked = useRef(false);
  useEffect(() => {
    if (!loaded || asked.current) return;
    asked.current = true;
    const { git_sync_pull_on_start, git_sync_repo_path } = useSettingsStore.getState().settings;
    if (!git_sync_pull_on_start || !git_sync_repo_path) return;
    void pullFromGit({ atStart: true });
  }, [loaded]);
}
