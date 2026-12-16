import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** An error under each variable with no value, keyed as `VariableFields` takes them; null when all have one. */
export function missingVariables(
  variables: readonly string[],
  values: ReadonlyMap<string, string>,
): Record<string, string> | null {
  const missing = variables.flatMap((name, index) => (values.get(name) ? [] : [[`variable-${index}`, "Enter a value"]]));
  return missing.length > 0 ? Object.fromEntries(missing) : null;
}

/** One field per `{{variable}}` of a snippet. Errors are keyed by position: a variable may be named `constructor`. */
export function VariableFields({
  variables,
  values,
  errors,
  autoFocus = false,
  onChange,
}: {
  variables: readonly string[];
  values: ReadonlyMap<string, string>;
  errors: Partial<Record<string, string>>;
  autoFocus?: boolean;
  onChange: (name: string, value: string, errorKey: string) => void;
}) {
  // The Run panel can show beside the Snippets view, each with its own fields.
  const base = useId();
  return variables.map((name, index) => {
    const key = `variable-${index}`;
    const error = errors[key];
    return (
      <div key={name} className="space-y-2">
        <Label htmlFor={`${base}-${key}`}>{name} *</Label>
        <Input
          id={`${base}-${key}`}
          autoFocus={autoFocus && index === 0}
          value={values.get(name) ?? ""}
          onChange={(e) => onChange(name, e.target.value, key)}
          aria-required="true"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${base}-${key}-error` : undefined}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-testid="snippet-variable"
          data-name={name}
        />
        {error && (
          <p id={`${base}-${key}-error`} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  });
}
