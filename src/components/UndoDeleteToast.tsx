import { X } from "lucide-react";
import { Button } from "./ui/button";
import { useUndoDeleteStore } from "@/store/useUndoDeleteStore";

/**
 * Bottom-left, after connections are deleted: Undo for a few seconds, or why
 * the delete failed. Bottom-right is the screenshot's.
 */
export function UndoDeleteToast() {
  const toast = useUndoDeleteStore((s) => s.toast);
  const undo = useUndoDeleteStore((s) => s.undo);
  const dismiss = useUndoDeleteStore((s) => s.dismiss);
  if (!toast) return null;
  return (
    <div
      role={toast.undo ? "status" : "alert"}
      aria-live={toast.undo ? "polite" : "assertive"}
      aria-atomic="true"
      data-testid="undo-delete-toast"
      className={
        "fixed bottom-4 left-20 z-[9999] flex max-w-md items-center gap-3 rounded-md border px-4 py-2 text-sm shadow-lg " +
        (toast.undo
          ? "bg-popover text-popover-foreground"
          : "border-destructive/40 bg-destructive/10 text-destructive")
      }
    >
      <span className="min-w-0 break-words">{toast.message}</span>
      {toast.undo ? (
        <Button size="sm" variant="outline" onClick={() => void undo()} data-testid="undo-delete">
          Undo
        </Button>
      ) : (
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={dismiss}
          aria-label="Dismiss"
          title="Dismiss"
          data-testid="undo-delete-dismiss"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
