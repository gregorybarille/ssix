import React from "react";
import { FieldError, invalidAria } from "@/components/connections/ConnectionFormFields";
import { Button } from "../ui/button";
import { errorMessage } from "@/lib/errors";
import { checkGitSyncRepo, createGitSyncRepoPart } from "@/store/useGitSyncStore";
import type { GitSyncRepoCheck, GitSyncRepoInput } from "@/types";
import { Label } from "../ui/label";
import { CommitInput } from "../ui/number-input";
import type { SettingsSectionProps } from "./section";
import { FieldLabel, SectionHeading } from "../ui/field-help";
import { Switch } from "../ui/switch";

/** How long after the last change to a field the repository is checked. */
const CHECK_DELAY_MS = 400;

/**
 * Checks the repository, remote and branch once they are saved, and says what
 * is missing with a button to create it: the folder and `git init`, or the
 * branch on the remote. Nothing is created without the button. The remote is
 * asked for the branch after a field changed, or on its button: not each time
 * Settings opens, as an SSH remote may want a key touched or approved.
 */
function RepoCheck({ input }: { input: GitSyncRepoInput | null }) {
  const [check, setCheck] = React.useState<GitSyncRepoCheck | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Only the answer to the latest question counts: an older one may land last.
  const asked = React.useRef(0);
  const key = input ? JSON.stringify(input) : "";
  // The first check, when Settings opens, stays on disk.
  const firstKey = React.useRef(key);

  const ask = React.useCallback(
    (askRemote: boolean, delay: number) => {
      const turn = ++asked.current;
      setError(null);
      if (!input) {
        setCheck(null);
        return () => {};
      }
      const timer = setTimeout(() => {
        checkGitSyncRepo({ ...input, ask_remote: askRemote }).then(
          (found) => turn === asked.current && setCheck(found),
          (e) => turn === asked.current && setError(errorMessage(e)),
        );
      }, delay);
      return () => clearTimeout(timer);
    },
    // `key` stands for `input`, which is a new object on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  React.useEffect(() => {
    setCheck(null);
    return ask(key !== firstKey.current, CHECK_DELAY_MS);
  }, [ask, key]);

  const create = async (part: "repo" | "branch") => {
    if (!input) return;
    const turn = ++asked.current;
    setBusy(true);
    setError(null);
    try {
      const found = await createGitSyncRepoPart(part, input);
      if (turn === asked.current) setCheck(found);
    } catch (e) {
      if (turn === asked.current) setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const path = input?.repo_path;
  const remote = check?.remote_shown;
  let message: React.ReactNode = null;
  let action: { label: string; testId: string; run: () => void } | null = null;
  const createAction = (label: string, part: "repo" | "branch") => ({
    label,
    testId: `settings-git-sync-create-${part}`,
    run: () => void create(part),
  });
  if (error) {
    message = <span className="text-destructive">{error}</span>;
  } else if (check && !check.path_exists) {
    message = `${path} does not exist.`;
    action = createAction("Create folder and repository", "repo");
  } else if (check && !check.is_repo) {
    message = `${path} is not a git repository: making it one keeps its files and adds git to it.`;
    action = createAction("Make it a repository", "repo");
  } else if (check?.remote_unknown) {
    message = `This repository has no remote named "${remote}". Add it with git, or type the remote's URL.`;
  } else if (check?.remote_error) {
    message = `Could not ask ${remote} for the branch: ${check.remote_error}`;
  } else if (check?.branch && check.branch_on_remote === false) {
    if (check.has_commit) {
      message = `Branch "${check.branch}" does not exist on ${remote} yet.`;
      action = createAction(`Create it on ${remote}`, "branch");
    } else {
      message = `Branch "${check.branch}" does not exist on ${remote} yet: the first Sync creates it.`;
    }
  } else if (check?.branch && check.branch_on_remote) {
    message = `Branch "${check.branch}" found on ${remote}.`;
  } else if (check?.branch) {
    message = `${path} is a git repository.`;
    action = {
      label: `Check "${check.branch}" on ${remote}`,
      testId: "settings-git-sync-ask-remote",
      run: () => void ask(true, 0),
    };
  }

  return (
    // Polite, not role=status: the panel's save status is its one status region.
    <div aria-live="polite" data-testid="settings-git-sync-check">
      {message && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
          <span>{message}</span>
          {action && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              aria-busy={busy}
              onClick={action.run}
              data-testid={action.testId}
            >
              {action.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** The git checkout and remote the Git Sync view exports to. */
export function GitSyncSection({
  form,
  errors,
  commitTextSettings,
  applySettings,
}: SettingsSectionProps) {
  const repoPath = form.git_sync_repo_path?.trim();
  // Checked as saved: a value refused under its field is not what Sync would use.
  const input: GitSyncRepoInput | null =
    repoPath && !errors.git_sync_remote && !errors.git_sync_branch
      ? { repo_path: repoPath, remote: form.git_sync_remote, branch: form.git_sync_branch ?? undefined }
      : null;
  return (
    <div
      className="space-y-4"
      role="group"
      aria-labelledby="settings-git-sync-heading"
      aria-describedby="settings-git-sync-warning settings-git-sync-desc"
    >
      <SectionHeading
        id="settings-git-sync-heading"
        title="Git Sync"
        helpId="settings-git-sync-desc"
        help="Sync a sanitized copy of your SSIX config to a git checkout. Passwords and keys are left out."
      />
      {/* A warning, so in sight: these go to the remote unchanged. */}
      <p id="settings-git-sync-warning" className="text-xs text-muted-foreground">
        Proxy commands, login commands, environment variables, extra arguments and snippets are exported as written.
      </p>

      <div className="space-y-2">
        <Label htmlFor="git-sync-repo-path">Repository path</Label>
        <CommitInput
          id="git-sync-repo-path"
          value={form.git_sync_repo_path ?? ""}
          onCommit={(text) => commitTextSettings({ git_sync_repo_path: text || undefined })}
          placeholder="/Users/me/config-repo"
          data-testid="settings-git-sync-repo-path"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="git-sync-remote">Remote name</Label>
        <CommitInput
          id="git-sync-remote"
          value={form.git_sync_remote}
          onCommit={(text) => commitTextSettings({ git_sync_remote: text || "origin" })}
          placeholder="origin"
          {...invalidAria(errors.git_sync_remote, "git-sync-remote-error")}
        />
        <FieldError id="git-sync-remote-error" message={errors.git_sync_remote} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="git-sync-branch">Branch override</Label>
        <CommitInput
          id="git-sync-branch"
          value={form.git_sync_branch ?? ""}
          onCommit={(text) => commitTextSettings({ git_sync_branch: text || undefined })}
          placeholder="main"
          {...invalidAria(errors.git_sync_branch, "git-sync-branch-error")}
        />
        <FieldError id="git-sync-branch-error" message={errors.git_sync_branch} />
      </div>

      <RepoCheck input={input} />

      <div className="flex items-center justify-between gap-4">
        <FieldLabel
          htmlFor="git-sync-pull-on-start"
          helpId="git-sync-pull-on-start-desc"
          help="Brings the repository up to date with the remote each time SSIX opens, and says so when something came in. It changes the repository only: your connections here stay as they are, and nothing is committed or pushed."
        >
          Pull when SSIX starts
        </FieldLabel>
        <Switch
          id="git-sync-pull-on-start"
          aria-describedby="git-sync-pull-on-start-desc"
          checked={form.git_sync_pull_on_start}
          disabled={!repoPath}
          onCheckedChange={(on) => applySettings({ git_sync_pull_on_start: on })}
          data-testid="settings-git-sync-pull-on-start"
        />
      </div>
    </div>
  );
}
