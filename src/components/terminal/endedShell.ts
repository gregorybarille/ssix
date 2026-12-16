import { isLiveShell } from "@/services/terminalRegistry";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { TerminalExtension, TerminalExtensionContext } from "./extensions";

/**
 * Sessions whose current shell was typed in, here or by broadcast from another
 * pane. A shell that exits with an error before any key is a login command that
 * failed: its pane stays, so the error can be read. A reconnect starts a new shell
 * under the same id, so a dropped connection forgets what was typed in the old one.
 */
const typedIn = new Set<string>();

/** Text reached this session's shell from what the user typed. */
export function noteTyped(sessionId: string): void {
  typedIn.add(sessionId);
}

const paneOf = (sessionId: string) =>
  useTerminalsStore
    .getState()
    .tabs.flatMap((tab) => tab.panes)
    .find((pane) => pane.sessionId === sessionId);

/**
 * The session's shell is over. `exitStatus` is what it exited with, absent when
 * it was killed or the server never said. With "Close a terminal when its shell
 * exits" on, a shell that exited by itself takes its pane with it; any other
 * keeps the pane, with Reconnect and Close along its top. See "A shell that
 * ended by itself" in docs/session-resilience.md.
 */
export function shellEnded({ sessionId, settings }: TerminalExtensionContext, exitStatus?: number): void {
  const terminals = useTerminalsStore.getState();
  const exited = exitStatus !== undefined && (exitStatus === 0 || typedIn.has(sessionId));
  // A run asked to close after a success (`cmd && exit`): a failure leaves the shell open.
  const runSucceeded = exitStatus === 0 && !!paneOf(sessionId)?.closeOnSuccess;
  if ((settings?.close_on_exit && exited) || runSucceeded) void terminals.closePane(sessionId);
  else terminals.markSessionEnded(sessionId);
}

/** In the pane of a shell that ended, R opens a new one and nothing else is sent anywhere. */
export const endedShell: TerminalExtension = {
  id: "ended-shell",
  onCreate({ sessionId }) {
    const dropped = useTerminalsStore.subscribe((state) => {
      const pane = state.tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
      if (pane?.reconnect) typedIn.delete(sessionId);
    });
    return () => {
      dropped();
      typedIn.delete(sessionId);
    };
  },
  onKey({ sessionId }, event) {
    const pane = paneOf(sessionId);
    if (!pane?.ended) {
      // Keys pressed while reconnecting or at a login prompt reach no shell.
      if (pane && isLiveShell(pane)) typedIn.add(sessionId);
      return;
    }
    if (event.key.toLowerCase() !== "r" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (pane.connection) {
      void useTerminalsStore.getState().connect(pane.connection, { replaceSessionId: sessionId });
    }
    return false;
  },
  // First in the list: what is typed here is not broadcast to the live panes either.
  onData: ({ sessionId }, data) => (paneOf(sessionId)?.ended ? null : data),
};
