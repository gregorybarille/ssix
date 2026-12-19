import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Play, Square } from "lucide-react";
import type { Connection } from "@/types";
import { Button, BUTTON_ROW } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { StatusIcon } from "@/components/ui/status-icon";
import { ConnectError } from "@/components/terminal/HostKeyChanged";
import { connectionsInFolder, knownFolderPaths } from "@/lib/folders";
import { formatDuration, type ScriptRunStep } from "@/lib/scripts";
import { useFirstScreen } from "@/hooks/useFirstScreen";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { groupConnectionsByTag } from "@/lib/tags";
import { cn } from "@/lib/utils";
import type { RunWhere } from "@/services/run";

const WHERE_LABELS: Record<RunWhere, string> = {
  terminal: "Terminal",
  typed: "Terminal, I press Enter",
  results: "Results",
};

interface RunAreaProps {
  /** What runs: a saved item, or the command's editor. */
  children: ReactNode;
  hosts: Connection[];
  /** The hosts ticked to start with. */
  initialHosts: readonly string[];
  /** Where it runs on so many hosts, unless chosen here. */
  defaultWhere: (hosts: number) => RunWhere;
  /** Where it was chosen to run, or null. */
  chosenWhere: RunWhere | null;
  onChooseWhere: (where: RunWhere) => void;
  /** It can run in a terminal at all: not a script. */
  terminal: boolean;
  /** Why this command cannot run in a terminal, or null. */
  terminalProblem: string | null;
  /** Why it cannot be typed there without running, or null. */
  typingProblem: string | null;
  canClose: boolean;
  closeOnSuccess: boolean;
  onCloseOnSuccess: (on: boolean) => void;
  /** Its latest run, if it has one. */
  steps: ScriptRunStep[] | null;
  /** The text that run sent, which may differ from what shows now. */
  commandRan?: string;
  running: boolean;
  /** Something else is running; one runs at a time. */
  otherRunning: boolean;
  cancelling: boolean;
  /** There is something to run: false for a blank command. */
  ready: boolean;
  onRun: (hosts: Connection[], where: RunWhere) => void;
  onCancel: () => void;
}

/**
 * A button that ticks a group of hosts at once (a tag's or a folder's), as a
 * group's menu acts on it elsewhere. Each item says how many hosts it ticks.
 */
