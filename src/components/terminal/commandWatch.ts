import { commandWatches, openCommandWatch } from "@/lib/commandWatch";
import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { shellMarks } from "@/lib/shellMarks";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { isTypedInput } from "./broadcastInput";
import { connectionIdOf, hide } from "./commandSuggest";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import type { TerminalExtension } from "./extensions";
import { noteCommandEnded } from "./shellIntegration";

/** The prompt is told a little after the shell's own word that the command ended. */
const SAME_END_MS = 1_000;

/**
 * Follows the commands of a terminal from what it shows (`src/lib/commandWatch.ts`):
 * for **Copy last output**, to suggest it again, and to mark the tab of a long one that ended off screen.
 */
export const commandWatch: TerminalExtension = {
  id: "command-watch",
  onCreate(ctx) {
    const { term, sessionId } = ctx;
    const close = openCommandWatch(sessionId, term, (ms, typed) => {
      const connection_id = connectionIdOf(sessionId);
      const { since, remember } = useTypedCommandsStore.getState();
      if (typed && connection_id && ctx.settings?.suggest_commands && typed.at > since) {
        remember({ command: typed.command, connection_id, by_hand: typed.byHand }, typed.at).catch((err) =>
          appLog.warn("terminal", `Could not remember a command: ${errorMessage(err)}`),
        );
      }
      // The shell said so itself a moment ago, and the user may have looked since.
      if (Date.now() - (shellMarks.get(sessionId)?.commandEnd ?? 0) > SAME_END_MS) noteCommandEnded(sessionId, ms);
    });
    // The shell that comes back is a new one.
    const dropped = useTerminalsStore.subscribe((state, before) => {
      if (state.tabs === before.tabs) return;
      const pane = state.tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
      if (!pane?.reconnect) return;
      commandWatches.get(sessionId)?.reset();
      hide(sessionId);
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
