import React from "react";
import { Plus } from "lucide-react";
import { Credential } from "@/types";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/field-help";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * `aria-invalid` and `aria-describedby` for a field whose message renders
 * in `<FieldError id={errorId}>`; nothing while the field is valid.
 */
export function invalidAria(error: string | undefined, errorId: string | undefined) {
  return error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
}

/** Inline error line used by every field in the connection form. */
export function FieldError({
  id,
  message,
  testId,
}: {
  id: string;
  message?: string;
  testId?: string;
}) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive" data-testid={testId}>
      {message}
    </p>
  );
}

interface PortFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (raw: string) => void;
  error?: string;
  placeholder?: string;
  testId?: string;
  /** Behind the "?" beside the label. */
  help?: React.ReactNode;
}

/**
 * A port input backed by a raw string so invalid text is reported rather
 * than silently coerced to 22 (see `parsePort`). The error paragraph id is
 * `<id>-error` and the help paragraph id is `<id>-help`.
 */
export function PortField({
  id,
  label,
  value,
  onChange,
  error,
  placeholder = "22",
  testId,
  help,
}: PortFieldProps) {
  const describedBy = error ? `${id}-error` : help ? `${id}-help` : undefined;
  return (
    <div className="space-y-2">
      <FieldLabel htmlFor={id} help={help} helpId={`${id}-help`}>
        {label}
      </FieldLabel>
      <Input
        id={id}
        type="text"
        inputMode="numeric"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

interface CredentialSelectProps {
  credentials: Credential[];
  value: string | undefined;
  onChange: (credentialId: string | undefined) => void;
  id?: string;
  /** Accessible name, for a picker that has no `<Label htmlFor>` of its own. */
  "aria-label"?: string;
  /** Marks the picker required for assistive tech; the caller rejects "None" on submit. */
  required?: boolean;
  testId?: string;
  error?: string;
  /** Id of the element describing an error, when the caller renders one. */
  errorId?: string;
  /**
   * The connection's inline credential that was not saved under a name. It is
   * in no list, and without an item of its own the field would look empty.
   */
  ownCredentialId?: string;
  /** Adds a last item that starts a new credential instead of picking one. */
  onCreateNew?: () => void;
}

const NEW_CREDENTIAL = "__new_credential__";

/** Saved-credential picker with a "None" entry; `undefined` means none. */
export function CredentialSelect({
  credentials,
  value,
  onChange,
  id,
  "aria-label": ariaLabel,
  required,
  testId,
  error,
  errorId,
  ownCredentialId,
  onCreateNew,
}: CredentialSelectProps) {
  return (
    <Select
      value={value ?? "none"}
      onValueChange={(v) => {
        if (v === NEW_CREDENTIAL) onCreateNew?.();
        else onChange(v === "none" ? undefined : v);
      }}
    >
      <SelectTrigger
        id={id}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-required={required ? true : undefined}
        {...invalidAria(error, errorId)}
      >
        <SelectValue placeholder="Select credential…" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="none" data-name="None">
          None
        </SelectItem>
        {credentials.map((cred) => (
          <SelectItem key={cred.id} value={cred.id} data-name={cred.name}>
            {cred.name} ({cred.username})
          </SelectItem>
        ))}
        {ownCredentialId && (
          <SelectItem value={ownCredentialId} data-name="This connection's own credential">
            This connection's own credential
          </SelectItem>
        )}
        {onCreateNew && (
          <SelectItem
            value={NEW_CREDENTIAL}
            data-name="New credential"
            data-testid={testId ? `${testId}-new` : undefined}
            className="border-t mt-1 pt-2"
          >
            <span className="inline-flex items-center gap-1.5">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New credential…
            </span>
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}

interface SaveCredentialFieldsProps {
  /** Checkbox id; the credential name input uses `nameId`. */
  checkboxId: string;
  nameId: string;
  namePlaceholder: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  name: string;
  onNameChange: (name: string) => void;
  error?: string;
  /** Checkbox testid; the name input gets `${testId}-name`. */
  testId?: string;
  /** Why the box is ticked and cannot be cleared, when it cannot. */
  lockedNote?: string;
}

/**
 * "Save as a named credential" toggle and, when ticked, the credential
 * name, shared by the connection form's Password and SSH Key tabs.
 */
export function SaveCredentialFields({
  checkboxId,
  nameId,
  namePlaceholder,
  checked,
  onCheckedChange,
  name,
  onNameChange,
  error,
  testId,
  lockedNote,
}: SaveCredentialFieldsProps) {
  const errorId = `${nameId}-error`;
  return (
    <>
      <div className="flex items-center gap-2">
        <Checkbox
          id={checkboxId}
          data-testid={testId}
          checked={checked}
          disabled={!!lockedNote}
          aria-describedby={lockedNote ? `${checkboxId}-locked` : undefined}
          onCheckedChange={(v) => onCheckedChange(v === true)}
        />
        <FieldLabel
          htmlFor={checkboxId}
          className="text-xs text-muted-foreground font-normal cursor-pointer select-none"
          help={lockedNote}
          helpId={lockedNote ? `${checkboxId}-locked` : undefined}
        >
          Save as a named credential (visible in the Credentials list)
        </FieldLabel>
      </div>
      {checked && (
        <div className="space-y-2">
          <Label htmlFor={nameId}>Credential Name *</Label>
          <Input
            id={nameId}
            data-testid={testId ? `${testId}-name` : undefined}
            placeholder={namePlaceholder}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            aria-required="true"
            {...invalidAria(error, errorId)}
          />
          <FieldError id={errorId} message={error} />
        </div>
      )}
    </>
  );
}
