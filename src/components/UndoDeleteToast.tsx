import { useEffect } from "react";
import { X } from "lucide-react";
import { isTypingSurface } from "@/lib/focus";
import { isMac } from "@/hooks/useGlobalShortcuts";
import { Button } from "./ui/button";
import { useUndoDeleteStore } from "@/store/useUndoDeleteStore";

/**
 * Bottom-left, after connections are deleted: Undo for a few seconds (or Mod+Z,
 * or × to delete at once and clear the corner), or why a delete failed. Bottom-right is the screenshot's. The live regions stay
 * mounted, empty, so a screen reader hears the words when they come; the time
 * stops while the pointer or the keyboard is on the toast.
 */
export function UndoDeleteToast() {
  const toast = useUndoDeleteStore((s) => s.toast);
  const undo = useUndoDeleteStore((s) => s.undo);
  const dismiss = useUndoDeleteStore((s) => s.dismiss);
  const hold = useUndoDeleteStore((s) => s.hold);
  const offersUndo = !!toast?.undo;
  // Mod+Z undoes while Undo is offered, except where Z is typed or undoes text,
  // or while a dialog is open: the delete behind it is not what it is about.
  useEffect(() => {
    if (!offersUndo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      if (e.defaultPrevented || e.repeat || isTypingSurface(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      void undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [offersUndo, undo]);
  return (
    <div
      className="fixed bottom-4 left-20 z-[9999] max-w-md"
      onMouseEnter={() => hold(true)}
      onMouseLeave={() => hold(false)}
      onFocus={() => hold(true)}
      onBlur={() => hold(false)}
    >
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {toast?.undo ? toast.message : ""}
      </span>
      {/* Assertive, without role="alert": an empty alert would count as one on screen. */}
      <span aria-live="assertive" aria-atomic="true" className="sr-only">
        {toast && !toast.undo ? toast.message : ""}
      </span>
      {toast && (
        <div
          data-testid="undo-delete-toast"
          className={
            "flex items-center gap-3 rounded-md border px-4 py-2 text-sm shadow-lg " +
            (toast.undo
              ? "bg-popover text-popover-foreground"
              : "border-destructive/40 bg-destructive/10 text-destructive")
          }
        >
          <span className="min-w-0 break-words" aria-hidden="true">
            {toast.message}
          </span>
          {toast.undo && (
            <Button size="sm" variant="outline" onClick={() => void undo()} data-testid="undo-delete">
              Undo
            </Button>
          )}
          {/* With Undo offered, dismissing it deletes now; a failure, it just goes. */}
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 shrink-0"
            onClick={dismiss}
            aria-label={toast.undo ? "Delete now, without Undo" : "Dismiss"}
            title={toast.undo ? "Delete now, without Undo" : "Dismiss"}
            data-testid="undo-delete-dismiss"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}
