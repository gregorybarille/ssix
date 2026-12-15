import { useDialogsStore } from "@/store/useDialogsStore";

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
 * Show the result of an action in the bottom-right toast (`ScreenshotToast`),
 * which goes by itself after a while: a screenshot taken, an output saved.
 * A newer one replaces it.
 */
export function showToast(kind: "success" | "error", message: string): void {
  clearTimer();
  useDialogsStore.getState().setScreenshotToast({ kind, message });
  timer = window.setTimeout(
    () => {
      useDialogsStore.getState().setScreenshotToast(null);
      timer = null;
    },
    kind === "error" ? TOAST_ERROR_MS : TOAST_SUCCESS_MS,
  );
}

/** Take the toast away now. */
export function hideToast(): void {
  clearTimer();
  useDialogsStore.getState().setScreenshotToast(null);
}
