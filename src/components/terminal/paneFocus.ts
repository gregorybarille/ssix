import { normalizeEvent } from "@/hooks/useGlobalShortcuts";
import { paneToward, type PaneDirection } from "@/lib/paneLayout";
import { focusSession } from "@/services/terminalRegistry";
import type { TerminalExtension } from "./extensions";

const PANE_KEYS: Record<string, PaneDirection> = {
  "mod+alt+arrowleft": "left",
  "mod+alt+arrowright": "right",
  "mod+alt+arrowup": "up",
  "mod+alt+arrowdown": "down",
};

const paneSelector = (sessionId: string) =>
  `[data-testid="terminal-pane"][data-session-id="${CSS.escape(sessionId)}"]`;

/**
 * `Mod+Alt+Arrow` takes the keyboard to the nearest pane that way, in the
 * terminal's tab. With no pane that way the key is the program's. See "L2a" in
 * docs/windows.md.
 */
export const paneFocus: TerminalExtension = {
  id: "pane-focus",
  onKey({ sessionId }, event) {
    const direction = PANE_KEYS[normalizeEvent(event) ?? ""];
    if (!direction) return;
    const here = document.querySelector(paneSelector(sessionId));
    const tab = here?.closest('[role="tabpanel"]');
    if (!tab) return;
    const boxes = new Map<string, DOMRect>();
    // Not the panes behind a maximized one: the keyboard would leave what is on screen.
    for (const pane of tab.querySelectorAll<HTMLElement>('[data-testid="terminal-pane"]:not([data-covered])')) {
      boxes.set(pane.dataset.sessionId!, pane.getBoundingClientRect());
    }
    const target = paneToward(boxes, sessionId, direction);
    if (!target) return;
    event.preventDefault();
    focusSession(target);
    // A pane with no terminal (a failed connection), or a login prompt over an inert one,
    // takes it on its field, else its main action (last on its row), else its first control:
    // its own, not the close button of its header.
    const pane = tab.querySelector<HTMLElement>(paneSelector(target));
    if (pane && !pane.contains(document.activeElement)) {
      const controls = [...pane.querySelectorAll<HTMLElement>("input, textarea, button:not([disabled])")].filter(
        (el) => !el.closest('[inert], [data-testid="terminal-pane-header"]'),
      );
      (
        controls.find((el) => el.matches("input, textarea")) ??
        controls.find((el) => el.hasAttribute("data-main-action")) ??
        controls[0]
      )?.focus();
    }
    return false;
  },
};
