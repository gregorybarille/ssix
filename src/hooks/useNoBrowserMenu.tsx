import { useEffect, useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { ContextMenu } from "@/components/common/ContextMenu";

const selectedText = () => window.getSelection()?.toString() ?? "";

/**
 * A right-click where nothing has a menu of its own does nothing, rather than
 * show the browser's (whose Reload would end the window's sessions). A field
 * keeps it, for its spelling and its Paste. With text selected (in Logs, a
 * run's results, an error), it shows the app's own menu instead, with Copy.
 * Every window installs it once and renders what it returns.
 *
 * It listens on the document, so it hears only a right-click no item took: an
 * item's menu stops the event in React, which listens below the document, and
 * one that only prevents the default is left alone too. A terminal has its own
 * menu (`TerminalMenu.tsx`).
 */
export function useNoBrowserMenu(): ReactNode {
  const [copy, setCopy] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    // What was selected before the right button went down: WebKit on macOS selects
    // the word under it, which is no selection of the user's.
    let beforePress = "";
    // A Ctrl+click is macOS's right-click.
    const onPress = (e: MouseEvent) => {
      if (e.button === 2 || (e.button === 0 && e.ctrlKey)) beforePress = selectedText();
    };
    const handler = (e: MouseEvent) => {
      const target = e.target as Element;
      if (target.closest("input, textarea, [contenteditable]")) return;
      const handled = e.defaultPrevented;
      e.preventDefault();
      // Read once: the keys that open a menu press no button, so the next one starts afresh.
      const pressed = beforePress;
      beforePress = "";
      // A confirmation or the palette keeps the pointer and the focus: a menu outside it could not be used.
      if (handled || target.closest('.xterm, [data-kind="palette"]')) return;
      if (document.querySelector('[data-kind="confirm"][data-state="open"]')) return;
      const selection = window.getSelection();
      const text = selectedText();
      const anchor = selection?.anchorNode;
      const inTerminal = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest(".xterm");
      if (text.trim() !== "" && text === pressed && !inTerminal) setCopy({ x: e.clientX, y: e.clientY, text });
    };
    document.addEventListener("mousedown", onPress, true);
    document.addEventListener("contextmenu", handler);
    return () => {
      document.removeEventListener("mousedown", onPress, true);
      document.removeEventListener("contextmenu", handler);
    };
  }, []);
  if (!copy) return null;
  return (
    <ContextMenu
      position={copy}
      onClose={() => setCopy(null)}
      ariaLabel="Selected text"
      items={[
        {
          label: "Copy",
          icon: <Copy className="h-3.5 w-3.5" />,
          onClick: () => void navigator.clipboard.writeText(copy.text).catch(() => {}),
          testId: "selection-menu-copy",
        },
      ]}
    />
  );
}
