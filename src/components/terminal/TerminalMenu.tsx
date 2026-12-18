import * as React from "react";
import { ClipboardCopy, ClipboardPaste, Copy, Save, TextCursorInput } from "lucide-react";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { copyLast } from "@/services/copyLastOutput";
import { saveTerminalOutput } from "@/services/saveTerminalOutput";
import { focusSession, registeredTerminal, selectAllIn } from "@/services/terminalRegistry";

interface Pane {
  sessionId: string;
  name: string;
  /** A shell that takes input: an ended or dropped one has nothing to paste into. */
  live: boolean;
}

/** Only the terminal itself opens it: a pane's header has buttons of its own. */
const onTerminal = (target: EventTarget, sessionId: string) =>
  target instanceof Element && !!target.closest(".xterm") && !!registeredTerminal(sessionId);

/**
 * The menu of a right-click inside a terminal, or of the menu key there: the
 * clipboard, and what the terminal holds, for that pane. Paste goes the way of
 * every paste (`ssix:terminal-paste`), so it is cleaned and broadcast as one.
 */
export function useTerminalMenu() {
  const ctx = useContextMenu();
  const [pane, setPane] = React.useState<Pane | null>(null);
  const onContextMenu = (e: React.MouseEvent, at: Pane) => {
    if (!onTerminal(e.target, at.sessionId)) return;
    setPane(at);
    ctx.open(e);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>, at: Pane) => {
    if (!isContextMenuKey(e) || !onTerminal(e.target, at.sessionId)) return;
    e.preventDefault();
    e.stopPropagation();
    setPane(at);
    // xterm's input follows the cursor: the menu opens under it.
    ctx.openAt(e.target as HTMLElement);
  };
  const close = () => {
    ctx.close();
    setPane(null);
  };
  const term = pane ? registeredTerminal(pane.sessionId) : undefined;
  const items = (at: Pane): ContextMenuItem[] => [
    {
      label: "Copy",
      icon: <Copy className="h-3.5 w-3.5" />,
      disabled: !term?.hasSelection(),
      onClick: () => {
        const selection = term?.getSelection();
        if (selection) navigator.clipboard.writeText(selection).catch(() => {});
        term?.clearSelection();
      },
      testId: "terminal-menu-copy",
    },
    {
      label: "Paste",
      icon: <ClipboardPaste className="h-3.5 w-3.5" />,
      disabled: !at.live,
      onClick: () => {
        navigator.clipboard
          .readText()
          .then((text) => {
            if (!text) return;
            window.dispatchEvent(
              new CustomEvent("ssix:terminal-paste", { detail: { text, sessionId: at.sessionId } }),
            );
          })
          .catch(() => {});
      },
      testId: "terminal-menu-paste",
    },
    {
      label: "Select all",
      icon: <TextCursorInput className="h-3.5 w-3.5" />,
      onClick: () => {
        selectAllIn(at.sessionId);
        // After the menu gives the keyboard back: the copy key copies what is selected.
        window.setTimeout(() => focusSession(at.sessionId));
      },
      testId: "terminal-menu-select-all",
    },
    { separator: true },
    ...(["output", "command"] as const).map((what) => ({
      label: `Copy last ${what}`,
      icon: <ClipboardCopy className="h-3.5 w-3.5" />,
      onClick: () => void copyLast(what, at.sessionId),
      testId: `terminal-menu-copy-${what}`,
    })),
    {
      label: "Save output…",
      icon: <Save className="h-3.5 w-3.5" />,
      onClick: () => void saveTerminalOutput(at.sessionId, at.name),
      testId: "terminal-menu-save-output",
    },
  ];
  const menu =
    ctx.state && pane ? (
      <ContextMenu
        position={ctx.state}
        onClose={close}
        ariaLabel="Terminal actions"
        // The pane right-clicked takes the keyboard, so a paste lands where it was asked.
        restoreFocusTo={term?.textarea ?? null}
        items={items(pane)}
      />
    ) : null;
  return { onContextMenu, onKeyDown, menu };
}
