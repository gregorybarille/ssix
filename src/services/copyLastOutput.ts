import { commandWatches } from "@/lib/commandWatch";
import { errorMessage } from "@/lib/errors";
import { showToast } from "./appToast";
import { activeSessionId, outputLines, registeredTerminal } from "./terminalRegistry";

const WHY_NOT = {
  none: "No command has ended in this terminal yet",
  running: "The last command is still running, or SSIX cannot tell that it ended",
  unsure: "SSIX cannot tell where the last command starts. Select its output instead",
  gone: "The start of the last command is no longer in the terminal",
};

/** A row that is `text` alone. */
const textRow = (text: string) => ({
  isWrapped: false,
  length: text.length,
  translateToString: () => text,
  getCell: () => undefined,
});

/**
 * Put the last command of a session (the one on screen unless given), or what
 * it printed, on the clipboard. The toast says what was copied, or why nothing was.
 */
export async function copyLast(what: "command" | "output", sessionId = activeSessionId()): Promise<void> {
  const term = sessionId ? registeredTerminal(sessionId) : undefined;
  if (!term) return;
  // No watch (shell integration off, or not set up yet): nothing has ended that SSIX saw.
  const last = commandWatches.get(sessionId!)?.last() ?? { state: "none" as const };
  if (last.state !== "known") {
    showToast("error", WHY_NOT[last.state]);
    return;
  }
  const { command, from, to, tail } = last;
  const buffer = term.buffer.normal;
  const text =
    what === "command"
      ? command
      : outputLines({
          length: to - from + (tail === undefined ? 0 : 1),
          getLine: (y) => (tail !== undefined && from + y === to ? textRow(tail) : buffer.getLine(from + y)),
        }).join("\n");
  if (!text) {
    showToast("error", `${command} printed nothing`);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    const lines = text.split("\n").length;
    showToast("success", what === "command" ? `Copied: ${command}` : `Copied ${lines} ${lines === 1 ? "line" : "lines"} of: ${command}`);
  } catch (error) {
    showToast("error", `Could not copy: ${errorMessage(error)}`);
  }
}
