import { useRef, useState } from "react";
import type { ScriptInput, ScriptPlatform, SnippetInput } from "@/types";
import { ChoiceSelect } from "@/components/connections/form/ChoiceSelect";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field-help";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TagInput } from "@/components/ui/tag-input";
import { Textarea } from "@/components/ui/textarea";
import { EditorNameField, EditorPanel } from "@/components/common/EditorPanel";
import { ShellLint } from "@/components/common/ShellLint";
import { ScriptPlatformChoice } from "@/components/scripts/ScriptPlatformChoice";
import { useEditorFormGuard, useEditorSubmit } from "@/hooks/useEditorPanel";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { interpreterError, nameError, sizeError } from "@/lib/formRules";
import { defaultInterpreter, INTERPRETER_PRESETS, interpreterForPlatform, shellOf } from "@/lib/scripts";
import { maskVariables, snippetVariables } from "@/services/snippets";
import type { FormSwitchGuard } from "@/store/useDialogsStore";
import { codeOf, type SavedSnippet } from "./SnippetList";

/** What the form saves: in the list of the host's shell, or in the one of the interpreters. */
export type SnippetDraft = { kind: "snippet"; input: SnippetInput } | { kind: "script"; input: ScriptInput };

const RUNS_WITH = [
  { value: "snippet", label: "The host's shell" },
  { value: "script", label: "An interpreter" },
];

interface SnippetFormProps {
  /** The snippet to edit, or null for a new one. */
  saved: SavedSnippet | null;
  /** The names of the other saved snippets, which this one cannot take. */
  takenNames: readonly string[];
  onSubmit: (draft: SnippetDraft) => Promise<unknown>;
  onClose: () => void;
  /** Called with the form's guard while it is open, so the view can ask before replacing it. */
  onGuardChange: (guard: FormSwitchGuard | null) => void;
}

type FieldKey = "name" | "interpreter" | "command";

/**
 * The snippet editor, in the side panel beside the list. The view mounts it
 * once per editing session (keyed by snippet), so its state starts fresh every
 * time it opens.
 */
