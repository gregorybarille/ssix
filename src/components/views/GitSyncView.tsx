import { ErrorBanner } from "@/components/ui/error-banner";
import React, { useEffect } from "react";
import { Button, HEADER_BUTTON } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { GitBranch, FileDiff, WandSparkles } from "lucide-react";
import { ItemChanges } from "@/components/ui/item-changes";
import type { ChangeKind } from "@/types";

const CHANGE_LABELS: Record<ChangeKind, string> = {
  added: "Added",
  removed: "Removed",
  changed: "Changed",
};

export function GitSyncView() {
  const [commitMessage, setCommitMessage] = React.useState("");
  const {
    status,
    diff,
    error,
    actionOutput,
    isLoading,
    fetchStatus,
    fetchDiff,
    exportSnapshot,
    commitSnapshot,
    runSync,
    atRisk,
    confirmAtRisk,
    declineAtRisk,
    changes,
    history,
    changesError,
  } = useGitSyncStore();
  // ConfirmDialog closes after onConfirm too, and the rerun may have asked again: only Cancel declines.
  const confirmed = React.useRef(false);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <GitBranch aria-hidden="true" className="h-5 w-5" />
          Git Sync
        </h1>
        {/*
          A single bidirectional Sync action, so users don't have to
          reason about the order of fetch, pull and push.
        */}
        <div className="flex items-center gap-2">
          <Button size="sm" className={HEADER_BUTTON} onClick={() => void runSync()} disabled={isLoading || !status.configured} aria-busy={isLoading} data-testid="git-sync-run">
            <WandSparkles aria-hidden="true" className="h-4 w-4" />
            Sync
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {!status.configured ? (
          <div className="rounded-lg border p-4 text-sm text-muted-foreground">
            Configure `git_sync_repo_path` in Settings to enable sanitized sync.
          </div>
        ) : (
          <>
            <div className="rounded-lg border p-4 space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <p className="text-sm font-medium">Repository</p>
                  <p className="text-xs text-muted-foreground" data-testid="git-sync-repo-path">{status.repo_path}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {status.branch && <Badge variant="secondary">{status.branch}</Badge>}
                  {status.remote && <Badge variant="outline">{status.remote}</Badge>}
                  {status.has_local_changes && <Badge variant="secondary">Local changes</Badge>}
                  {status.has_remote_changes && <Badge variant="secondary">Remote updates</Badge>}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Ahead {status.ahead} · Behind {status.behind}
              </p>
              <div className="flex gap-2 flex-wrap">
                <Button variant="outline" size="sm" onClick={() => void exportSnapshot()} disabled={isLoading} aria-busy={isLoading} data-testid="git-sync-export">
                  Export sanitized snapshot
                </Button>
                <Button variant="outline" size="sm" onClick={() => void fetchDiff()} disabled={isLoading} aria-busy={isLoading} data-testid="git-sync-refresh-diff">
                  <FileDiff aria-hidden="true" className="h-4 w-4 mr-1" />
                  Refresh diff
                </Button>
              </div>
            </div>

            {/*
              What changed since the last commit, item by item, beside the
              snapshot's history: a commit is read here before it is made.
            */}
            <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
              <section className="rounded-lg border p-4 space-y-4" aria-labelledby="git-sync-changes-heading" data-testid="git-sync-changes">
                <div>
                  <h2 id="git-sync-changes-heading" className="text-sm font-medium">
                    {changesError
                      ? "Changes since the last commit"
                      : changes.length === 0
                        ? "No changes since the last commit"
                        : `${changes.length} change${changes.length === 1 ? "" : "s"} since the last commit`}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Your config now, against the snapshot the last commit holds. Passwords and keys are
                    never in it.
                  </p>
                </div>
                {changesError ? (
                  <p className="text-xs text-destructive" data-testid="git-sync-changes-error">
                    Could not read them: {changesError}
                  </p>
                ) : (
                  <ItemChanges items={changes} labels={CHANGE_LABELS} testId="git-sync-change" />
                )}
                <div className="space-y-2">
                <Label htmlFor="git-commit-message" className="text-xs font-medium">
                  Commit message
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="git-commit-message"
                    data-testid="git-sync-commit-message"
                    placeholder="sync ssix config snapshot"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void commitSnapshot(commitMessage)}
                    disabled={isLoading || !commitMessage.trim()}
                  >
                    Commit
                  </Button>
                </div>
              </div>
              </section>

              <section className="rounded-lg border p-4 space-y-3" aria-labelledby="git-sync-history-heading" data-testid="git-sync-history">
                <h2 id="git-sync-history-heading" className="text-sm font-medium">
                  History
                </h2>
                {history.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No commit of the snapshot yet.</p>
                ) : (
                  <ol className="space-y-2">
                    {history.map((commit) => (
                      <li key={commit.hash} className="text-xs" data-testid="git-sync-commit">
                        <p className="text-sm break-words">{commit.subject}</p>
                        <p className="text-muted-foreground">
                          {commit.author} · <time dateTime={commit.date}>{new Date(commit.date).toLocaleString()}</time> ·{" "}
                          <span className="font-mono">{commit.hash.slice(0, 7)}</span>
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>

            <h2 className="text-sm font-medium">Files</h2>
            <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
              <section className="rounded-lg border p-4 space-y-3">
                <h3 className="text-sm font-medium">Changed files</h3>
                {status.changed_files.length === 0 && status.unexported_files.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No local changes.</p>
                ) : (
                  status.changed_files.length > 0 && (
                    <div className="space-y-1 text-xs font-mono">
                      {status.changed_files.map((file) => (
                        <div key={file}>{file}</div>
                      ))}
                    </div>
                  )
                )}
                {/* The config changed since the last export: git cannot see it yet. */}
                {status.unexported_files.length > 0 && (
                  <div className="space-y-1" data-testid="git-sync-unexported">
                    <p className="text-xs text-muted-foreground">
                      Your config changed since the last export. Sync or Export writes these:
                    </p>
                    <div className="space-y-1 text-xs font-mono">
                      {status.unexported_files.map((file) => (
                        <div key={file}>{file}</div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <section className="rounded-lg border overflow-hidden">
                <div className="px-4 py-3 border-b border-border">
                  <h3 className="text-sm font-medium">Exact diff</h3>
                  <p className="text-xs text-muted-foreground">
                    Tracks only the sanitized export under `.ssix-sync/`.
                  </p>
                  {diff.at_risk.length > 0 && (
                    <p className="mt-2 text-xs text-muted-foreground break-all" data-testid="git-sync-hand-edits">
                      Not exported, because these hold hand edits: {diff.at_risk.join(", ")}
                    </p>
                  )}
                </div>
                <div className="p-4 space-y-4">
                  {/*
                    The diff is *text content meant to be
                    read and copied*, not an editable form field. The
                    previous <Textarea readOnly> still grabbed focus,
                    polluted the right-click menu with form-control
                    options ("Spelling and Grammar", "Substitutions"),
                    and was announced by AT as "edit text, read-only"
                    rather than as a code block. <pre> + role=region +
                    aria-label is the correct semantic, keeps text
                    selection + copy intact, and uses font-mono so
                    diffs align column-wise.

                    `tabIndex=0` keeps the block keyboard-reachable so
                    screen-reader users can land on it and have AT
                    announce its label and contents (a non-focusable
                    block is invisible to keyboard navigation).
                    `whitespace-pre` preserves diff column alignment
                    without wrapping; `overflow-auto` gives a horizontal
                    scrollbar for long lines instead of clipping.
                  */}
                  <div>
                    <p id="git-diff-unstaged-label" className="text-xs font-medium mb-2">
                      Unstaged
                    </p>
                    <pre
                      role="region"
                      aria-labelledby="git-diff-unstaged-label"
                      tabIndex={0}
                      className="min-h-[220px] max-h-[400px] overflow-auto rounded-md border border-input bg-background px-3 py-2 text-sm font-mono whitespace-pre focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    >
                      {diff.unstaged || "No unstaged changes."}
                    </pre>
                  </div>
                  <Separator />
                  <div>
                    <p id="git-diff-staged-label" className="text-xs font-medium mb-2">
                      Staged
                    </p>
                    <pre
                      role="region"
                      aria-labelledby="git-diff-staged-label"
                      tabIndex={0}
                      className="min-h-[220px] max-h-[400px] overflow-auto rounded-md border border-input bg-background px-3 py-2 text-sm font-mono whitespace-pre focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    >
                      {diff.staged || "No staged changes."}
                    </pre>
                  </div>
                </div>
              </section>
            </div>

            {/*
              ActionOutput is the success/info
              banner shown after Sync/Commit/Export complete.
              Wrap in role=status + aria-live=polite + aria-atomic=true
              so AT announces the full message on each change without
              interrupting current speech. Always-mounted (the
              ScpDialog pattern from P2#8) so AT subscribes before
              text appears; show the visual chrome only when there's
              content.
            */}
            <div role="status" aria-live="polite" aria-atomic="true" data-testid="git-sync-status">
              {actionOutput && (
                <div className="rounded-md border p-3 text-xs font-mono whitespace-pre-wrap">
                  {actionOutput}
                </div>
              )}
            </div>
          </>
        )}

        {/*
          Errors (failed git push/pull, unreachable remote, merge
          conflict, etc.) are urgent and must interrupt: role=alert
          + aria-live=assertive. text-destructive resolves to the
          AA-safe destructive-text token (per AGENTS.md).
        */}
        {error && <ErrorBanner message={error} />}
      </div>

      <ConfirmDialog
        open={atRisk.length > 0}
        onOpenChange={(open) => {
          if (!open && !confirmed.current) declineAtRisk();
          confirmed.current = false;
        }}
        title="Lose edits in these files?"
        description={
          <>
            <span className="block">
              These files have edits that will be overwritten or removed, and SSIX never reads this
              folder back:
            </span>
            <span className="block my-2 max-h-40 overflow-y-auto font-mono text-xs">
              {atRisk.map((file) => (
                <span key={file} className="block break-all">
                  {file}
                </span>
              ))}
            </span>
            <span className="block">
              Copy anything you want to keep first. Nothing else in the folder is lost: SSIX exports
              its own files again from its data.
            </span>
          </>
        }
        confirmLabel="Lose edits and continue"
        variant="destructive"
        onConfirm={async () => {
          await confirmAtRisk();
          confirmed.current = true;
        }}
        testId="git-sync-discard"
      />
    </div>
  );
}
