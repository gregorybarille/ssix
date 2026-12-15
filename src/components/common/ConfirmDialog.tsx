import { errorMessage } from "@/lib/errors";
import React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "destructive" renders the confirm button red. */
  variant?: "destructive" | "default";
  onConfirm: () => void | Promise<void>;
  /**
   * Optional `data-testid` prefix. When set, the dialog content,
   * confirm and cancel buttons receive `${testId}`, `${testId}-confirm`
   * and `${testId}-cancel` respectively. Used by E2E specs to disambiguate
   * which ConfirmDialog instance is on screen (the App mounts several).
   */
  testId?: string;
  /** Where focus goes once it closed; see `DialogContent`. */
  onCloseAutoFocus?: (event: Event) => void;
  /** The action cannot be taken as things are; the description says why. */
  confirmDisabled?: boolean;
  /** More than the description's sentence, shown under it: a list, say. */
  children?: React.ReactNode;
}

/**
 * Generic Yes/No confirmation. Built on Radix so it gets Escape-to-close
 * and aria-labelledby/aria-describedby for free. It shows in the middle of
 * the window, and the app behind it waits for the answer.
 *
 * Default focus lands on the cancel button — never on the destructive
 * action — so a careless Enter press cannot delete data.
 *
 * The buttons mirror the create/edit form footers: an outlined Cancel and
 * a solid action button (red for destructive actions).
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "default",
  onConfirm,
  testId,
  onCloseAutoFocus,
  confirmDisabled = false,
  children,
}: ConfirmDialogProps) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Focus-return on close is implemented in the shared <DialogContent>
  // primitive so every dialog in the app benefits without per-call wiring.

  React.useEffect(() => {
    if (!open) setError(null);
  }, [open]);

  // A failing action keeps the dialog open and shows why, instead of
  // closing on success only and leaving the rejection unhandled.
  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog modal open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent kind="confirm" data-testid={testId} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {error && (
          <p
            role="alert"
            className="text-sm text-destructive break-words"
            data-testid={testId ? `${testId}-error` : undefined}
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            autoFocus
            onClick={() => onOpenChange(false)}
            disabled={busy}
            data-testid={testId ? `${testId}-cancel` : undefined}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={variant === "destructive" ? "destructive" : "default"}
            onClick={handleConfirm}
            disabled={busy || confirmDisabled}
            data-testid={testId ? `${testId}-confirm` : undefined}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
