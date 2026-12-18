import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  Braces,
  ChevronRight,
  GitCommitHorizontal,
  Key,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useItemMenu } from "@/components/common/ItemMenu";
import { Button, HEADER_BUTTON, HEADER_WORDS } from "@/components/ui/button";
import { VIEW_TITLE, ViewHeader } from "@/components/ui/view-header";
import { ErrorBanner } from "@/components/ui/error-banner";
import { CHANGE_LABELS, ChangedItems, groupByList, ItemChanges, LIST_LABELS } from "@/components/ui/item-changes";
import { ITEM, ITEM_BUTTON, ITEM_NAME, ITEM_TEXT, ItemIcon, LIST_BOX } from "@/components/ui/item-list";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { gitSyncCommitChanges, useGitSyncStore } from "@/store/useGitSyncStore";
import { useViewStore } from "@/store/useViewStore";
import type { ChangeKind, GitSyncCommit, ItemChange } from "@/types";
import { GitSyncIncomingPanel } from "./GitSyncIncomingPanel";

const LIST_ICONS: Record<string, LucideIcon> = {
  connections: Server,
  credentials: Key,
  snippets: Braces,
  settings: Settings,
};

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** "5 added, 1 removed"; the settings are one item, so only "changed". */
function countChanges(list: string, items: ItemChange[]): string {
  if (list === "settings") return "changed";
  return (Object.keys(CHANGE_LABELS) as ChangeKind[])
    .map((kind) => [items.filter((item) => item.change === kind).length, CHANGE_LABELS[kind].toLowerCase()] as const)
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(", ");
}

/**
 * A row that opens on what is under it. Its header stays at the top of the page
 * while that is scrolled, so it can always be closed (and its menu reached).
 */
function ExpandableRow({
  icon,
  title,
  detail,
  actions,
  buttonProps,
  onContextMenu,
  children,
  ...props
}: {
  icon: LucideIcon;
  title: string;
  detail: ReactNode;
  /** Its ⋯ button. */
  actions?: ReactNode;
  /** Of the part that opens it: its roving focus. */
  buttonProps: ComponentProps<"button">;
  onContextMenu?: ComponentProps<"div">["onContextMenu"];
  children: ReactNode;
  "data-testid": string;
  "data-name": string;
}) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const id = useId();
  const toggle = () => {
    // Closed from its pinned header, the row itself is above what is on screen.
    flushSync(() => setOpen(!open));
    if (open) row.current?.scrollIntoView?.({ block: "nearest" });
  };
  return (
    <div ref={row} role="listitem" {...props}>
      <div
        className={cn("flex items-center bg-card pr-3 transition-colors hover:bg-accent", open && "sticky top-0 z-10 border-b")}
        onContextMenu={onContextMenu}
      >
        <button
          type="button"
          {...buttonProps}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={toggle}
          className={cn(ITEM, "flex min-w-0 flex-1 items-center gap-3 text-left")}
        >
          <ChevronRight
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
            aria-hidden="true"
          />
          <ItemIcon icon={icon} />
          <span className="block min-w-0 flex-1 compact-items:flex compact-items:items-center compact-items:gap-x-3">
            <span className={cn(ITEM_NAME, "block truncate")}>{title}</span>
            <span className={cn(ITEM_TEXT, "block shrink-0 truncate text-muted-foreground")}>{detail}</span>
          </span>
        </button>
        {actions}
      </div>
      {open && (
        <div id={id} className="py-2 pl-10 pr-3" data-testid="git-sync-details">
          {children}
        </div>
      )}
    </div>
  );
}

/** What changed here and is not sent yet, one row per kind of item. */
function Changes({ changes }: { changes: ItemChange[] }) {
  const groups = groupByList(changes);
  const roving = useRovingFocus({ itemCount: groups.length });
  return (
    <div className={LIST_BOX} role="list" aria-label="Changes to send" onKeyDown={roving.onKeyDown}>
      {groups.map(([list, items], index) => (
        <ExpandableRow
          key={list}
          icon={LIST_ICONS[list] ?? GitCommitHorizontal}
          buttonProps={roving.getItemProps(index)}
          title={LIST_LABELS[list] ?? list}
          detail={countChanges(list, items)}
          data-testid="git-sync-change"
          data-name={list}
        >
          <ChangedItems items={items} labels={CHANGE_LABELS} testId="git-sync-details-item" />
        </ExpandableRow>
      ))}
    </div>
  );
}

