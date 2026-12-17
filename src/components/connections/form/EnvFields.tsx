import { useRef } from "react";
import { Plus, X } from "lucide-react";
import { ENV_MAX } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { FieldHelp } from "@/components/ui/field-help";
import { Input } from "@/components/ui/input";
import type { EnvVar } from "@/types";
import { FieldError, invalidAria } from "../ConnectionFormFields";

interface EnvFieldsProps {
  vars: EnvVar[];
  errors: Record<number, string>;
  onChange: (vars: EnvVar[] | undefined) => void;
}

/** The environment variables of a connection, a row each; see `docs/features.md`. */
export function EnvFields({ vars, errors, onChange }: EnvFieldsProps) {
  const set = (index: number, partial: Partial<EnvVar>) =>
    onChange(vars.map((v, i) => (i === index ? { ...v, ...partial } : v)));
  const addButton = useRef<HTMLButtonElement>(null);
  const added = useRef(false);
  return (
    <div role="group" aria-labelledby="env-label" aria-describedby="env-hint" className="space-y-2">
      <div className="flex items-center gap-1.5">
        <span id="env-label" className="text-sm font-medium leading-none">
          Environment variables
        </span>
        <FieldHelp id="env-hint" label="Environment variables">
          {`Set when a terminal opens, before the login command, and for the commands whose results SSIX shows. Most servers refuse to take them from a connection: those are typed in the terminal as an export line, except on Windows. Not for passwords: they are saved and shown as plain text. A login command such as "sudo su -" starts without them.`}
        </FieldHelp>
      </div>
      {vars.map(({ name, value }, index) => {
        const errorId = `env-${index}-error`;
        const label = name.trim() || `Variable ${index + 1}`;
        return (
          <div key={index} className="space-y-1" data-testid="connection-form-env-row" data-name={name}>
            <div className="flex items-center gap-2">
              <Input
                ref={(field) => {
                  if (!field || !added.current || index < vars.length - 1) return;
                  added.current = false;
                  field.focus();
                }}
                value={name}
                placeholder="NAME"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                className="w-2/5 font-mono placeholder:text-placeholder"
                aria-label={`Name of variable ${index + 1}`}
                {...invalidAria(errors[index], errorId)}
                data-testid="connection-form-env-name"
                onChange={(e) => set(index, { name: e.target.value })}
              />
              <Input
                value={value}
                placeholder="value"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                className="min-w-0 flex-1 font-mono placeholder:text-placeholder"
                aria-label={`Value of ${label}`}
                {...invalidAria(errors[index], errorId)}
                data-testid="connection-form-env-value"
                onChange={(e) => set(index, { value: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${label}`}
                title="Remove"
                data-testid="connection-form-env-remove"
                onClick={() => {
                  const left = vars.filter((_, i) => i !== index);
                  onChange(left.length > 0 ? left : undefined);
                  addButton.current?.focus();
                }}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <FieldError id={errorId} message={errors[index]} testId="connection-form-env-error" />
          </div>
        );
      })}
      <Button
        ref={addButton}
        type="button"
        variant="outline"
        disabled={vars.length >= ENV_MAX}
        data-testid="connection-form-env-add"
        onClick={() => {
          added.current = true;
          onChange([...vars, { name: "", value: "" }]);
        }}
      >
        <Plus className="size-4" aria-hidden="true" />
        Variable
      </Button>
    </div>
  );
}
