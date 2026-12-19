import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import {
  BackupInfo,
  GitSyncApplyInput,
  GitSyncCommit,
  GitSyncIncoming,
  GitSyncPast,
  GitSyncPastAction,
  GitSyncRepoCheck,
  GitSyncRepoInput,
  GitSyncRunInput,
  GitSyncRunResult,
  GitSyncStatus,
  ItemChange,
} from "@/types";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { errorMessage } from "@/lib/errors";
import { reloadSavedData } from "./reloadSavedData";

/** An older commit someone asked to undo or go back to. */
export interface GitSyncGoBack {
  action: GitSyncPastAction;
  commit: GitSyncCommit;
}

interface GitSyncState {
  status: GitSyncStatus;
  isLoading: boolean;
  actionOutput: string | null;
  error: string | null;
  /** Files whose edits an action would lose: non-empty while it waits for the user's answer. */
  atRisk: string[];
  /** Reruns the action that stopped, with the user's agreement. */
  rerunAgreed: ((agreed: string[]) => Promise<unknown>) | null;
  /** Changes shown for the user's answer; null while the panel is closed. */
  incoming: GitSyncIncoming | null;
  /** What they come from: an older commit, or null for what was pulled. */
  goBack: GitSyncGoBack | null;
  incomingError: string | null;
  /** Goes on with the action that stopped for them, once they are in. */
  rerunApplied: (() => Promise<unknown>) | null;
  /** What changed since the last commit of the snapshot, item by item. */
  changes: ItemChange[];
  /** The same as `list/name`, for the mark on each item's row (`useChangedSinceSync`). */
  changedItems: ReadonlySet<string>;
  /** The snapshot's latest commits, newest first. */
  history: GitSyncCommit[];
  /** Why the changes or the history could not be read: never shown as "no changes". */
  changesError: string | null;
  fetchStatus: () => Promise<void>;
  /** Item by item and the history; asked whenever the status comes in (`useGitSyncChanges`). */
  fetchChanges: () => Promise<void>;
  /** Receive, commit and send. `agreed`: the files the user agreed to lose edits in. */
  runSync: (agreed?: string[]) => Promise<void>;
  /**
   * The pull of a Sync alone. `pulled` says what it pulled, null when the
   * repository was up to date; `incoming` how many changes wait for an answer.
   * `ask: false` (at start, when nobody is looking): git's questions are not
   * asked, and a pull that needs a login fails with a hint.
   */
  pull: (options?: { ask?: boolean }) => Promise<{ pulled: string | null; incoming: number }>;
  /** Show what was pulled and is not in SSIX yet; `then` runs once it is. */
  reviewIncoming: (then?: () => Promise<unknown>) => Promise<void>;
  /** Show what undoing a commit, or going back to it, would change here. */
  reviewGoBack: (goBack: GitSyncGoBack) => Promise<void>;
  /** Bring it in, `take` naming the changes made on both sides to take. False when it was refused. */
  applyIncoming: (take: string[]) => Promise<boolean>;
  closeIncoming: () => void;
  confirmAtRisk: () => Promise<void>;
  declineAtRisk: () => void;
}

/** How many Git logins Git Sync remembers; rejects while the saved passwords are locked. */
export function savedGitLogins(): Promise<number> {
  return invoke<number>("git_sync_saved_logins");
}

/** Forget every remembered Git login: git asks again. */
export function forgetGitLogins(): Promise<void> {
  return invoke("git_sync_forget_logins");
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
  incoming: 0,
};

let changesRequest = 0;

/** A changed item, as `changedItems` holds it. */
const itemKey = (list: string, name: string) => `${list}/${name}`;

/** Whether a saved item changed since the last Git Sync commit. A boolean, so only a row whose mark changes redraws. */
export function useChangedSinceSync(
  list: "connections" | "credentials" | "snippets" | "scripts",
  name: string,
): boolean {
  return useGitSyncStore((s) => s.changedItems.has(itemKey(list, name)));
}

/** What one commit of the history changed, item by item. */
export function gitSyncCommitChanges(commit: string): Promise<ItemChange[]> {
  return invoke<ItemChange[]>("git_sync_commit_changes", { commit });
}

/** What waits in Git Sync, for the sidebar's tooltip: "2 changes to send, 1 commit to receive". Null when nothing does. */
export function gitSyncSummary({ status, changes }: Pick<GitSyncState, "status" | "changes">): string | null {
  const { incoming } = status;
  const count = (n: number, what: string, then: string) => (n > 0 ? `${n} ${what}${n === 1 ? "" : "s"} to ${then}` : null);
  return (
    [count(incoming, "pulled change", "review"), count(changes.length, "change", "send"), count(status.ahead, "commit", "send"), count(status.behind, "commit", "receive")]
      .filter(Boolean)
      .join(", ") || null
  );
}

