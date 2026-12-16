import { commandWatches, openCommandWatch } from "@/lib/commandWatch";
import { shellMarks } from "@/lib/shellMarks";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { isTypedInput } from "./broadcastInput";
import type { TerminalExtension } from "./extensions";
import { noteCommandEnded } from "./shellIntegration";

/** The prompt is told a little after the shell's own word that the command ended. */
const SAME_END_MS = 1_000;

/**
 * Follows the commands of a terminal from what it shows (`src/lib/commandWatch.ts`):
 * for **Copy last output**, and to mark the tab of a long one that ended off screen.
 */
export const commandWatch: TerminalExtension = {
  id: "command-watch",
  onCreate({ term, sessionId }) {
    const close = openCommandWatch(sessionId, term, (ms) => {
      // The shell said so itself a moment ago, and the user may have looked since.
      if (Date.now() - (shellMarks.get(sessionId)?.commandEnd ?? 0) > SAME_END_MS) noteCommandEnded(sessionId, ms);
    });
    // The shell that comes back is a new one.
    const dropped = useTerminalsStore.subscribe((state, before) => {
      if (state.tabs === before.tabs) return;
      const pane = state.tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
      if (pane?.reconnect) commandWatches.get(sessionId)?.reset();
    });
    return () => {
      dropped();
      close();
    };
  },
  onData({ sessionId }, data) {
    if (isTypedInput(data)) commandWatches.get(sessionId)?.input(data);
    return data;
  },
};
