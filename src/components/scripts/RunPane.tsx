import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Bookmark } from "lucide-react";
import type { Script, ScriptPlatform } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { missingVariables, VariableFields } from "@/components/snippets/VariableFields";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { errorMessage } from "@/lib/errors";
import { nameError, sizeError } from "@/lib/formRules";
import { submitWithoutReset } from "@/lib/formSubmit";
import { PLATFORM_LABELS } from "@/lib/scripts";
import { isBulkActionable } from "@/services/bulk-actions";
import { canCloseOnSuccess, defaultWhere, runnableId, startRun, terminalProblem, typingProblem, type Runnable, type RunWhere } from "@/services/run";
import { fillVariables, snippetVariables } from "@/services/snippets";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useScriptsStore, type RunPanelRequest } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { CommandField } from "./CommandField";
import { RunArea } from "./RunArea";
import { ScriptPlatformChoice } from "./ScriptPlatformChoice";

const NO_VALUES: ReadonlyMap<string, string> = new Map();

interface RunPaneProps {
  runnable: Runnable;
  /** The hosts asked for; else its last run's. */
  hostsAsked?: readonly string[];
  /** It ran before: how the host read it, and where its output went. */
  again?: RunPanelRequest["again"];
  /** Where it was chosen to run. Kept over a change of item: one only to be typed must not run. */
  chosenWhere: RunWhere | null;
  onChooseWhere: (where: RunWhere) => void;
  /** A snippet suggested for the command was picked. */
  onPickSnippet: (id: string) => void;
  /** Ask at once for the name to save the command under. */
  askSave?: boolean;
  /** Its terminals are opening. */
  onTerminal?: () => void;
}

/**
 * Everything to run one thing: its text, its variables, its hosts and its
 * results. Mount it with a `key` per item, so its choices start fresh.
 */
export function RunPane({ runnable, hostsAsked, again, chosenWhere, onChooseWhere, onPickSnippet, askSave = false, onTerminal }: RunPaneProps) {
  const { run, running, cancelling, cancelRun, command, setCommand, closeOnSuccess } = useScriptsStore(
    useShallow((s) => ({
      run: s.run,
      running: s.running,
      cancelling: s.cancelling,
      cancelRun: s.cancelRun,
      command: s.command,
      setCommand: s.setCommand,
      closeOnSuccess: s.closeOnSuccess,
    })),
  );
  const connections = useConnectionsStore((s) => s.connections);
  const hosts = useMemo(() => connections.filter(isBulkActionable), [connections]);

  const id = runnableId(runnable);
  const mine = run?.scriptId === id ? run : null;
  const text = runnable.kind === "command" ? command.body : runnable.kind === "snippet" ? runnable.item.command : "";

  const [snippetPlatform, setSnippetPlatform] = useState<ScriptPlatform>(again?.platform ?? "posix");
  const platform = runnable.kind === "command" ? command.platform : snippetPlatform;
  const setPlatform = (next: ScriptPlatform) =>
    runnable.kind === "command" ? setCommand({ platform: next }) : setSnippetPlatform(next);

  const variables = useMemo(() => (runnable.kind === "snippet" ? snippetVariables(text) : []), [runnable.kind, text]);
  const [values, setValues] = useState(NO_VALUES);
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<string>();
  // A typed command goes as it is; a snippet's `\\{{` escapes are resolved.
  const filled = runnable.kind === "snippet" ? fillVariables(text, values) : text;
  // What `run_command` refuses, under the field.
  const error = runnable.kind === "command" ? sizeError("Command", text, 256) : undefined;

  const start = (targets: typeof hosts, where: RunWhere) => {
    const missing = missingVariables(variables, values);
    if (missing) return setFieldErrors(missing);
    startRun({ runnable, hosts: targets, command: filled, platform, where, closeOnSuccess });
    if (where !== "results") onTerminal?.();
  };

  return (
    <RunArea
      hosts={hosts}
      initialHosts={hostsAsked ?? mine?.steps.map((s) => s.connectionId) ?? []}
      // As it ran, unless more hosts are ticked since.
      defaultWhere={(count) => (again && count <= (hostsAsked?.length ?? 0) ? again.where : defaultWhere(runnable, count))}
      chosenWhere={chosenWhere}
      onChooseWhere={onChooseWhere}
      terminal={runnable.kind !== "script"}
      terminalProblem={terminalProblem(filled)}
      typingProblem={typingProblem(filled)}
      canClose={canCloseOnSuccess(filled, platform)}
      closeOnSuccess={closeOnSuccess}
      onCloseOnSuccess={(on) => useScriptsStore.setState({ closeOnSuccess: on })}
      steps={mine?.steps ?? null}
      commandRan={mine?.commandRan}
      running={running && !!mine}
      otherRunning={running && !mine}
      cancelling={cancelling}
      ready={runnable.kind === "script" || (filled.trim() !== "" && !error)}
      onRun={start}
      onCancel={() => void cancelRun()}
    >
      {runnable.kind === "script" ? (
        <ScriptSummary script={runnable.item} />
      ) : runnable.kind === "snippet" ? (
        <>
          <pre
            className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all"
            data-testid="snippet-command-preview"
          >
            {filled}
          </pre>
          <VariableFields
            variables={variables}
            values={values}
            errors={fieldErrors}
            onChange={(name, value, key) => {
              setValues(new Map(values).set(name, value));
              clearFieldError(key);
            }}
          />
        </>
      ) : (
        <div className="space-y-2">
          <Label htmlFor="command-body">Command *</Label>
          <CommandField
            id="command-body"
            autoFocus={!askSave}
            className="max-h-64 text-xs"
            spellCheck={false}
            placeholder={platform === "windows" ? "Get-Date" : "uptime"}
            value={text}
            onChange={(body) => setCommand({ body })}
            onPickSnippet={onPickSnippet}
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
          <SaveCommand command={text} ask={askSave} />
        </div>
      )}
      {runnable.kind !== "script" && <ScriptPlatformChoice prefix="command" value={platform} onChange={setPlatform} />}
    </RunArea>
  );
}

