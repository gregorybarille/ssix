import type { ReactNode } from "react";
import { Button } from "./button";
import { DialogFooter } from "./dialog";

/**
 * The footer of a side-panel form: Cancel, any buttons of the form's own
 * (`children`, such as Test), then the submit button, which reads "Saving…"
 * while `busy`. Test ids are `<testIdPrefix>-cancel` and `<testIdPrefix>-submit`.
 */
export function FormFooter({
  testIdPrefix,
  onCancel,
  busy,
  waiting = false,
  held = false,
  submitLabel,
  describedBy,
  children,
}: {
  testIdPrefix: string;
  onCancel: () => void;
  /** Saving: both buttons are off, and the submit button says so. */
  busy: boolean;
  /** Not ready to save yet (what the form needs is still loading): submit is off. */
  waiting?: boolean;
  /** Another action under way keeps the form (a key install): both buttons are off. */
  held?: boolean;
  submitLabel: string;
  /** The id of the form's error, read with the submit button while it shows. */
  describedBy?: string;
  children?: ReactNode;
}) {
  return (
    <DialogFooter className="px-6 py-3 border-t bg-background shrink-0">
      <Button
        type="button"
        variant="outline"
        onClick={onCancel}
        disabled={busy || held}
        data-testid={`${testIdPrefix}-cancel`}
      >
        Cancel
      </Button>
      {children}
      <Button
        type="submit"
        disabled={busy || waiting || held}
        aria-busy={busy || waiting}
        data-testid={`${testIdPrefix}-submit`}
        aria-describedby={describedBy}
      >
        {busy ? "Saving…" : submitLabel}
      </Button>
    </DialogFooter>
  );
}
