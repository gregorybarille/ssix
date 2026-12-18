import * as React from "react";
import { ClipboardCopy, ClipboardPaste, Copy, Save, Search, TextCursorInput } from "lucide-react";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { copyLast } from "@/services/copyLastOutput";
import { saveTerminalOutput } from "@/services/saveTerminalOutput";
import { focusSession, registeredTerminal, selectAllIn } from "@/services/terminalRegistry";
import { openTerminalFind } from "@/services/terminalSearch";

export interface MenuPane {
  sessionId: string;
  name: string;
  /** A shell that takes input: an ended or dropped one has nothing to paste into. */
  live: boolean;
  /** In a split, the buttons of the pane's header: first the others, Close pane last. */
  header?: { actions: ContextMenuItem[]; close: ContextMenuItem };
}

/** The terminal opens it, and the header of a split's pane (`data-pane-menu`), which has no terminal of its own to need. */
const opensMenu = (target: EventTarget, sessionId: string) =>
  target instanceof Element &&
  (!!target.closest("[data-pane-menu]") || (!!target.closest(".xterm") && !!registeredTerminal(sessionId)));

/**
 * The menu of a right-click inside a terminal or on a split pane's header, or
 * of the menu key there: the header's buttons, the clipboard, and what the
 * terminal holds, for that pane. Paste goes the way of every paste
 * (`ssix:terminal-paste`), so it is cleaned and broadcast as one.
 */
export function useTerminalMenu() {
  const ctx = useContextMenu();
  const [pane, setPane] = React.useState<MenuPane | null>(null);
  // Opened in the terminal, not on its header: the keyboard goes there after.
  const [inTerminal, setInTerminal] = React.useState(false);
  const onContextMenu = (e: React.MouseEvent, at: MenuPane) => {
    if (!opensMenu(e.target, at.sessionId)) return;
    setPane(at);
    setInTerminal(!(e.target as Element).closest("[data-pane-menu]"));
    ctx.open(e);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>, at: MenuPane) => {
    if (!isContextMenuKey(e) || !opensMenu(e.target, at.sessionId)) return;
    e.preventDefault();
    e.stopPropagation();
    setPane(at);
    setInTerminal(!(e.target as Element).closest("[data-pane-menu]"));
    // xterm's input follows the cursor: the menu opens under it.
    ctx.openAt(e.target as HTMLElement);
  };
  const close = () => {
    ctx.close();
    setPane(null);
  };
  const term = pane ? registeredTerminal(pane.sessionId) : undefined;
  const items = (at: MenuPane): ContextMenuItem[] => [
    ...(at.header ? [...at.header.actions, { separator: true as const }] : []),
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
      disabled: !at.live || !term,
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
      disabled: !term,
      onClick: () => {
        selectAllIn(at.sessionId);
        // After the menu gives the keyboard back: the copy key copies what is selected.
        window.setTimeout(() => focusSession(at.sessionId));
      },
      testId: "terminal-menu-select-all",
    },
    { separator: true },
    {
      // As the command palette words it.
      label: "Find…",
      icon: <Search className="h-3.5 w-3.5" />,
      disabled: !term,
      onClick: () => openTerminalFind(at.sessionId),
      testId: "terminal-menu-find",
    },
    ...(["output", "command"] as const).map((what) => ({
      label: `Copy last ${what}`,
      icon: <ClipboardCopy className="h-3.5 w-3.5" />,
      disabled: !term,
      onClick: () => void copyLast(what, at.sessionId),
      testId: `terminal-menu-copy-${what}`,
    })),
    {
      label: "Save output…",
      icon: <Save className="h-3.5 w-3.5" />,
      disabled: !term,
      onClick: () => void saveTerminalOutput(at.sessionId, at.name),
      testId: "terminal-menu-save-output",
    },
    ...(at.header ? [{ separator: true as const }, at.header.close] : []),
  ];
  const menu =
    ctx.state && pane ? (
      <ContextMenu
        position={ctx.state}
        onClose={close}
        ariaLabel="Terminal actions"
        // The pane right-clicked takes the keyboard, so a paste lands where it was asked; from
        // its header, as the header's buttons do, the keyboard stays where it was.
        restoreFocusTo={inTerminal ? (term?.textarea ?? null) : null}
        items={items(pane)}
      />
    ) : null;
  return { onContextMenu, onKeyDown, menu };
}