function TickGroupMenu({
  label,
  testId,
  disabled,
  groups,
  onTick,
}: {
  label: string;
  testId: string;
  disabled: boolean;
  groups: { key: string; label: string; ids: string[] }[];
  onTick: (ids: readonly string[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* One width for both, as a row of buttons has. */}
        <Button size="xs" variant="outline" className="min-w-24" disabled={disabled} aria-label={`Tick ${label.toLowerCase()}`} data-testid={testId}>
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {groups.map((group) => (
          <DropdownMenuItem key={group.key} onSelect={() => onTick(group.ids)} data-testid={`${testId}-item`}>
            {group.label}
            <span className="ml-auto pl-3 text-xs text-muted-foreground">
              <span className="sr-only">, </span>
              {group.ids.length}
              <span className="sr-only">{group.ids.length === 1 ? " host" : " hosts"}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_STEPS: ScriptRunStep[] = [];

/** One host to tick; redrawn only when its own tick or `disabled` changes. */
const HostRow = memo(function HostRow({
  host,
  picked,
  disabled,
  onToggle,
}: {
  host: Connection;
  picked: boolean;
  disabled: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  return (
    <label
      className="flex items-center gap-2 text-sm cursor-pointer min-w-0"
      data-testid="script-host"
      data-name={host.name}
    >
      <Checkbox checked={picked} onCheckedChange={(v) => onToggle(host.id, v === true)} disabled={disabled} />
      <span className="truncate">{host.name}</span>
    </label>
  );
});

/** The Run panel's hosts, where it runs, Run, and one result per host. */
export function RunArea({
  children,
  hosts,
  initialHosts,
  defaultWhere,
  chosenWhere,
  onChooseWhere,
  terminal,
  terminalProblem,
  typingProblem,
  canClose,
  closeOnSuccess,
  onCloseOnSuccess,
  steps,
  commandRan,
  running,
  otherRunning,
  cancelling,
  ready,
  onRun,
  onCancel,
}: RunAreaProps) {
  const whereId = useId();
  const countId = useId();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initialHosts));
  const allPicked = hosts.length > 0 && hosts.every((h) => picked.has(h.id));
  const toggle = useLatestCallback((id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    }),
  );
  // In list order.
  const targets = hosts.filter((h) => picked.has(h.id));
  // "typed" stays chosen when it cannot be: falling back would run what was not to run.
  const where: RunWhere =
    !terminal || (terminalProblem && chosenWhere !== "typed") ? "results" : (chosenWhere ?? defaultWhere(targets.length));
  const cannotType =
    where === "typed" ? (typingProblem ?? (targets.length > 1 ? "It can be typed on one host only." : null)) : null;
  // Groups to tick at once, as a tag's or a folder's menu acts on them elsewhere.
  const tagGroups = useMemo(() => groupConnectionsByTag(hosts, false), [hosts]);
  const folderGroups = useMemo(
    () =>
      knownFolderPaths(hosts).map((path) => ({ path, ids: connectionsInFolder(hosts, path).map((h) => h.id) })),
    [hosts],
  );
  // Many hosts: the first screen at once, the rest in steps.
  const shownHosts = useFirstScreen(hosts);
  const shownSteps = useFirstScreen(steps ?? NO_STEPS);
  const tick = (ids: readonly string[]) => setPicked((prev) => new Set([...prev, ...ids]));
  // Results start under the fold: a run brings them up once, as it starts, and
  // never again while its output comes in, so a reader who scrolled stays put.
  // The Run row goes to the top, so Cancel stays in sight above them.
  const runRow = useRef<HTMLDivElement>(null);
  const showResults = useRef(false);
  useEffect(() => {
    if (!showResults.current || !steps?.length) return;
    showResults.current = false;
    runRow.current?.scrollIntoView({ block: "start" });
  }, [steps]);

  return (
    <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-6 space-y-5" data-testid="script-run-area">
      {children}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium mb-2">Hosts</legend>
        {hosts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No direct or jump host connections yet. Port forwards cannot run commands.
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <label className="mr-2 flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox
                  checked={allPicked}
                  onCheckedChange={(v) => setPicked(v === true ? new Set(hosts.map((h) => h.id)) : new Set())}
                  disabled={running}
                  data-testid="script-hosts-all"
                />
                All
              </label>
              {tagGroups.length > 0 && (
                <TickGroupMenu
                  label="Tag…"
                  testId="script-hosts-tag"
                  disabled={running}
                  groups={tagGroups.map((g) => ({ key: g.key, label: g.label, ids: g.connections.map((c) => c.id) }))}
                  onTick={tick}
                />
              )}
              {folderGroups.length > 0 && (
                <TickGroupMenu
                  label="Folder…"
                  testId="script-hosts-folder"
                  disabled={running}
                  groups={folderGroups.map(({ path, ids }) => ({ key: path, label: path, ids }))}
                  onTick={tick}
                />
              )}
            </div>
            {/* Scrolls by itself, so Run stays in sight with many hosts. */}
            <div className="grid max-h-44 gap-1.5 overflow-y-auto rounded-md border p-2 grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
              {shownHosts.map((host) => (
                <HostRow key={host.id} host={host} picked={picked.has(host.id)} disabled={running} onToggle={toggle} />
              ))}
            </div>
          </>
        )}
      </fieldset>

      {terminal && (
        <div className="space-y-2">
          <Label id={whereId}>Run in</Label>
          <RadioGroup
            aria-labelledby={whereId}
            value={where}
            onValueChange={(v) => onChooseWhere(v as RunWhere)}
            className="flex flex-wrap gap-2"
          >
            {(Object.keys(WHERE_LABELS) as RunWhere[]).map((value) => (
              <RadioGroupItem
                key={value}
                value={value}
                disabled={value === "terminal" && !!terminalProblem}
                className={cn(
                  "px-3 py-1 text-sm rounded-md border transition-colors disabled:opacity-50",
                  "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
                  "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
                )}
                data-testid={`run-where-${value}`}
              >
                {WHERE_LABELS[value]}
              </RadioGroupItem>
            ))}
          </RadioGroup>
          {(cannotType ?? terminalProblem) && (
            <p role="status" className="text-xs text-muted-foreground" data-testid="run-where-problem">
              {cannotType ?? terminalProblem}
            </p>
          )}
          {where === "terminal" && (
            <label className={cn("flex items-center gap-2 text-sm", canClose ? "cursor-pointer" : "opacity-50")}>
              <Checkbox
                checked={canClose && closeOnSuccess}
                disabled={!canClose}
                onCheckedChange={(v) => onCloseOnSuccess(v === true)}
                data-testid="run-close-on-success"
              />
              Close the terminal if it succeeds
            </label>
          )}
        </div>
      )}

      <div ref={runRow} className={cn(BUTTON_ROW, "scroll-mt-4")} data-testid="run-row">
        <Button
          className="min-w-28"
          onClick={() => {
            showResults.current = where === "results";
            onRun(targets, where);
          }}
          disabled={!ready || targets.length === 0 || !!cannotType || (where === "results" && (running || otherRunning))}
          aria-busy={running}
          aria-describedby={countId}
          data-testid="script-run"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          {running && where === "results" ? "Running…" : where === "typed" ? "Type" : "Run"}
        </Button>
        {running && (
          <Button
            variant="outline"
            className="min-w-28"
            onClick={onCancel}
            disabled={cancelling}
            aria-busy={cancelling}
            data-testid="script-cancel"
          >
            <Square className="h-4 w-4" aria-hidden="true" />
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        )}
        <span id={countId} className="text-sm text-muted-foreground" data-testid="script-run-hosts">
          on {targets.length} host{targets.length === 1 ? "" : "s"}
        </span>
        {otherRunning && where === "results" && (
          <p className="text-sm text-muted-foreground">Another run is going.</p>
        )}
      </div>

      {steps && steps.length > 0 && (
        // As tall as the panel at least, so the Run row above can come to the top.
        <div className="min-h-full space-y-5" data-testid="run-results">
          {commandRan !== undefined && (
            <p className="truncate text-xs text-muted-foreground" data-testid="command-ran">
              Results of <code className="font-mono text-foreground">{commandRan.trim().split("\n")[0]}</code>
              {commandRan.trim().includes("\n") && " …"}
            </p>
          )}
          <section
            aria-label="Results"
            className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(17.5rem,100%),1fr))]"
            aria-live="polite"
            aria-busy={running}
          >
            {shownSteps.map((step) => (
              <ScriptResultCard key={step.connectionId} step={step} />
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

/** What one host gave: how it ended and what it printed. Redrawn only when its step changes. */
export const ScriptResultCard = memo(function ScriptResultCard({
  step,
  cutNote = "Output was cut at 1 MiB per stream.",
}: {
  step: ScriptRunStep;
  cutNote?: string;
}) {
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
              <p className="text-muted-foreground-soft">{cutNote}</p>
            )}
          </>
        )}
      </div>
    </article>
  );
});
