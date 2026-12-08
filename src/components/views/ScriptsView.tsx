import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { FileCode, Play, Plus, Square } from "lucide-react";
import type { Connection, Script, ScriptInput } from "@/types";
import { Button, HEADER_BUTTON } from "../ui/button";
import { Badge } from "../ui/badge";
import { Checkbox } from "../ui/checkbox";
import { EmptyState } from "../ui/EmptyState";
import { ErrorBanner } from "../ui/error-banner";
import { StatusIcon } from "../ui/status-icon";
import { DeleteItemDialog, ItemRowActions } from "../ItemActions";
import { ScriptForm } from "../ScriptForm";
import { ConnectError } from "../HostKeyChanged";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useEditorPanel } from "@/hooks/useEditorPanel";
import { isBulkActionable } from "@/lib/bulk-actions";
import {
  formatDuration,
  planScriptRun,
  PLATFORM_LABELS,
  type ScriptRunStep,
} from "@/lib/scripts";
import { cn } from "@/lib/utils";

/**
 * The Scripts tab: saved scripts on the left, the selected script's run
 * area on the right (hosts to run it on, then one result per host). The
 * editor opens in the side panel.
 */
export function ScriptsView() {
  const {
    scripts,
    loadError,
    fetchScripts,
    addScript,
    updateScript,
    deleteScript,
    run,
    running,
    cancelling,
    runScript,
    cancelRun,
  } =
    useScriptsStore(
      useShallow((s) => ({
        scripts: s.scripts,
        loadError: s.error,
        fetchScripts: s.fetchScripts,
        addScript: s.addScript,
        updateScript: s.updateScript,
        deleteScript: s.deleteScript,
        run: s.run,
        running: s.running,
        cancelling: s.cancelling,
        runScript: s.runScript,
        cancelRun: s.cancelRun,
      })),
    );
  const connections = useConnectionsStore((s) => s.connections);
  const hosts = useMemo(() => connections.filter(isBulkActionable), [connections]);

  useEffect(() => {
    void fetchScripts();
  }, [fetchScripts]);
  // A host asked for from a connection's menu stays picked while scripts are looked through.
  const hostAsked = useScriptsStore((s) => s.hostAsked);
  useEffect(() => () => useScriptsStore.setState({ hostAsked: null }), []);

  const [selectedId, setSelectedId] = useState<string | null>(run?.scriptId ?? null);
  const selected = scripts.find((s) => s.id === selectedId) ?? scripts[0] ?? null;

  const { editing, openEditor, closeEditor, setFormGuard } = useEditorPanel<Script>();

  const [confirmDelete, setConfirmDelete] = useState<Script | null>(null);

  const submit = async (input: ScriptInput) => {
    const saved = editing?.item
      ? await updateScript(editing.item.id, input)
      : await addScript(input);
    setSelectedId(saved.id);
    return saved;
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold">Scripts</h1>
        <Button
          size="sm"
          className={HEADER_BUTTON}
          onClick={() => openEditor(null)}
          aria-label="New script"
          data-testid="add-script-button"
        >
          <Plus className="h-4 w-4 mr-1" aria-hidden="true" />
          New
        </Button>
      </div>
      {loadError && (
        <ErrorBanner
          className="mx-6 mt-2"
          message={`Could not load scripts: ${loadError}`}
          onRetry={() => void fetchScripts()}
          testId="scripts-load-error"
        />
      )}
      {scripts.length === 0 ? (
        <EmptyState
          icon={FileCode}
          title="No scripts yet"
          hint="Save a script once, then run it on several hosts at the same time."
        />
      ) : (
        <div className="flex flex-1 min-h-0">
          <ul
            className="w-60 shrink-0 border-r border-border overflow-y-auto p-2 space-y-1"
            aria-label="Scripts"
            data-testid="script-list"
          >
            {scripts.map((script) => (
              <li
                key={script.id}
                className={cn(
                  "group flex items-center gap-1 rounded-md pr-1",
                  script.id === selected?.id ? "bg-accent" : "hover:bg-accent/50",
                )}
                data-testid="script-row"
                data-name={script.name}
              >
                <button
                  type="button"
                  className="flex-1 min-w-0 text-left px-2 py-1.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-current={script.id === selected?.id ? "true" : undefined}
                  onClick={() => setSelectedId(script.id)}
                  data-testid="script-row-select"
                >
                  <span className="block text-sm font-medium truncate">{script.name}</span>
                  <span className="block text-xs font-mono text-muted-foreground-soft truncate">
                    {script.platform === "windows" && "Windows · "}
                    {script.interpreter}
                  </span>
                </button>
                <ItemRowActions
                  name={script.name}
                  testIdPrefix="script"
                  onEdit={() => openEditor(script)}
                  onDelete={() => setConfirmDelete(script)}
                />
              </li>
            ))}
          </ul>
          {selected && (
            <ScriptRunArea
              key={selected.id}
              script={selected}
              hosts={hosts}
              hostAsked={hostAsked}
              steps={run?.scriptId === selected.id ? run.steps : null}
              running={running && run?.scriptId === selected.id}
              otherRunning={running && run?.scriptId !== selected.id}
              cancelling={cancelling}
              onRun={(steps) => void runScript(selected.id, steps)}
              onCancel={() => void cancelRun()}
            />
          )}
        </div>
      )}

      {editing && (
        <ScriptForm
          key={editing.key}
          script={editing.item}
          takenNames={scripts.filter((s) => s.id !== editing.item?.id).map((s) => s.name)}
          onSubmit={submit}
          onClose={closeEditor}
          onGuardChange={setFormGuard}
        />
      )}
      <DeleteItemDialog
        item={confirmDelete}
        kind="script"
        onClose={() => setConfirmDelete(null)}
        onDelete={async (script) => {
          await deleteScript(script.id);
          if (editing?.item?.id === script.id) closeEditor();
        }}
      />
    </div>
  );
}

