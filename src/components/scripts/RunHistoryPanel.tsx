import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeft, Bookmark, History, Play, SquareTerminal, Trash2 } from "lucide-react";
import type { RunHost, RunRecord } from "@/types";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
            <RunDetail key={shownId} id={shownId} snippetsRead={snippetsRead} onBack={back} keepFocus={keepFocus} />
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
      </DialogContent>
    </Dialog>
  );
}

interface RunDetailProps {
  id: string;
  snippetsRead: boolean;
  onBack: () => void;
  keepFocus: (opener: HTMLButtonElement | null) => (event: Event) => void;
}

function RunDetail({ id, snippetsRead, onBack, keepFocus }: RunDetailProps) {
  const [run, setRun] = useState<RunRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  /** Opening it would replace what is typed in the Run panel: asked first. */
  const [replacing, setReplacing] = useState<{ save: boolean } | null>(null);
  const againButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  /** The one of the two that asked, for the focus. */
  const asked = useRef(againButton);
  const open = (save: boolean) => {
    if (!run) return;
    if (!typedCommandAtRisk(run)) return openRunAgain(run, save);
    asked.current = save ? saveButton : againButton;
    setReplacing({ save });
  };
  const deleteRun = useRunHistoryStore((s) => s.deleteRun);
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
  // One for an interpreter cannot be typed in the Run panel.
  const canSave = !!run && !run.interpreter && (!run.snippet_id || again === "deleted");
  return (
    <div className="space-y-4" data-testid="run-history-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="min-w-24" autoFocus onClick={onBack} data-testid="run-history-back">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Button>
        <Button
          ref={againButton}
          variant="outline"
          size="sm"
          className="min-w-24"
          disabled={again !== "yes"}
          onClick={() => open(false)}
          aria-label="Run again…"
          title="Choose the hosts and run it again"
          data-testid="run-history-again"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          Run…
        </Button>
        {canSave && (
          <Button
            ref={saveButton}
            variant="outline"
            size="sm"
            className="min-w-24"
            onClick={() => open(true)}
            aria-label="Save as snippet…"
            title="Save this command as a snippet"
            data-testid="run-history-save"
          >
            <Bookmark className="h-4 w-4" aria-hidden="true" />
            Save…
          </Button>
        )}
        <Button
          ref={deleteButton}
          variant="outline"
          size="sm"
          className="min-w-24"
          onClick={() => setDeleting(true)}
          aria-label="Delete this run…"
          data-testid="run-history-delete"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Delete…
        </Button>
      </div>
      {again === "deleted" && (
        <p className="text-xs text-muted-foreground" data-testid="run-history-deleted">
          Its snippet was deleted, so it cannot run from here.{canSave && " Save it to run it again."}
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
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this run?"
        description="Delete it from the history, with what it printed? This cannot be undone."
        confirmLabel="Delete"
        variant="destructive"
        testId="run-history-delete-dialog"
        onConfirm={async () => {
          await deleteRun(id);
          onBack();
        }}
        onCloseAutoFocus={(event) => keepFocus(deleteButton.current)(event)}
      />
      <ConfirmDialog
        open={!!replacing}
        onOpenChange={(open) => !open && setReplacing(null)}
        title="Replace the command in the Run panel?"
        description="The Run panel still holds another command. This one takes its place."
        confirmLabel="Replace"
        testId="run-history-replace-dialog"
        onConfirm={() => {
          if (run) openRunAgain(run, replacing?.save);
        }}
        onCloseAutoFocus={(event) => keepFocus(asked.current.current)(event)}
      />
    </div>
  );
}
