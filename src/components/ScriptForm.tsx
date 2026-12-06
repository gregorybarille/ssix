import { useRef, useState } from "react";
import type { Script, ScriptInput, ScriptPlatform } from "@/types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { EditorNameField, EditorPanel } from "./EditorPanel";
import { useEditorFormGuard, useEditorSubmit } from "@/hooks/useEditorPanel";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { interpreterError, nameError, sizeError } from "@/lib/formRules";
import {
  defaultInterpreter,
  INTERPRETER_PRESETS,
  interpreterForPlatform,
  PLATFORM_LABELS,
} from "@/lib/scripts";
import { cn } from "@/lib/utils";
import type { FormSwitchGuard } from "@/store/useDialogsStore";
import { FieldLabel } from "./ui/field-help";

interface ScriptFormProps {
  /** The script to edit, or null for a new one. */
  script: Script | null;
  /** The names of the other saved scripts, which this one cannot take. */
  takenNames: readonly string[];
  onSubmit: (input: ScriptInput) => Promise<Script>;
  onClose: () => void;
  /** Called with the form's guard while it is open, so the view can ask before replacing it. */
  onGuardChange: (guard: FormSwitchGuard | null) => void;
}

type FieldKey = "name" | "interpreter" | "body";

/**
 * The script editor, in the side panel beside the scripts list. The view
 * mounts it once per editing session (keyed by script), so its state
 * starts fresh every time it opens.
 */
export function ScriptForm({
  script,
  takenNames,
  onSubmit,
  onClose,
  onGuardChange,
}: ScriptFormProps) {
  const [name, setName] = useState(script?.name ?? "");
  const [platform, setPlatform] = useState<ScriptPlatform>(script?.platform ?? "posix");
  const [interpreter, setInterpreter] = useState(script?.interpreter ?? defaultInterpreter("posix"));
  const [body, setBody] = useState(script?.body ?? "");
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<FieldKey>();
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const guard = useEditorFormGuard([name, platform, interpreter, body], onClose, onGuardChange);

  const changeInterpreter = (value: string) => {
    setInterpreter(value);
    clearFieldError("interpreter");
  };

  const [{ error }, submitAction, isSubmitting] = useEditorSubmit<FieldKey>({
    // What `check_script` refuses, each under its field.
    validate: () => {
      const errors: Partial<Record<FieldKey, string>> = {};
      const nameProblem = name.trim() ? nameError("Script", name, takenNames) : "Name is required";
      if (nameProblem) errors.name = nameProblem;
      const interpreterProblem = interpreterError(platform, interpreter);
      if (interpreterProblem) errors.interpreter = interpreterProblem;
      const bodyProblem = body.trim() ? sizeError("Script", body, 256) : "The script is empty";
      if (bodyProblem) errors.body = bodyProblem;
      return errors;
    },
    setFieldErrors,
    save: () => onSubmit({ name, platform, interpreter, body }),
    onClose,
  });

  return (
    <EditorPanel
      title={script ? "Edit Script" : "New Script"}
      description="Name the script, choose the kind of host and the interpreter that runs it, and write its body."
      testIdPrefix="script"
      guard={guard}
      submitAction={submitAction}
      isSubmitting={isSubmitting}
      submitLabel={script ? "Update" : "Create"}
      error={error}
      firstFieldRef={firstFieldRef}
      discardDescription="You have unsaved changes to this script. Discard them and close the editor?"
    >
      <EditorNameField
        prefix="script"
        placeholder="disk-usage"
        value={name}
        error={fieldErrors.name}
        inputRef={firstFieldRef}
        onChange={(value) => {
          setName(value);
          clearFieldError("name");
        }}
      />
      <div className="space-y-2">
        <Label id="script-platform-heading">Runs on</Label>
        <RadioGroup
          aria-labelledby="script-platform-heading"
          value={platform}
          onValueChange={(v) => {
            const next = v as ScriptPlatform;
            setPlatform(next);
            changeInterpreter(interpreterForPlatform(next, interpreter));
          }}
          className="flex flex-wrap gap-2"
        >
          {(Object.keys(PLATFORM_LABELS) as ScriptPlatform[]).map((value) => (
            <RadioGroupItem
              key={value}
              value={value}
              className={cn(
                "px-3 py-1 text-sm rounded-md border transition-colors",
                "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
                "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
              )}
              data-testid={`script-form-platform-${value}`}
            >
              {PLATFORM_LABELS[value]}
            </RadioGroupItem>
          ))}
        </RadioGroup>
      </div>
      <div className="space-y-2">
        <FieldLabel
          htmlFor="script-interpreter"
          helpId="script-interpreter-hint"
          help={
            platform === "windows" ? (
              <>
                The script is PowerShell. <code>powershell</code> is built into Windows;{" "}
                <code>pwsh</code> is PowerShell 7. Blank means <code>powershell</code>.
              </>
            ) : (
              <>
                The remote command that reads the script on its standard input. Blank means{" "}
                <code>{defaultInterpreter("posix")}</code>.
              </>
            )
          }
        >
          {platform === "windows" ? "PowerShell" : "Interpreter"}
        </FieldLabel>
        <Input
          id="script-interpreter"
          className="font-mono"
          placeholder={defaultInterpreter(platform)}
          value={interpreter}
          onChange={(e) => changeInterpreter(e.target.value)}
          data-testid="script-form-interpreter"
          aria-invalid={fieldErrors.interpreter ? true : undefined}
          aria-describedby={`${
            fieldErrors.interpreter ? "script-interpreter-error " : ""
          }script-interpreter-hint`}
        />
        {fieldErrors.interpreter && (
          <p id="script-interpreter-error" role="alert" className="text-xs text-destructive">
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
      <div className="space-y-2">
        <Label htmlFor="script-body">Script *</Label>
        <Textarea
          id="script-body"
          className="min-h-64 text-xs"
          spellCheck={false}
          placeholder={platform === "windows" ? "Get-PSDrive C\nGet-Date" : "df -h /\nuptime"}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            clearFieldError("body");
          }}
          required
          aria-required="true"
          data-testid="script-form-body"
          aria-invalid={fieldErrors.body ? true : undefined}
          aria-describedby={fieldErrors.body ? "script-body-error" : undefined}
        />
        {fieldErrors.body && (
          <p id="script-body-error" role="alert" className="text-xs text-destructive">
            {fieldErrors.body}
          </p>
        )}
      </div>
    </EditorPanel>
  );
}
