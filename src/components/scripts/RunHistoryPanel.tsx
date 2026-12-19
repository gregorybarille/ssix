import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeft, Bookmark, History, Play, SquareTerminal, Trash2 } from "lucide-react";
import type { RunHost, RunRecord } from "@/types";
import { useAnchoredMenu } from "@/components/common/AnchoredMenu";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { isContextMenuKey, type ContextMenuItem } from "@/components/common/ContextMenu";
import { isDeleteKey } from "@/components/common/ItemMenu";
import { Badge } from "@/components/ui/badge";
import { Button, BUTTON_ROW } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/error-banner";
import { ITEM, LIST_BOX } from "@/components/ui/item-list";
import { StatusIcon } from "@/components/ui/status-icon";
import { errorMessage } from "@/lib/errors";
import { PLATFORM_LABELS, scriptStatus, type ScriptRunStep, type StepStatus } from "@/lib/scripts";
import { invoke } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import { openRunAgain, runAgainState, typedCommandAtRisk } from "@/services/runHistory";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { ScriptResultCard } from "./RunArea";

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
/** A run's buttons' words, hidden where its four buttons with their words no longer fit on one line. */
const DETAIL_WORDS = "@max-[23.5rem]:sr-only";

const hostStatus = ({ result, error }: RunHost): StepStatus =>
  result ? scriptStatus(result) : error ? "error" : "cancelled";

const toStep = (host: RunHost): ScriptRunStep => ({
  connectionId: host.connection_id,
  connectionName: host.connection_name,
  status: hostStatus(host),
  result: host.result,
  error: host.error ? { code: "other", message: host.error } : undefined,
});

/** One failed host makes the run failed, one cancelled makes it cancelled. */
function runStatus({ hosts }: RunRecord): StepStatus {
  const all = hosts.map(hostStatus);
  return all.find((s) => s === "error") ?? all.find((s) => s === "cancelled") ?? "success";
}

function summary(run: RunRecord): string {
  const { hosts } = run;
  const where = hosts.length === 1 ? hosts[0].connection_name : `${hosts.length} hosts`;
  if (run.terminal) return `${where}, in a terminal`;
  const failed = hosts.filter((h) => hostStatus(h) === "error").length;
  return failed > 0 && hosts.length > 1 ? `${where}, ${failed} failed` : where;
}

const titleOf = (run: RunRecord) => run.name ?? run.command.trim().split("\n", 1)[0];

/** Whether its command can be saved as a snippet: one for an interpreter cannot be typed in the Run panel. */
const canSave = (run: RunRecord, again: ReturnType<typeof runAgainState>) =>
  !run.interpreter && (!run.snippet_id || again === "deleted");

/** The words of a run's actions, on the detail page's buttons and in a row's menu. */
const RUN_AGAIN = "Run again…";
const SAVE_AS_SNIPPET = "Save as snippet…";

