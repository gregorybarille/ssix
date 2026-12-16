import { TerminalLookFields } from "@/components/common/TerminalLookFields";
import { isKnownColorScheme } from "@/lib/terminalTheme";
import type { ConnectionFormSectionProps } from "./advanced";
import { FormSection } from "@/components/ui/field-help";

const UNSET = { font: "Use app setting", scheme: "Use app setting" };

/**
 * Font and colours of one connection's terminal. Anything left unset follows
 * Settings; see `docs/terminal-ux.md`.
 *
 * A saved scheme that this build no longer offers still opens a terminal, in
 * the colours of Settings, but a save refuses it (`ConnectionAdvanced::validate`),
 * so it says here why and which field to change.
 */
export function TerminalOptions({ advanced, onChange }: ConnectionFormSectionProps) {
  const scheme = advanced.color_scheme?.trim();
  return (
    <FormSection
      id="terminal-options-heading"
      title="Terminal"
      help="For shell sessions. Saving applies these to this connection's open terminals at once. The app setting is in Settings › Terminal."
    >
      <TerminalLookFields
        look={advanced}
        unset={UNSET}
        ids="terminal"
        testIds="connection-form"
        schemeError={
          scheme && !isKnownColorScheme(scheme)
            ? `The color scheme "${scheme}" is no longer available, so this connection cannot be saved with it. Its terminals use the one from Settings. Pick another scheme.`
            : undefined
        }
        onChange={onChange}
      />
    </FormSection>
  );
}
