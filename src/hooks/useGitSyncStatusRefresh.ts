import { useEffect, useMemo } from "react";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { settingsSaved, useSettingsStore } from "@/store/useSettingsStore";

/** Re-fetches the Git Sync status whenever the data it would export changes. */
export function useGitSyncStatusRefresh() {
  const connections = useConnectionsStore((s) => s.connections);
  const credentials = useCredentialsStore((s) => s.credentials);
  const repoPath = useSettingsStore((s) => s.settings.git_sync_repo_path);
  const remote = useSettingsStore((s) => s.settings.git_sync_remote);
  const branch = useSettingsStore((s) => s.settings.git_sync_branch);
  const fetchStatus = useGitSyncStore((s) => s.fetchStatus);

  const connectionSig = useMemo(
    () =>
      connections
        .map((c) => `${c.id}:${c.name}:${c.host}:${c.port}:${c.credential_id ?? ""}:${c.folder ?? ""}`)
        .sort()
        .join("|"),
    [connections],
  );
  const credentialSig = useMemo(
    () =>
      credentials
        .map((c) => `${c.id}:${c.name}:${c.username}:${c.type}`)
        .sort()
        .join("|"),
    [credentials],
  );
  // After the save in flight: the backend reads the repository from the stored settings.
  useEffect(() => {
    void settingsSaved().then(fetchStatus);
  }, [repoPath, remote, branch, connectionSig, credentialSig, fetchStatus]);
}
