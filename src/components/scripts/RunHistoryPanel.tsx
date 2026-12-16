import { useEffect, useState } from "react";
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
import { canSaveRun, openRunAgain, runAgainProblem } from "@/services/runHistory";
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
  useEffect(() => {
    void fetchRuns();
    // Whether a run's snippet is still saved decides its buttons.
    void useSnippetsStore.getState().fetchSnippets();
    void useScriptsStore.getState().fetchScripts();
  }, [fetchRuns]);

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
        {shownId ? (
          <RunDetail key={shownId} id={shownId} onBack={back} />
        ) : (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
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
          </div>
        )}
        <ConfirmDialog
          open={clearing}
          onOpenChange={setClearing}
          title="Clear the run history?"
          description={`Delete ${runs.length === 1 ? "the run" : `all ${runs.length} runs`} and what ${runs.length === 1 ? "it" : "they"} printed? This cannot be undone.`}
          confirmLabel="Clear"
          variant="destructive"
          testId="run-history-clear-dialog"
          onConfirm={clearRuns}
        />
      </DialogContent>
    </Dialog>
  );
}

function RunDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [run, setRun] = useState<RunRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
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

  const problem = run && runAgainProblem(run);
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4" data-testid="run-history-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="min-w-24" autoFocus onClick={onBack} data-testid="run-history-back">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="min-w-24"
          disabled={!run || !!problem}
          onClick={() => run && openRunAgain(run)}
          aria-label="Run again…"
          title={problem ?? "Choose the hosts and run it again"}
          data-testid="run-history-again"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          Run…
        </Button>
        {run && canSaveRun(run) && (
          <Button
            variant="outline"
            size="sm"
            className="min-w-24"
            onClick={() => openRunAgain(run, true)}
            aria-label="Save as snippet…"
            title="Save this command as a snippet"
            data-testid="run-history-save"
          >
            <Bookmark className="h-4 w-4" aria-hidden="true" />
            Save…
          </Button>
        )}
        <Button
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
      />
    </div>
  );
}
