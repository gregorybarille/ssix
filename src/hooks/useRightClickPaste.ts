import { useEffect } from "react";

/**
 * Right click pastes in a terminal, and everywhere else that has no menu of
 * its own does nothing rather than show the browser's (whose Reload would end
 * the window's sessions). Every window installs it once.
 */
export function useRightClickPaste(): void {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Element;
      if (target.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      if (target.closest(".xterm-screen, .xterm-rows")) {
        const sessionId = target.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId;
        navigator.clipboard
          .readText()
          .then((text) => {
            if (text) {
              window.dispatchEvent(
                new CustomEvent("ssix:terminal-paste", { detail: { text, sessionId } }),
              );
            }
          })
          .catch(() => {});
      }
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);
}
