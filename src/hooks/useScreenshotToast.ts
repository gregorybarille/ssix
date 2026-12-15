import { useCallback } from "react";
import { hideToast, showToast } from "@/services/appToast";
import { takeScreenshot } from "@/lib/screenshot";

/**
 * Runs a window capture and shows the result in the toast (`showToast`),
 * which goes by itself after a while.
 */
export function useScreenshotToast() {
  return useCallback(async () => {
    hideToast();
    try {
      const path = await takeScreenshot();
      showToast("success", `Screenshot saved to ${path}`);
    } catch (error) {
      const message =
        error instanceof Error && error.message ? error.message : "Screenshot failed.";
      showToast("error", message);
    }
  }, []);
}
