import { useEffect } from "react";

/**
 * A right-click where nothing has a menu of its own does nothing, rather than
 * show the browser's (whose Reload would end the window's sessions). A field
 * keeps it, for its spelling and its Paste. Every window installs it once.
 */
export function useNoBrowserMenu(): void {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if ((e.target as Element).closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);
}
