import { LockOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDetachedWindow } from "@/lib/windowLabel";
import { useSecretsStore } from "@/store/useSecretsStore";

/**
 * Beside an error that says the saved passwords are locked (`secrets_locked`):
 * opens the master password panel, the one Settings › Security opens. Nothing
 * in a detached window, which has no panels; the error's text says where to go.
 */
export function UnlockSecretsButton({
  testId,
  className,
  wordsClassName,
}: {
  testId: string;
  className?: string;
  /** Hides its word in a narrow row (see `FailedTerminal`); the hint says it then. */
  wordsClassName?: string;
}) {
  if (isDetachedWindow()) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={className}
      onClick={() => useSecretsStore.getState().openDialog("unlock")}
      title={wordsClassName ? "Unlock…" : undefined}
      data-testid={testId}
    >
      <LockOpen className="h-3.5 w-3.5" aria-hidden="true" />
      <span className={wordsClassName}>Unlock…</span>
    </Button>
  );
}