/** What ran before, newest first, and what each printed. */
export function RunHistoryPanel() {
  const { runs, isLoading, error, fetchRuns, clearRuns } = useRunHistoryStore(
    useShallow((s) => ({
      runs: s.runs,
      isLoading: s.isLoading,
      error: s.error,
      fetchRuns: s.fetchRuns,
      clearRuns: s.clearRuns,
    })),
  );
  const [shownId, setShownId] = useState<string | null>(null);
  /** The run just left, whose row takes the focus back. */
  const [leftId, setLeftId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  // Whether a run's snippet is still saved decides its buttons.
  const snippetsError = useSnippetsStore((s) => s.error);
  const scriptsError = useScriptsStore((s) => s.error);
  const [snippetsRead, setSnippetsRead] = useState(false);
  const readSnippets = useCallback(async () => {
    await Promise.all([useSnippetsStore.getState().fetchSnippets(), useScriptsStore.getState().fetchScripts()]);
    setSnippetsRead(!useSnippetsStore.getState().error && !useScriptsStore.getState().error);
  }, []);
  useEffect(() => {
    void fetchRuns();
    void readSnippets();
  }, [fetchRuns, readSnippets]);

  const body = useRef<HTMLDivElement>(null);
  /** A confirmation closed: stay in the panel, on what opened it, or on the list when that is gone. */
  const keepFocus = (opener: HTMLButtonElement | null) => (event: Event) => {
    event.preventDefault();
    const to = opener?.isConnected && !opener.disabled ? opener : body.current?.querySelector<HTMLElement>("li button");
    (to ?? body.current)?.focus();
  };
  const clearButton = useRef<HTMLButtonElement>(null);

  const deleteRun = useRunHistoryStore((s) => s.deleteRun);
  /** The run to delete, after asking. */
  const [deleting, setDeleting] = useState<string | null>(null);
  /** Opening it would replace what is typed in the Run panel: asked first. */
  const [replacing, setReplacing] = useState<{ run: RunRecord; save: boolean } | null>(null);
  /** What asked the question open, which takes the focus back: kept past its close. */
  const asker = useRef<HTMLButtonElement | null>(null);
  const askDelete = (id: string, opener: HTMLButtonElement | null) => {
    asker.current = opener;
    setDeleting(id);
  };
  /** A run read whole (`get_run`): opens the Run panel on it. */
  const openAgain = (run: RunRecord, save: boolean, opener: HTMLButtonElement | null) => {
    if (!typedCommandAtRisk(run)) return openRunAgain(run, save);
    asker.current = opener;
    setReplacing({ run, save });
  };
  /** A row's run is only the start of it: read it whole first. */
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const rowButton = (id: string) => body.current?.querySelector<HTMLButtonElement>(`button[data-run-id="${id}"]`) ?? null;
  const openRowAgain = (id: string, save: boolean) => {
    setRowError(null);
    return invoke<RunRecord>("get_run", { id }).then(
      (whole) => {
        // Not once the list is gone: the panel closed, or a run's page opened.
        const row = rowButton(id);
        if (row) openAgain(whole, save, row);
      },
      (err) => rowButton(id) && setRowError({ id, message: errorMessage(err) }),
    );
  };
  const rowMenu = useAnchoredMenu<RunRecord>({
    keyOf: (run) => run.id,
    labelFor: (run) => `Actions for ${titleOf(run)}`,
    itemsFor: (run): ContextMenuItem[] => {
      const again = runAgainState(run, snippetsRead);
      return [
        {
          label: RUN_AGAIN,
          icon: <Play className="h-3.5 w-3.5" />,
          disabled: again !== "yes",
          onClick: () => void openRowAgain(run.id, false),
          testId: "run-history-row-again",
        },
        ...(canSave(run, again)
          ? [
              {
                label: SAVE_AS_SNIPPET,
                icon: <Bookmark className="h-3.5 w-3.5" />,
                onClick: () => void openRowAgain(run.id, true),
                testId: "run-history-row-save",
              },
            ]
          : []),
        { separator: true },
        {
          label: "Delete…",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          destructive: true,
          onClick: () => askDelete(run.id, rowButton(run.id)),
          testId: "run-history-row-delete",
        },
      ];
    },
  });

  const back = () => {
    setLeftId(shownId);
    setShownId(null);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && useRunHistoryStore.setState({ open: false })}>
      <DialogContent className="p-0 gap-0 overflow-hidden" data-testid="run-history">
        <DialogHeader className="px-6 pt-6 pb-3 shrink-0 border-b">
          <DialogTitle>Run history</DialogTitle>
          <DialogDescription className="sr-only">
            The last commands and snippets that ran, and what they printed.
          </DialogDescription>
        </DialogHeader>
        {(snippetsError ?? scriptsError) && (
          <ErrorBanner
            className="mx-6 mt-3 shrink-0"
            message={`Could not load snippets: ${snippetsError ?? scriptsError}`}
            onRetry={() => void readSnippets()}
            testId="run-history-snippets-error"
          />
        )}
        <div ref={body} tabIndex={-1} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4 outline-none">
          {shownId ? (
            <RunDetail
              key={shownId}
              id={shownId}
              snippetsRead={snippetsRead}
              onBack={back}
              onAgain={openAgain}
              onDelete={(opener) => askDelete(shownId, opener)}
            />
          ) : (
            <>
            {error && (
              <ErrorBanner
                message={`Could not load the run history: ${error}`}
                onRetry={() => void fetchRuns()}
                testId="run-history-load-error"
              />
            )}
            <div className="flex items-start justify-between gap-4">
              <p className="text-xs text-muted-foreground">
                The last 100 runs, on this computer only. Output can hold secrets: clear it when you no longer need it.
              </p>
              <Button
                ref={clearButton}
                variant="outline"
                size="sm"
                className="min-w-28"
                disabled={runs.length === 0}
                onClick={() => setClearing(true)}
                aria-label="Clear the run history…"
                data-testid="run-history-clear"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Clear…
              </Button>
            </div>
            {runs.length > 0 ? (
              <ul className={LIST_BOX} aria-label="Runs">
                {runs.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      autoFocus={run.id === leftId}
                      className={cn(ITEM, "flex w-full items-start gap-2 text-left")}
                      onClick={() => setShownId(run.id)}
                      onContextMenu={(e) => rowMenu.openAtPointer(run, e)}
                      onKeyDown={(e) => {
                        if (isContextMenuKey(e)) rowMenu.openUnder(run, e.currentTarget, false);
                        else if (isDeleteKey(e)) askDelete(run.id, e.currentTarget);
                        else return;
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      data-run-id={run.id}
                      data-testid="run-history-row"
                      data-name={titleOf(run)}
                    >
                      {run.terminal ? (
                        <SquareTerminal className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      ) : (
                        <StatusIcon status={runStatus(run)} />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-sm", run.name ? "font-medium" : "font-mono")}>
                          {titleOf(run)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {WHEN.format(run.saved_at)} · {summary(run)}
                        </span>
                      </span>
                    </button>
                    {rowError?.id === run.id && (
                      <p role="alert" className="px-3 pb-2 text-sm text-destructive break-words">
                        Could not read the run: {rowError.message}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              !isLoading && !error && (
                <EmptyState icon={History} title="Nothing ran yet" hint="Run a command or a snippet, and it is kept here." />
              )
            )}
            </>
          )}
        </div>
        <ConfirmDialog
          open={clearing}
          onOpenChange={setClearing}
          title="Clear the run history?"
          description={`Delete ${runs.length === 1 ? "the run" : `all ${runs.length} runs`} and what ${runs.length === 1 ? "it" : "they"} printed? This cannot be undone.`}
          confirmLabel="Clear"
          variant="destructive"
          testId="run-history-clear-dialog"
          onConfirm={clearRuns}
          onCloseAutoFocus={(event) => keepFocus(clearButton.current)(event)}
        />
        <ConfirmDialog
          open={!!deleting}
          onOpenChange={(open) => !open && setDeleting(null)}
          title="Delete this run?"
          description="Delete it from the history, with what it printed? This cannot be undone."
          confirmLabel="Delete"
          variant="destructive"
          testId="run-history-delete-dialog"
          onConfirm={async () => {
            if (!deleting) return;
            await deleteRun(deleting);
            if (shownId === deleting) back();
          }}
          onCloseAutoFocus={(event) => keepFocus(asker.current)(event)}
        />
        <ConfirmDialog
          open={!!replacing}
          onOpenChange={(open) => !open && setReplacing(null)}
          title="Replace the command in the Run panel?"
          description="The Run panel still holds another command. This one takes its place."
          confirmLabel="Replace"
          testId="run-history-replace-dialog"
          onConfirm={() => {
            if (replacing) openRunAgain(replacing.run, replacing.save);
          }}
          onCloseAutoFocus={(event) => keepFocus(asker.current)(event)}
        />
        {rowMenu.menu}
      </DialogContent>
    </Dialog>
  );
}

interface RunDetailProps {
  id: string;
  snippetsRead: boolean;
  onBack: () => void;
  /** Run again… or Save as snippet…, from the button given. */
  onAgain: (run: RunRecord, save: boolean, opener: HTMLButtonElement | null) => void;
  /** Delete…, from the button given. */
  onDelete: (opener: HTMLButtonElement | null) => void;
}

function RunDetail({ id, snippetsRead, onBack, onAgain, onDelete }: RunDetailProps) {
  const [run, setRun] = useState<RunRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const againButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const open = (save: boolean) => {
    if (run) onAgain(run, save, (save ? saveButton : againButton).current);
  };
  // Redrawn when they load: the buttons depend on what is still saved.
  useSnippetsStore((s) => s.snippets);
  useScriptsStore((s) => s.scripts);

  useEffect(() => {
    let left = false;
    invoke<RunRecord>("get_run", { id }).then(
      (whole) => !left && setRun(whole),
      (err) => !left && setError(errorMessage(err)),
    );
    return () => {
      left = true;
    };
  }, [id]);

  const again = run ? runAgainState(run, snippetsRead) : "unknown";
  const savable = !!run && canSave(run, again);
  return (
    <div className="space-y-4" data-testid="run-history-detail">
      {/* Narrow, the buttons show their icon alone. */}
      <div className={cn("@container", BUTTON_ROW)}>
        <Button variant="outline" size="sm" autoFocus onClick={onBack} title="Back" data-testid="run-history-back">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span className={DETAIL_WORDS}>Back</span>
        </Button>
        <Button
          ref={againButton}
          variant="outline"
          size="sm"
          disabled={again !== "yes"}
          onClick={() => open(false)}
          aria-label={RUN_AGAIN}
          title={RUN_AGAIN}
          data-testid="run-history-again"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          <span className={DETAIL_WORDS}>Run…</span>
        </Button>
        {savable && (
          <Button
            ref={saveButton}
            variant="outline"
            size="sm"
            onClick={() => open(true)}
            aria-label={SAVE_AS_SNIPPET}
            title={SAVE_AS_SNIPPET}
            data-testid="run-history-save"
          >
            <Bookmark className="h-4 w-4" aria-hidden="true" />
            <span className={DETAIL_WORDS}>Save…</span>
          </Button>
        )}
        <Button
          ref={deleteButton}
          variant="outline"
          size="sm"
          onClick={() => onDelete(deleteButton.current)}
          aria-label="Delete this run…"
          title="Delete…"
          data-testid="run-history-delete"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          <span className={DETAIL_WORDS}>Delete…</span>
        </Button>
      </div>
      {again === "deleted" && (
        <p className="text-xs text-muted-foreground" data-testid="run-history-deleted">
          Its snippet was deleted, so it cannot run from here.{savable && " Save it to run it again."}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive break-words">
          {error}
        </p>
      )}
      {run && (
        <>
          <div className="space-y-1">
            {run.name && <h3 className="truncate text-sm font-medium">{run.name}</h3>}
            <p className="text-xs text-muted-foreground">
              {WHEN.format(run.saved_at)} · {summary(run)}
            </p>
            <div className="flex gap-2">
              <Badge variant="outline">{PLATFORM_LABELS[run.platform]}</Badge>
              {run.interpreter && (
                <Badge variant="secondary" className="font-mono">
                  {run.interpreter}
                </Badge>
              )}
            </div>
          </div>
          <pre
            className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all"
            data-testid="run-history-command"
          >
            {run.command}
          </pre>
          {run.terminal ? (
            <p className="text-sm text-muted-foreground" data-testid="run-history-terminal">
              Ran in a terminal on {run.hosts.map((h) => h.connection_name).join(", ")}. What it printed there is not kept.
            </p>
          ) : (
            <section
              aria-label="Results"
              className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(17.5rem,100%),1fr))]"
            >
              {run.hosts.map((host) => (
                <ScriptResultCard
                  key={host.connection_id}
                  step={toStep(host)}
                  cutNote="Only the start of a long output is kept."
                />
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
