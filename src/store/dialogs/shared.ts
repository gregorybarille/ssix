import { useTerminalsStore } from "../useTerminalsStore";
import type { ClosePaneTarget, FormSwitchGuard } from "../useDialogsStore";

const targetKey = (target: ClosePaneTarget) =>
  target.kind === "pane"
    ? `pane:${target.sessionId}`
    : target.kind === "tab"
      ? `tab:${target.tabId}`
      : `tabs:${target.tabIds.join()}`;

export const sameTarget = (a: ClosePaneTarget, b: ClosePaneTarget) => targetKey(a) === targetKey(b);

export const stillOpen = (target: ClosePaneTarget) =>
  useTerminalsStore
    .getState()
    .tabs.some((tab) =>
      target.kind === "tab"
        ? tab.id === target.tabId
        : target.kind === "tabs"
          ? target.tabIds.includes(tab.id)
          : tab.panes.some((pane) => pane.sessionId === target.sessionId),
    );

/**
 * Every dialog in App.tsx (connection form,
 * credential form, clone form, ConnectPicker, ScpDialog, the three
 * confirm dialogs, the orphan-credential dialog, the context menu
 * and the screenshot toast) used to be a separate `useState`
 * hook on the App component. Co-locating them in a single store
 * lets terminal/port forward actions reach across — e.g. "Edit from a
 * failed terminal pane" can flip view to connections AND open
 * the form in one call without prop-drilling setters.
 *
 * This store deliberately holds only UI-presentation state: no
 * IPC, no persistence, no async work. Submit handlers still live
 * in App.tsx where they can compose connection + credential +
 * port forward stores together.
 */
/**
 * Called before an open editor is swapped for another one; runs `proceed`
 * at once when the form is clean, or after the user agrees to discard.
 */
/** Run `proceed` through the open form's guard, if a form is open. */
export function guarded(open: boolean, guard: FormSwitchGuard | null, proceed: () => void) {
  if (open && guard) guard(proceed);
  else proceed();
}
