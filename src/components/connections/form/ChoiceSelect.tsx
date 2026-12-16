import type { LucideIcon } from "lucide-react";
import { FieldError, invalidAria }from "@/components/connections/ConnectionFormFields";
import { FieldLabel } from "@/components/ui/field-help";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface Choice {
  value: string;
  label: string;
  icon?: LucideIcon;
}

/** A labelled select for one option of the connection form's sections. */
export function ChoiceSelect({
  id,
  label,
  testId,
  value,
  choices,
  error,
  help,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  testId: string;
  value: string;
  choices: readonly Choice[];
  error?: string;
  /** Behind the "?" beside the label; describes the select as `<id>-help`. */
  help?: React.ReactNode;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="space-y-2">
      <FieldLabel htmlFor={id} help={help} helpId={`${id}-help`}>
        {label}
      </FieldLabel>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger
          id={id}
          data-testid={testId}
          {...invalidAria(error, errorId)}
          aria-describedby={[error && errorId, help && `${id}-help`].filter(Boolean).join(" ") || undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value} data-name={choice.label}>
              {choice.icon && <choice.icon aria-hidden="true" />}
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldError id={errorId} message={error} testId={`${testId}-error`} />
    </div>
  );
}