/** Records the backend's answer; true when the action stopped to ask and changed nothing. */
async function stoppedToAsk(atRisk: string[], rerunAgreed: GitSyncState["rerunAgreed"]) {
  useGitSyncStore.setState({ atRisk, rerunAgreed });
  if (atRisk.length === 0) return false;
  await useGitSyncStore.getState().fetchStatus();
  return true;
}

/** True when the action stopped before its export, as pulled changes wait: they are shown, and the action goes on after. */
async function stoppedToReview({ incoming, steps }: GitSyncRunResult, rerun: () => Promise<unknown>) {
  if (incoming === 0) return false;
  useGitSyncStore.setState({ actionOutput: steps.join("\n") || null });
  await useGitSyncStore.getState().fetchStatus();
  await useGitSyncStore.getState().reviewIncoming(rerun);
  return true;
}

const pastOf = ({ action, commit }: GitSyncGoBack): GitSyncPast => ({ action, commit: commit.hash });

export const useGitSyncStore = create<GitSyncState>((set, get) => ({
  status: DEFAULT_STATUS,
  isLoading: false,
  actionOutput: null,
  error: null,
  atRisk: [],
  rerunAgreed: null,
  incoming: null,
  goBack: null,
  incomingError: null,
  rerunApplied: null,
  changes: [],
  changedItems: new Set(),
  history: [],
  changesError: null,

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
      set({ changes: [], changedItems: new Set(), history: [], changesError: null });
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
        changedItems: new Set(changes.map((c) => itemKey(c.list, c.name))),
      });
    } catch (err) {
      if (request !== changesRequest) return;
      set({ changes: [], changedItems: new Set(), history: [], changesError: errorMessage(err) });
    }
  },

  runSync: (agreed = []) =>
    runAsyncRethrow(set, async () => {
      set({ actionOutput: null });
      const input: GitSyncRunInput = { agreed };
      const result = await invoke<GitSyncRunResult>("git_sync_run", { input });
      if (await stoppedToAsk(result.at_risk, get().runSync)) return;
      if (await stoppedToReview(result, () => get().runSync())) return;
      set({ actionOutput: result.steps.join("\n") || "Everything is up to date." });
      await get().fetchStatus();
    }),

  pull: async ({ ask = true } = {}) => {
    const result = await runAsyncRethrow(set, () => invoke<GitSyncRunResult>("git_sync_pull", { ask }));
    if (result.at_risk.length > 0) {
      throw new Error(`uncommitted edits in ${result.at_risk.join(", ")}. Sync asks about them.`);
    }
    await get().fetchStatus();
    return { pulled: result.steps[0] ?? null, incoming: result.incoming };
  },

  reviewIncoming: (then) =>
    runAsync(set, async () => {
      const incoming = await invoke<GitSyncIncoming>("git_sync_incoming");
      set({ incoming, goBack: null, incomingError: null, rerunApplied: then ?? null });
    }).then(() => undefined),

  reviewGoBack: (goBack) =>
    runAsync(set, async () => {
      const incoming = await invoke<GitSyncIncoming>("git_sync_incoming", { past: pastOf(goBack) });
      set({ incoming, goBack, incomingError: null, rerunApplied: null });
    }).then(() => undefined),

  applyIncoming: async (take) => {
    const { incoming, goBack, rerunApplied } = get();
    const past = goBack ? pastOf(goBack) : undefined;
    if (!incoming) return false;
    set({ incomingError: null });
    // Counted with the other actions, so a status read ending meanwhile keeps it busy.
    const applied = await runAsyncRethrow(
      set,
      async () => {
        try {
          const input: GitSyncApplyInput = { past, token: incoming.token, take };
          const backup = await invoke<BackupInfo>("git_sync_apply", { input });
          const count = incoming.changes.length;
          const done = !goBack
            ? `Reviewed ${count} change${count === 1 ? "" : "s"} from Git.`
            : goBack.action === "undo"
              ? `Undid "${goBack.commit.subject}". The next Sync sends it.`
              : `Everything is back as it was at "${goBack.commit.subject}". The next Sync sends it.`;
          set({
            incoming: null,
            goBack: null,
            rerunApplied: null,
            actionOutput: `${done} Your data from before is in the backup ${backup.name}.`,
          });
          return true;
        } catch (err) {
          set({ incomingError: errorMessage(err) });
          // Refused when something changed since: the list as it is now, to look at again.
          await invoke<GitSyncIncoming>("git_sync_incoming", { past }).then((now) => set({ incoming: now }), () => undefined);
          return false;
        }
      },
      { recordError: false },
    );
    if (!applied) return false;
    await reloadSavedData();
    await get().fetchStatus();
    // Its own failure shows as that action's.
    await rerunApplied?.().catch(() => undefined);
    return true;
  },

  closeIncoming: () => set({ incoming: null, goBack: null, incomingError: null, rerunApplied: null }),

  confirmAtRisk: async () => {
    const { atRisk, rerunAgreed } = get();
    await rerunAgreed?.(atRisk);
  },

  declineAtRisk: () => set({ atRisk: [], rerunAgreed: null }),
}));
