import { keepaliveSecondsError, parseKeepaliveSeconds } from "@/lib/reconnect";
import { FieldLabel, FormSection } from "@/components/ui/field-help";
import { OptionalNumberInput } from "@/components/ui/number-input";
import type { ConnectionFormSectionProps } from "./advanced";
import { ChoiceSelect } from "./ChoiceSelect";
import { EnvFields } from "./EnvFields";

/** The choices of an on/off option that can defer to the app's settings. */
const OVERRIDE_CHOICES = [
  { value: "default", label: "Use app setting" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

function overrideChoice(value: boolean | undefined | null): string {
  if (value === undefined || value === null) return "default";
  return value ? "on" : "off";
}

function overrideValue(choice: string): boolean | undefined {
  return choice === "default" ? undefined : choice === "on";
}

function OverrideSelect({
  id,
  label,
  testId,
  value,
  onChange,
}: {
  id: string;
  label: string;
  testId: string;
  value: boolean | undefined | null;
  onChange: (value: boolean | undefined) => void;
}) {
  return (
    <ChoiceSelect
      id={id}
      label={label}
      testId={testId}
      value={overrideChoice(value)}
      choices={OVERRIDE_CHOICES}
      onChange={(choice) => onChange(overrideValue(choice))}
    />
  );
}

/**
 * Keepalive, auto-reconnect, session log and environment variables of one connection. Anything left
 * unset follows Settings; see `docs/session-resilience.md`.
 */
export function SessionOptions({
  advanced,
  onChange,
  envErrors = {},
}: ConnectionFormSectionProps & { envErrors?: Record<number, string> }) {
  return (
    <FormSection
      id="session-options-heading"
      title="Session"
      help="For shell sessions (direct and jump host). Port forwards do not use these."
    >
      <div className="space-y-2">
        <FieldLabel
          htmlFor="keepalive_interval"
          helpId="keepalive_interval-hint"
          help="0 turns keepalives off for this connection, so a dead connection can go unnoticed for a long time."
        >
          Keepalive interval (seconds)
        </FieldLabel>
        <OptionalNumberInput
          id="keepalive_interval"
          min={0}
          max={3600}
          placeholder="Use app setting"
          value={advanced.keepalive_interval ?? undefined}
          parse={parseKeepaliveSeconds}
          check={keepaliveSecondsError}
          errorId="keepalive_interval-error"
          onChange={(keepalive_interval) => onChange({ keepalive_interval })}
          aria-describedby="keepalive_interval-hint"
          data-testid="connection-form-keepalive"
        />
      </div>
      {/* Stacked: two separate settings, not two parts of one value. */}
      <div className="space-y-4">
        <OverrideSelect
          id="auto_reconnect"
          label="Auto-reconnect"
          testId="connection-form-auto-reconnect"
          value={advanced.auto_reconnect}
          onChange={(auto_reconnect) => onChange({ auto_reconnect })}
        />
        <OverrideSelect
          id="log_session"
          label="Session log"
          testId="connection-form-log-session"
          value={advanced.log_session}
          onChange={(log_session) => onChange({ log_session })}
        />
      </div>
      <EnvFields vars={advanced.env ?? []} errors={envErrors} onChange={(env) => onChange({ env })} />
    </FormSection>
  );
}