/** What one commit changed, read when its row opens. */
function CommitChanges({ hash }: { hash: string }) {
  const [answer, setAnswer] = useState<{ items?: ItemChange[]; error?: string }>({});
  useEffect(() => {
    let current = true;
    gitSyncCommitChanges(hash).then(
      (items) => current && setAnswer({ items }),
      (err) => current && setAnswer({ error: errorMessage(err) }),
    );
    return () => {
      current = false;
    };
  }, [hash]);
  if (answer.error) return <ErrorBanner message={answer.error} />;
  if (!answer.items) return <p className="text-sm text-muted-foreground">Comparing…</p>;
  if (answer.items.length === 0) return <p className="text-sm text-muted-foreground">No item changed.</p>;
  return (
    <div className="space-y-3">
      <ItemChanges items={answer.items} labels={CHANGE_LABELS} testId="git-sync-details-item" />
    </div>
  );
}

/** The snapshot's commits, newest first. */
function History({ history }: { history: GitSyncCommit[] }) {
  const busy = useGitSyncStore((s) => s.isLoading);
  const { reviewGoBack } = useGitSyncStore.getState();
  const roving = useRovingFocus({ itemCount: history.length });
  const rows = history.map((commit) => ({ ...commit, name: commit.subject }));
  const menu = useItemMenu<(typeof rows)[number]>(
    (commit) => [
      {
        label: "Undo…",
        icon: <Undo2 className="h-3.5 w-3.5" />,
        onClick: () => void reviewGoBack({ action: "undo", commit }),
        disabled: busy || commit.first,
        testId: "git-sync-commit-undo",
      },
      {
        label: "Restore…",
        icon: <RotateCcw className="h-3.5 w-3.5" />,
        onClick: () => void reviewGoBack({ action: "restore", commit }),
        disabled: busy,
        testId: "git-sync-commit-restore",
      },
    ],
    {
      keyOf: (commit) => commit.hash,
      moreTestId: () => "git-sync-commit-more",
      buttonClassName: ITEM_BUTTON,
      buttonTabIndex: -1,
    },
  );
  return (
    <>
      <div className={LIST_BOX} role="list" aria-label="History" onKeyDown={roving.onKeyDown}>
        {rows.map((commit, index) => {
          const { onContextMenu, onKeyDown } = menu.rowProps(commit);
          return (
            <ExpandableRow
              key={commit.hash}
              icon={GitCommitHorizontal}
              buttonProps={{ ...roving.getItemProps(index), onKeyDown }}
              onContextMenu={onContextMenu}
              title={commit.subject}
              detail={
                <>
                  {commit.author} · <time dateTime={commit.date}>{new Date(commit.date).toLocaleString()}</time>
                </>
              }
              // While a sync runs, nothing in it can be done.
              actions={menu.moreButton(commit, busy)}
              data-testid="git-sync-commit"
              data-name={commit.subject}
            >
              <CommitChanges hash={commit.hash} />
            </ExpandableRow>
          );
        })}
      </div>
      {menu.menu}
    </>
  );
}

