import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Play, Plus, Square } from "lucide-react";
import type { CommandInput, Connection, Script, ScriptInput } from "@/types";
import { Button, HEADER_BUTTON } from "../ui/button";
import { Badge } from "../ui/badge";
import { Checkbox } from "../ui/checkbox";
import { ErrorBanner } from "../ui/error-banner";
import { Label } from "../ui/label";
import { StatusIcon } from "../ui/status-icon";
import { Textarea } from "../ui/textarea";
import { DeleteItemDialog, editDeleteItems } from "@/components/common/ItemActions";
import { useItemMenu } from "@/components/common/ItemMenu";
import { ScriptForm } from "@/components/scripts/ScriptForm";
import { ScriptPlatformChoice } from "@/components/scripts/ScriptPlatformChoice";
import { ConnectError } from "@/components/terminal/HostKeyChanged";
import { COMMAND_ID, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { saveAsSnippet } from "@/store/useSnippetsStore";
import { useEditorPanel } from "@/hooks/useEditorPanel";
import { isBulkActionable } from "@/services/bulk-actions";
import { sizeError } from "@/lib/formRules";
import {
  formatDuration,
  planScriptRun,
  PLATFORM_LABELS,
  type ScriptRunStep,
} from "@/lib/scripts";
import { cn } from "@/lib/utils";
import { groupConnectionsByTag } from "@/lib/tags";
import { connectionsInFolder, knownFolderPaths } from "@/lib/folders";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";

const ROW = "group flex items-center gap-1 rounded-md pr-1";
const ROW_BUTTON =
  "flex-1 min-w-0 text-left px-2 py-1.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The Scripts tab: on the left the command to run once, then the saved
 * scripts; on the right the run area of the one selected (hosts to run it
 * on, then one result per host). The editor opens in the side panel.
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
    command,
    setCommand,
    selectedId,
    select,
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
        command: s.command,
        setCommand: s.setCommand,
        selectedId: s.selectedId,
        select: s.select,
      })),
    );
  const connections = useConnectionsStore((s) => s.connections);
  const hosts = useMemo(() => connections.filter(isBulkActionable), [connections]);

  useEffect(() => {
    void fetchScripts();
  }, [fetchScripts]);
  // A host asked for from a connection's menu stays picked while scripts are looked through.
  const hostAsked = useScriptsStore((s) => s.hostAsked);

  // The row picked, else the last run's, else the first script. No script (null) is the command.
  const wanted = selectedId ?? run?.scriptId ?? null;
  const selected =
    wanted === COMMAND_ID ? null : (scripts.find((s) => s.id === wanted) ?? scripts[0] ?? null);
  const shownId = selected?.id ?? COMMAND_ID;
  // What `run_command` refuses, under the field.
  const commandError = selected ? undefined : sizeError("Command", command.body, 256);

  const { editing, openEditor, closeEditor, setFormGuard } = useEditorPanel<Script, CommandInput>();

  const [confirmDelete, setConfirmDelete] = useState<Script | null>(null);
  const rowMenu = useItemMenu<Script>(
    (script) => editDeleteItems("script", () => openEditor(script), () => setConfirmDelete(script)),
    { keyOf: (script) => script.id, moreTestId: () => "script-row-more" },
  );

  const submit = async (input: ScriptInput) => {
    const saved = editing?.item
      ? await updateScript(editing.item.id, input)
      : await addScript(input);
    select(saved.id);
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
          <Plus className="h-4 w-4" aria-hidden="true" />
          Script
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
      <div className="flex flex-1 min-h-0">
        <ul
          className="w-60 shrink-0 border-r border-border overflow-y-auto p-2 space-y-1"
          aria-label="Scripts"
          data-testid="script-list"
        >
          <li className={cn(ROW, selected ? "hover:bg-accent/50" : "bg-accent")} data-testid="command-row">
            <button
              type="button"
              className={ROW_BUTTON}
              aria-current={selected ? undefined : "true"}
              onClick={() => {
                select(COMMAND_ID);
                // Picked to type in it. Already shown, the field is there; else it takes the keyboard as it appears.
                document.getElementById("command-body")?.focus();
              }}
              data-testid="command-row-select"
            >
              <span className="block text-sm font-medium truncate">Command</span>
              <span className="block text-xs text-muted-foreground-soft truncate">Run once, not saved</span>
            </button>
          </li>
          {scripts.length === 0 && (
            <li className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-muted-foreground-soft">
              No scripts yet
              <Button size="xs" variant="ghost" onClick={() => openEditor(null)} aria-label="New script" data-testid="empty-add-script">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Script
              </Button>
            </li>
          )}
          {scripts.map((script) => (
            <li
              key={script.id}
              className={cn(ROW, script.id === shownId ? "bg-accent" : "hover:bg-accent/50")}
              data-testid="script-row"
              data-name={script.name}
              {...rowMenu.rowProps(script)}
            >
              <button
                type="button"
                className={ROW_BUTTON}
                aria-current={script.id === shownId ? "true" : undefined}
                onClick={() => select(script.id)}
                data-testid="script-row-select"
              >
                <span className="block text-sm font-medium truncate">{script.name}</span>
                <span className="block text-xs font-mono text-muted-foreground-soft truncate">
                  {script.platform === "windows" && "Windows · "}
                  {script.interpreter}
                </span>
              </button>
              {rowMenu.moreButton(script)}
            </li>
          ))}
        </ul>
        {rowMenu.menu}
        <ScriptRunArea
          key={shownId}
          hosts={hosts}
          hostAsked={hostAsked}
          steps={run?.scriptId === shownId ? run.steps : null}
          commandRan={run?.scriptId === shownId ? run.commandRan : undefined}
          running={running && run?.scriptId === shownId}
          otherRunning={running && run?.scriptId !== shownId}
          cancelling={cancelling}
          ready={selected !== null || (command.body.trim() !== "" && !commandError)}
          onRun={(steps) => void runScript(shownId, steps)}
          onCancel={() => void cancelRun()}
        >
          {selected ? (
            <ScriptSummary script={selected} />
          ) : (
            <CommandEditor
              command={command}
              error={commandError}
              // Only when asked for, by its row or a connection's menu: shown because
              // there is nothing else to show, it leaves the keyboard where it is.
              asked={selectedId === COMMAND_ID}
              onChange={setCommand}
              onSaveAsScript={() => openEditor(null, command)}
              onSaveAsSnippet={() => saveAsSnippet(command.body)}
            />
          )}
        </ScriptRunArea>
      </div>

      {editing && (
        <ScriptForm
          key={editing.key}
          script={editing.item}
          prefill={editing.prefill}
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

function ScriptSummary({ script }: { script: Script }) {
  return (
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
  );
}

interface CommandEditorProps {
  command: CommandInput;
  /** Why the command cannot run as it is. */
  error: string | undefined;
  /** The command was picked, so its field takes the keyboard as it appears. */
  asked: boolean;
  onChange: (patch: Partial<CommandInput>) => void;
  onSaveAsScript: () => void;
  onSaveAsSnippet: () => void;
}

/** The command to run once: where a saved script shows its name and body. */
function CommandEditor({ command, error, asked, onChange, onSaveAsScript, onSaveAsSnippet }: CommandEditorProps) {
  const blank = command.body.trim() === "";
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="command-body">Command *</Label>
        <Textarea
          id="command-body"
          autoFocus={asked}
          className="max-h-64 text-xs"
          spellCheck={false}
          placeholder={command.platform === "windows" ? "Get-Date" : "uptime"}
          value={command.body}
          onChange={(e) => onChange({ body: e.target.value })}
          aria-required="true"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "command-body-error" : undefined}
          data-testid="command-body"
        />
        {error && (
          <p id="command-body-error" role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <ScriptPlatformChoice
        prefix="command"
        value={command.platform}
        onChange={(platform) => onChange({ platform })}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="min-w-28"
          disabled={blank}
          onClick={onSaveAsScript}
          data-testid="command-save-script"
        >
          Save as script…
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="min-w-28"
          disabled={blank}
          onClick={onSaveAsSnippet}
          data-testid="command-save-snippet"
        >
          Save as snippet…
        </Button>
      </div>
    </div>
  );
}

interface ScriptRunAreaProps {
  /** What runs: a saved script's summary, or the command's editor. */
  children: ReactNode;
  hosts: Connection[];
  /** The hosts to start with, in place of the last run's. */
  hostAsked: string | string[] | null;
  /** This script's latest run, if it has one. */
  steps: ScriptRunStep[] | null;
  /** The command that run sent, which its field may no longer show. */
  commandRan?: string;
  /** This script is running. */
  running: boolean;
  /** Another script is running; one runs at a time. */
  otherRunning: boolean;
  cancelling: boolean;
  /** There is something to run: false for a blank command. */
  ready: boolean;
  onRun: (steps: ScriptRunStep[]) => void;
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
        <Button size="xs" variant="outline" className="min-w-24" disabled={disabled} data-testid={testId}>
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

function ScriptRunArea({
  children,
  hosts,
  hostAsked,
  steps,
  commandRan,
  running,
  otherRunning,
  cancelling,
  ready,
  onRun,
  onCancel,
}: ScriptRunAreaProps) {
  // Start from the hosts of the last run, so running again is one click.
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(hostAsked ? [hostAsked].flat() : (steps?.map((s) => s.connectionId) ?? [])),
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
  // Groups to tick at once, as a tag's or a folder's menu acts on them elsewhere.
  const tagGroups = useMemo(() => groupConnectionsByTag(hosts, false), [hosts]);
  const folderGroups = useMemo(
    () =>
      knownFolderPaths(hosts).map((path) => ({ path, ids: connectionsInFolder(hosts, path).map((h) => h.id) })),
    [hosts],
  );
  const tick = (ids: readonly string[]) => setPicked((prev) => new Set([...prev, ...ids]));

  return (
    <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-5" data-testid="script-run-area">
      {children}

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
            {(tagGroups.length > 0 || folderGroups.length > 0) && (
              <div className="flex flex-wrap gap-2 pl-6">
                {tagGroups.length > 0 && (
                  <TickGroupMenu
                    label="Tick tag…"
                    testId="script-hosts-tag"
                    disabled={running}
                    groups={tagGroups.map((g) => ({ key: g.key, label: g.label, ids: g.connections.map((c) => c.id) }))}
                    onTick={tick}
                  />
                )}
                {folderGroups.length > 0 && (
                  <TickGroupMenu
                    label="Tick folder…"
                    testId="script-hosts-folder"
                    disabled={running}
                    groups={folderGroups.map(({ path, ids }) => ({ key: path, label: path, ids }))}
                    onTick={tick}
                  />
                )}
              </div>
            )}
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
          disabled={running || otherRunning || !ready || plan.length === 0}
          aria-busy={running}
          data-testid="script-run"
        >
          <Play className="h-4 w-4 mr-1" aria-hidden="true" />
          {running
            ? "Running…"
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
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        )}
        {otherRunning && (
          <p className="text-sm text-muted-foreground">Another script is running.</p>
        )}
      </div>

      {steps && steps.length > 0 && commandRan !== undefined && (
        <p className="truncate text-xs text-muted-foreground" data-testid="command-ran">
          Results of <code className="font-mono text-foreground">{commandRan.trim().split("\n")[0]}</code>
          {commandRan.trim().includes("\n") && " …"}
        </p>
      )}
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
