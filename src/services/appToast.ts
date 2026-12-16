import { useToastStore, type Toast } from "@/store/useToastStore";

/** How long a result stays on screen: an error a little longer, to be read. */
export const TOAST_SUCCESS_MS = 4000;
export const TOAST_ERROR_MS = 6000;

let timer: number | null = null;

function clearTimer(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
}

/**
 * Show the result of an action in the bottom-right toast (`AppToast`),
 * which goes by itself after a while: a screenshot taken, an output saved.
 * A newer one replaces it.
 */
export function showToast(kind: Toast["kind"], message: string, action?: Toast["action"]): void {
  clearTimer();
  useToastStore.setState({ toast: { kind, message, action } });
  timer = window.setTimeout(
    () => {
      useToastStore.setState({ toast: null });
      timer = null;
    },
    kind === "error" || action ? TOAST_ERROR_MS : TOAST_SUCCESS_MS,
  );
}

/** Take the toast away now. */
export function hideToast(): void {
  clearTimer();
  useToastStore.setState({ toast: null });
}