interface ScriptRunAreaProps {
  script: Script;
  hosts: Connection[];
  /** The one host to start with, in place of the last run's. */
  hostAsked: string | null;
  /** This script's latest run, if it has one. */
  steps: ScriptRunStep[] | null;
  /** This script is running. */
  running: boolean;
  /** Another script is running; one runs at a time. */
  otherRunning: boolean;
  cancelling: boolean;
  onRun: (steps: ScriptRunStep[]) => void;
  onCancel: () => void;
}

function ScriptRunArea({
  script,
  hosts,
  hostAsked,
  steps,
  running,
  otherRunning,
  cancelling,
  onRun,
  onCancel,
}: ScriptRunAreaProps) {
  // Start from the hosts of the last run, so running again is one click.
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(hostAsked ? [hostAsked] : (steps?.map((s) => s.connectionId) ?? [])),
  );
  const allPicked = hosts.length > 0 && hosts.every((h) => picked.has(h.id));
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const plan = planScriptRun(hosts, picked);

  return (
    <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-5" data-testid="script-run-area">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold truncate">{script.name}</h2>
          <Badge variant="outline" data-testid="script-platform">
            {PLATFORM_LABELS[script.platform]}
          </Badge>
          <Badge variant="secondary" className="font-mono">
            {script.interpreter}
          </Badge>
        </div>
        <pre className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre">
          {script.body}
        </pre>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium mb-2">Run on</legend>
        {hosts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No direct or jump host connections yet. Port forwards cannot run scripts.
          </p>
        ) : (
          <>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={allPicked}
                onCheckedChange={(v) =>
                  setPicked(v === true ? new Set(hosts.map((h) => h.id)) : new Set())
                }
                disabled={running}
                data-testid="script-hosts-all"
              />
              All hosts
            </label>
            <div className="grid gap-1.5 pl-6 sm:grid-cols-2">
              {hosts.map((host) => (
                <label
                  key={host.id}
                  className="flex items-center gap-2 text-sm cursor-pointer min-w-0"
                  data-testid="script-host"
                  data-name={host.name}
                >
                  <Checkbox
                    checked={picked.has(host.id)}
                    onCheckedChange={(v) => toggle(host.id, v === true)}
                    disabled={running}
                  />
                  <span className="truncate">{host.name}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </fieldset>

      <div className="flex items-center gap-2">
        <Button
          onClick={() => onRun(plan)}
          disabled={running || otherRunning || plan.length === 0}
          aria-busy={running}
          data-testid="script-run"
        >
          <Play className="h-4 w-4 mr-1" aria-hidden="true" />
          {running
            ? "Running..."
            : `Run on ${plan.length} host${plan.length === 1 ? "" : "s"}`}
        </Button>
        {running && (
          <Button
            variant="outline"
            onClick={onCancel}
            disabled={cancelling}
            aria-busy={cancelling}
            data-testid="script-cancel"
          >
            <Square className="h-4 w-4 mr-1" aria-hidden="true" />
            {cancelling ? "Cancelling..." : "Cancel"}
          </Button>
        )}
        {otherRunning && (
          <p className="text-sm text-muted-foreground">Another script is running.</p>
        )}
      </div>

      {steps && steps.length > 0 && (
        <section
          aria-label="Results"
          className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(280px,1fr))]"
          aria-live="polite"
          aria-busy={running}
        >
          {steps.map((step) => (
            <ScriptResultCard key={step.connectionId} step={step} />
          ))}
        </section>
      )}
    </div>
  );
}

function ScriptResultCard({ step }: { step: ScriptRunStep }) {
  const { result } = step;
  const summary = result
    ? `${result.end} · ${formatDuration(result.duration_ms)}`
    : step.status === "running"
      ? "running…"
      : step.status === "pending"
        ? "waiting for its turn…"
        : null;
  return (
    <article
      className="rounded-md border min-w-0 flex flex-col"
      data-testid="script-result"
      data-name={step.connectionName}
      data-status={step.status}
      data-exit-code={result?.exit_code ?? undefined}
    >
      <header className="flex items-start gap-2 px-3 py-2 border-b">
        <StatusIcon status={step.status} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium truncate">{step.connectionName}</div>
          {summary && <div className="text-xs text-muted-foreground">{summary}</div>}
        </div>
      </header>
      <div className="p-3 space-y-2 text-xs">
        {step.error && (
          <div className="text-destructive break-words">
            <ConnectError error={step.error} testId="script-result-trust-host-key" />
          </div>
        )}
        {result && (
          <>
            {result.stdout && (
              <pre
                className="max-h-64 overflow-auto font-mono whitespace-pre-wrap break-words"
                data-testid="script-result-stdout"
              >
                {result.stdout}
              </pre>
            )}
            {result.stderr && (
              <div>
                <div className="text-muted-foreground-soft mb-1">stderr</div>
                <pre
                  className="max-h-48 overflow-auto font-mono whitespace-pre-wrap break-words"
                  data-testid="script-result-stderr"
                >
                  {result.stderr}
                </pre>
              </div>
            )}
            {!result.stdout && !result.stderr && (
              <p className="text-muted-foreground-soft">No output.</p>
            )}
            {result.truncated && (
              <p className="text-muted-foreground-soft">Output was cut at 1 MiB per stream.</p>
            )}
          </>
        )}
      </div>
    </article>
  );
}