/** Keeps the typed command as a snippet, without leaving the panel: only its name is asked. */
function SaveCommand({ command, ask }: { command: string; ask: boolean }) {
  const { snippets, addSnippet } = useSnippetsStore(useShallow((s) => ({ snippets: s.snippets, addSnippet: s.addSnippet })));
  const scripts = useScriptsStore((s) => s.scripts);
  const [asking, setAsking] = useState(ask);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savedAs, setSavedAs] = useState<{ name: string; command: string } | null>(null);

  if (!asking) {
    return (
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="min-w-28"
          disabled={command.trim() === ""}
          onClick={() => setAsking(true)}
          aria-label="Save as snippet…"
          title="Save this command as a snippet"
          data-testid="command-save-snippet"
        >
          <Bookmark className="h-4 w-4" aria-hidden="true" />
          Save…
        </Button>
        {savedAs?.command === command && (
          <p role="status" className="text-sm text-muted-foreground" data-testid="command-saved">
            Saved as the snippet {savedAs.name}.
          </p>
        )}
      </div>
    );
  }

  const save = async () => {
    const problem =
      (name.trim() ? nameError("Snippet", name, [...snippets, ...scripts].map((s) => s.name)) : "Name is required") ??
      (command.trim() ? sizeError("Command", command, 64) : "Type a command first");
    if (problem) return setError(problem);
    try {
      const snippet = await addSnippet({ name, command });
      setSavedAs({ name: snippet.name, command });
      setAsking(false);
      setName("");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form noValidate onSubmit={submitWithoutReset(() => void save())} className="space-y-2 rounded-md border p-3" data-testid="command-save-form">
      <Label htmlFor="command-save-name">Snippet name *</Label>
      <Input
        id="command-save-name"
        autoFocus
        value={name}
        placeholder="disk-usage"
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
        aria-required="true"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "command-save-error" : undefined}
        data-testid="command-save-name"
      />
      {error && (
        <p id="command-save-error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="min-w-28" data-testid="command-save-submit">
          Create
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-w-28"
          onClick={() => {
            setAsking(false);
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ScriptSummary({ script }: { script: Script }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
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