export function SnippetForm({ saved, takenNames, onSubmit, onClose, onGuardChange }: SnippetFormProps) {
  const script = saved?.kind === "script" ? saved.item : null;
  const [kind, setKind] = useState<SavedSnippet["kind"]>(saved?.kind ?? "snippet");
  const [name, setName] = useState(saved?.name ?? "");
  const [platform, setPlatform] = useState<ScriptPlatform>(script?.platform ?? "posix");
  const [interpreter, setInterpreter] = useState(script?.interpreter ?? defaultInterpreter(platform));
  const [command, setCommand] = useState(saved ? codeOf(saved) : "");
  const [tags, setTags] = useState<string[]>(saved?.tags ?? []);
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<FieldKey>();
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const guard = useEditorFormGuard([kind, name, platform, interpreter, command, tags], onClose, onGuardChange);
  const forShell = kind === "snippet";
  const codeLabel = forShell ? "Command" : "Code";
  const variables = forShell ? snippetVariables(command) : [];

  const changeInterpreter = (value: string) => {
    setInterpreter(value);
    clearFieldError("interpreter");
  };

  const [{ error }, submitAction, isSubmitting] = useEditorSubmit<FieldKey>({
    // What `check_snippet` and `check_script` refuse, each under its field.
    validate: () => {
      const errors: Partial<Record<FieldKey, string>> = {};
      const nameProblem = name.trim() ? nameError("Snippet", name, takenNames) : "Name is required";
      if (nameProblem) errors.name = nameProblem;
      const interpreterProblem = forShell ? undefined : interpreterError(platform, interpreter);
      if (interpreterProblem) errors.interpreter = interpreterProblem;
      const commandProblem = command.trim()
        ? sizeError(codeLabel, command, forShell ? 64 : 256)
        : `${codeLabel} is required`;
      if (commandProblem) errors.command = commandProblem;
      return errors;
    },
    setFieldErrors,
    save: () =>
      onSubmit(
        forShell
          ? { kind, input: { name, command, tags } }
          : { kind, input: { name, body: command, platform, interpreter } },
      ),
    onClose,
  });

  return (
    <EditorPanel
      title={saved ? "Edit Snippet" : "New Snippet"}
      description="Name the snippet, choose what reads it, and write its command."
      testIdPrefix="snippet"
      guard={guard}
      submitAction={submitAction}
      isSubmitting={isSubmitting}
      submitLabel={saved ? "Update" : "Create"}
      error={error}
      firstFieldRef={firstFieldRef}
      discardDescription="You have unsaved changes to this snippet. Discard them and close the editor?"
    >
      <EditorNameField
        prefix="snippet"
        placeholder="tail-app-log"
        value={name}
        error={fieldErrors.name}
        inputRef={firstFieldRef}
        onChange={(value) => {
          setName(value);
          clearFieldError("name");
        }}
      />
      <ChoiceSelect
        id="snippet-runs-with"
        label="Runs with"
        testId="snippet-form-runs-with"
        value={kind}
        choices={RUNS_WITH}
        // Each is stored in a list of its own.
        disabled={saved !== null}
        help={
          <>
            <b>The host's shell</b> is for a command you could type: paste it in a terminal or run it, with
            variables and tags. <b>An interpreter</b> (sh, bash, python3, PowerShell) is for longer code: it only
            runs, without a terminal, and shows its results. It cannot be changed once the snippet is created.
          </>
        }
        onChange={(value) => {
          setKind(value as SavedSnippet["kind"]);
          clearFieldError("command");
        }}
      />
      {!forShell && (
        <>
          <ScriptPlatformChoice
            prefix="snippet-form"
            value={platform}
            onChange={(next) => {
              setPlatform(next);
              changeInterpreter(interpreterForPlatform(next, interpreter));
            }}
          />
          <div className="space-y-2">
            <FieldLabel
              htmlFor="snippet-interpreter"
              helpId="snippet-interpreter-hint"
              help={
                platform === "windows" ? (
                  <>
                    The code is PowerShell. <code>powershell</code> is built into Windows; <code>pwsh</code> is
                    PowerShell 7. Blank means <code>powershell</code>.
                  </>
                ) : (
                  <>
                    The remote command that reads the code on its standard input. Blank means{" "}
                    <code>{defaultInterpreter("posix")}</code>.
                  </>
                )
              }
            >
              {platform === "windows" ? "PowerShell" : "Interpreter"}
            </FieldLabel>
            <Input
              id="snippet-interpreter"
              className="font-mono"
              placeholder={defaultInterpreter(platform)}
              value={interpreter}
              onChange={(e) => changeInterpreter(e.target.value)}
              data-testid="snippet-form-interpreter"
              aria-invalid={fieldErrors.interpreter ? true : undefined}
              aria-describedby={`${fieldErrors.interpreter ? "snippet-interpreter-error " : ""}snippet-interpreter-hint`}
            />
            {fieldErrors.interpreter && (
              <p id="snippet-interpreter-error" role="alert" className="text-xs text-destructive">
                {fieldErrors.interpreter}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {INTERPRETER_PRESETS[platform].map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={interpreter === preset ? "secondary" : "outline"}
                  className="h-6 px-2 font-mono text-xs"
                  aria-pressed={interpreter === preset}
                  onClick={() => changeInterpreter(preset)}
                >
                  {preset}
                </Button>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="space-y-2">
        {forShell ? (
          <FieldLabel
            htmlFor="snippet-command"
            helpId="snippet-command-hint"
            help={
              <>
                Write <code>{"{{name}}"}</code> for a value to ask for when you use it,{" "}
                <code>{"\\{{name}}"}</code> to keep those braces as they are, and{" "}
                <code>{"\\\\{{name}}"}</code> for a backslash before the value.
              </>
            }
          >
            Command *
          </FieldLabel>
        ) : (
          <Label htmlFor="snippet-command">Code *</Label>
        )}
        <Textarea
          id="snippet-command"
          className={forShell ? "min-h-32 text-xs" : "min-h-64 text-xs"}
          spellCheck={false}
          placeholder={
            forShell
              ? "tail -f /var/log/{{service}}.log"
              : platform === "windows"
                ? "Get-PSDrive C\nGet-Date"
                : "df -h /\nuptime"
          }
          value={command}
          onChange={(e) => {
            setCommand(e.target.value);
            clearFieldError("command");
          }}
          required
          aria-required="true"
          data-testid="snippet-form-command"
          aria-invalid={fieldErrors.command ? true : undefined}
          aria-describedby={`${fieldErrors.command ? "snippet-command-error " : ""}${
            forShell ? "snippet-command-hint " : ""
          }snippet-git-sync-notice`}
        />
        {fieldErrors.command && (
          <p id="snippet-command-error" role="alert" className="text-xs text-destructive">
            {fieldErrors.command}
          </p>
        )}
        {/* Which shell the host has is not known: bash, which the login shells in use mostly agree with. */}
        <ShellLint
          source={forShell ? maskVariables(command) : command}
          shell={forShell ? "bash" : shellOf(platform, interpreter)}
          fieldId="snippet-command"
        />
        {variables.length > 0 && (
          <p className="text-xs text-muted-foreground" data-testid="snippet-form-variables">
            Asks for: <span className="font-mono">{variables.join(", ")}</span>
          </p>
        )}
        <p
          id="snippet-git-sync-notice"
          className="text-xs text-muted-foreground"
          data-testid="snippet-form-git-sync-notice"
        >
          Git Sync exports snippets exactly as written. Keep passwords and tokens out of them
          {forShell ? ": use a variable instead." : "."}
        </p>
      </div>
      {forShell && (
        <div className="space-y-2">
          <Label htmlFor="snippet-tags">Tags</Label>
          <TagInput id="snippet-tags" value={tags} onChange={setTags} placeholder="ops, logs" />
        </div>
      )}
    </EditorPanel>
  );
}
