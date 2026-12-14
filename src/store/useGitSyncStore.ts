import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import {
  GitSyncActionResult,
  GitSyncCommit,
  GitSyncCommitInput,
  GitSyncDiff,
  GitSyncRepoCheck,
  GitSyncRepoInput,
  GitSyncRunInput,
  GitSyncRunResult,
  GitSyncSnapshot,
  GitSyncStatus,
  ItemChange,
} from "@/types";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { errorMessage } from "@/lib/errors";

interface GitSyncState {
  status: GitSyncStatus;
  diff: GitSyncDiff;
  isLoading: boolean;
  actionOutput: string | null;
  error: string | null;
  /** Files whose edits an action would lose: non-empty while it waits for the user's answer. */
  atRisk: string[];
  /** Reruns the action that stopped, with the user's agreement. */
  rerunAgreed: ((agreed: string[]) => Promise<unknown>) | null;
  /** What changed since the last commit of the snapshot, item by item. */
  changes: ItemChange[];
  /** The names of the connections among `changes`, for their rows' mark. */
  changedConnections: ReadonlySet<string>;
  /** The snapshot's latest commits, newest first. */
  history: GitSyncCommit[];
  /** Why the changes or the history could not be read: never shown as "no changes". */
  changesError: string | null;
  fetchStatus: () => Promise<void>;
  /** Item by item and the history; asked whenever the status comes in (`useGitSyncChanges`). */
  fetchChanges: () => Promise<void>;
  fetchDiff: () => Promise<void>;
  /** `agreed`, here and below: the files the user agreed to lose edits in. */
  exportSnapshot: (agreed?: string[]) => Promise<GitSyncSnapshot>;
  commitSnapshot: (message: string, agreed?: string[]) => Promise<void>;
  runSync: (agreed?: string[]) => Promise<void>;
  confirmAtRisk: () => Promise<void>;
  declineAtRisk: () => void;
}

/** What is missing of the repository, remote and branch typed in Settings. Reads only. */
export function checkGitSyncRepo(input: GitSyncRepoInput): Promise<GitSyncRepoCheck> {
  return invoke<GitSyncRepoCheck>("git_sync_check_repo", { input });
}

/**
 * Create the folder if missing and `git init` it, or push HEAD as the branch the
 * remote lacks; answers with the check after. The status is asked again, as the
 * repository it reads may have just come to be.
 */
export async function createGitSyncRepoPart(
  part: "repo" | "branch",
  input: GitSyncRepoInput,
): Promise<GitSyncRepoCheck> {
  const check = await invoke<GitSyncRepoCheck>(
    part === "repo" ? "git_sync_create_repo" : "git_sync_create_branch",
    { input },
  );
  void useGitSyncStore.getState().fetchStatus();
  return check;
}

const DEFAULT_STATUS: GitSyncStatus = {
  configured: false,
  has_local_changes: false,
  has_remote_changes: false,
  ahead: 0,
  behind: 0,
  changed_files: [],
  unexported_files: [],
};

let changesRequest = 0;

const DEFAULT_DIFF: GitSyncDiff = {
  staged: "",
  unstaged: "",
  at_risk: [],
};

function formatGitOutput(
  result: GitSyncActionResult,
  fallback: string,
): string {
  return [result.stdout, result.stderr].filter(Boolean).join("\n") || fallback;
}

/** Records the backend's answer; true when the action stopped to ask and changed nothing. */
async function stoppedToAsk(atRisk: string[], rerunAgreed: GitSyncState["rerunAgreed"]) {
  useGitSyncStore.setState({ atRisk, rerunAgreed });
  if (atRisk.length === 0) return false;
  // Not fetchDiff: it exports the files not in question, and Cancel promises nothing changed.
  await useGitSyncStore.getState().fetchStatus();
  return true;
}

export const useGitSyncStore = create<GitSyncState>((set, get) => ({
  status: DEFAULT_STATUS,
  diff: DEFAULT_DIFF,
  isLoading: false,
  actionOutput: null,
  error: null,
  atRisk: [],
  rerunAgreed: null,
  changes: [],
  changedConnections: new Set(),
  history: [],
  changesError: null,

  // Audit-4 Dup H1: actions that the caller awaits and reacts to
  // (commit, run, exportSnapshot) use
  // runAsyncRethrow. Pure refresh actions (fetchStatus, fetchDiff)
  // use runAsync.
  fetchStatus: () =>
    runAsync(set, async () => {
      const status = await invoke<GitSyncStatus>("git_sync_status");
      set({ status });
    }).then(() => undefined),

  // Apart from `runAsync`: a failure here must neither end another action's busy
  // state nor take the place of its error. The list is a view of the status.
  fetchChanges: async () => {
    // Only the latest request's answer counts: an older one may land last.
    const request = ++changesRequest;
    if (!get().status.configured) {
      set({ changes: [], changedConnections: new Set(), history: [], changesError: null });
      return;
    }
    try {
      const [changes, history] = await Promise.all([
        invoke<ItemChange[]>("git_sync_changes"),
        invoke<GitSyncCommit[]>("git_sync_history"),
      ]);
      if (request !== changesRequest) return;
      set({
        changes,
        history,
        changesError: null,
        changedConnections: new Set(changes.filter((c) => c.list === "connections").map((c) => c.name)),
      });
    } catch (err) {
      if (request !== changesRequest) return;
      set({ changes: [], changedConnections: new Set(), history: [], changesError: errorMessage(err) });
    }
  },

  fetchDiff: () =>
    runAsync(set, async () => {
      const diff = await invoke<GitSyncDiff>("git_sync_diff");
      set({ diff });
      await get().fetchStatus();
    }).then(() => undefined),

  exportSnapshot: (agreed = []) =>
    runAsyncRethrow(set, async () => {
      set({ actionOutput: null });
      const input: GitSyncRunInput = { agreed };
      const snapshot = await invoke<GitSyncSnapshot>("git_sync_export_snapshot", { input });
      if (await stoppedToAsk(snapshot.at_risk, get().exportSnapshot)) return snapshot;
      set({
        actionOutput: `Exported ${snapshot.exported_files.join(", ")} to ${snapshot.repo_path}`,
      });
      // fetchDiff ends by fetching the status.
      await get().fetchDiff();
      return snapshot;
    }),

  commitSnapshot: (message, agreed = []) =>
    runAsyncRethrow(set, async () => {
      set({ actionOutput: null });
      const input: GitSyncCommitInput = { message, agreed };
      const result = await invoke<GitSyncRunResult>("git_sync_commit", { input });
      const rerun = (nowAgreed: string[]) => get().commitSnapshot(message, nowAgreed);
      if (await stoppedToAsk(result.at_risk, rerun)) return;
      set({ actionOutput: formatGitOutput(result.output, "Commit complete.") });
      // fetchDiff ends by fetching the status.
      await get().fetchDiff();
    }),

  runSync: (agreed = []) =>
    runAsyncRethrow(set, async () => {
      set({ actionOutput: null });
      const input: GitSyncRunInput = { agreed };
      const result = await invoke<GitSyncRunResult>("git_sync_run", { input });
      if (await stoppedToAsk(result.at_risk, get().runSync)) return;
      set({
        actionOutput: [...result.steps, result.output.stdout].filter(Boolean).join("\n"),
      });
      // fetchDiff ends by fetching the status.
      await get().fetchDiff();
    }),

  confirmAtRisk: async () => {
    const { atRisk, rerunAgreed } = get();
    await rerunAgreed?.(atRisk);
  },

  declineAtRisk: () => set({ atRisk: [], rerunAgreed: null }),
}));
