import { useToastStore } from "@/store/useToastStore";
import { ToastBox } from "@/components/ui/toast";

/**
 * The result of an action (a screenshot taken, an output saved), bottom right,
 * until `showToast` takes it away; excluded from screenshots.
 */
export function AppToast() {
  const toast = useToastStore((s) => s.toast);
  if (!toast) return null;
  const isError = toast.kind === "error";
  return (
    <ToastBox
      error={isError}
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      aria-atomic="true"
      data-screenshot-exclude="true"
      data-testid="app-toast"
      className="fixed bottom-4 right-4 z-[9999] max-w-md break-all"
    >
      {toast.message}
    </ToastBox>
  );
}