export function GitSyncView() {
  const {
    status,
    error,
    actionOutput,
    isLoading,
    fetchStatus,
    runSync,
    atRisk,
    confirmAtRisk,
    declineAtRisk,
    changes,
    history,
    changesError,
  } = useGitSyncStore();
  // ConfirmDialog closes after onConfirm too, and the rerun may have asked again: only Cancel declines.
  const confirmed = useRef(false);

  // Also on coming back to the window: the repository may have changed in a terminal meanwhile.
  useEffect(() => {
    const refresh = () => {
      // A sync running ends with its own.
      if (!useGitSyncStore.getState().isLoading) void fetchStatus();
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [fetchStatus]);

  const folder = status.repo_path?.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
  // Without a remote a Sync only commits.
  const toSend = status.remote ? "to send" : "to commit";
  const commits = [
    status.ahead > 0 && `${plural(status.ahead, "commit")} to send`,
    status.behind > 0 && `${plural(status.behind, "commit")} to receive`,
  ].filter(Boolean);

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewHeader>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h1 className={VIEW_TITLE}>Git Sync</h1>
          {status.configured && (
            <p className="min-w-0 truncate text-sm text-muted-foreground" title={status.repo_path ?? undefined} data-testid="git-sync-repo-path">
              {[folder, status.branch, status.remote ?? "no remote"].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <Button
          size="sm"
          className={HEADER_BUTTON}
          onClick={() => void runSync().catch(() => undefined)}
          disabled={isLoading || !status.configured}
          aria-busy={isLoading}
          title="Sync: receive the changes of your other computers and send yours"
          aria-label="Sync"
          data-testid="git-sync-run"
        >
          <RefreshCw aria-hidden="true" className={cn("h-4 w-4", isLoading && "animate-spin")} />
          <span className={HEADER_WORDS}>Sync</span>
        </Button>
      </ViewHeader>

      {/* The space around is the inner box's: a pinned row header sits at the very top. */}
      <div className="flex-1 overflow-y-auto">
        <div className="space-y-6 px-6 py-4">
          {/* Urgent (a failed push, an unreachable remote): it interrupts. */}
          {error && <ErrorBanner message={error} testId="git-sync-error" />}
          {/* Always mounted, so that a screen reader hears what comes into it. */}
          <div role="status" aria-live="polite" aria-atomic="true" className="empty:hidden" data-testid="git-sync-status">
            {actionOutput && (
              <p className="max-w-5xl whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-sm">{actionOutput}</p>
            )}
          </div>

          {!status.configured ? (
            <div className="flex max-w-5xl items-center justify-between gap-6 rounded-lg border bg-card p-4">
              <p className="text-sm text-muted-foreground">
                Git Sync keeps a copy of your connections, snippets and settings in a git repository,
                without passwords or keys. Choose the repository to start.
              </p>
              <Button
                size="sm"
                onClick={() => useViewStore.getState().openSettings("sync", "git-sync-repo-path")}
                title="Choose the repository in Settings"
                data-testid="git-sync-configure"
              >
                Configure
              </Button>
            </div>
          ) : (
            <>
              {status.incoming > 0 && (
                <div className="flex max-w-5xl items-center justify-between gap-6 rounded-lg border bg-card p-4" data-testid="git-sync-waiting">
                  <p className="text-sm">
                    {plural(status.incoming, "change")} from another computer, not in SSIX here yet.
                  </p>
                  <Button
                    size="sm"
                    onClick={() => void useGitSyncStore.getState().reviewIncoming()}
                    disabled={isLoading}
                    title="Review the changes pulled from Git"
                    data-testid="git-sync-review"
                  >
                    Review…
                  </Button>
                </div>
              )}

              <section className="space-y-2" aria-labelledby="git-sync-changes-heading" data-testid="git-sync-changes">
                <h2 id="git-sync-changes-heading" className="text-sm font-medium">
                  {changesError
                    ? `Changes ${toSend}`
                    : changes.length === 0
                      ? `No changes ${toSend}`
                      : `${plural(changes.length, "change")} ${toSend}`}
                </h2>
                {commits.length > 0 && (
                  <p className="text-sm text-muted-foreground" data-testid="git-sync-commits">
                    {commits.join(", ")}
                  </p>
                )}
                {changesError ? (
                  <p className="text-sm text-destructive" data-testid="git-sync-changes-error">
                    Could not read them: {changesError}
                  </p>
                ) : (
                  changes.length > 0 && (
                    <Changes changes={changes} />
                  )
                )}
              </section>

              <section className="space-y-2" aria-labelledby="git-sync-history-heading" data-testid="git-sync-history">
                <h2 id="git-sync-history-heading" className="text-sm font-medium">
                  History
                </h2>
                {history.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing was sent yet: Sync makes the first commit.</p>
                ) : (
                  <History history={history} />
                )}
              </section>
            </>
          )}
        </div>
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
              These files have edits that will be overwritten or removed, as they are not committed:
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
        confirmLabel="Overwrite"
        variant="destructive"
        onConfirm={async () => {
          await confirmAtRisk();
          confirmed.current = true;
        }}
        testId="git-sync-discard"
      />
      <GitSyncIncomingPanel />
    </div>
  );
}
