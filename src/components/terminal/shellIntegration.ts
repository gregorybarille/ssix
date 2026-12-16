import { normalizeEvent } from "@/hooks/useGlobalShortcuts";
import { jumpToPrompt, noteFolder, notePrompt, shellMarks, type ShellMarks } from "@/lib/shellMarks";
import { playDoneSound } from "@/lib/doneSound";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import type { TerminalExtension } from "./extensions";

/** A command that ran at least this long and ended off screen marks its tab. */
export const LONG_COMMAND_MS = 10_000;

/** The keys that jump to the prompt above and below; see docs/features.md. */
const PROMPT_KEYS: Record<string, -1 | 1> = {
  "mod+shift+arrowup": -1,
  "mod+shift+arrowdown": 1,
};

function onScreen(sessionId: string): boolean {
  if (useViewStore.getState().view !== "terminals") return false;
  const { tabs, activeTabId } = useTerminalsStore.getState();
  return !!tabs.find((t) => t.id === activeTabId)?.panes.some((p) => p.sessionId === sessionId);
}

/** A command ended in a session after `ms`: a long one nobody saw end marks its tab, with a sound if asked. */
export function noteCommandEnded(sessionId: string, ms: number): void {
  if (ms < LONG_COMMAND_MS || onScreen(sessionId)) return;
  const { tabs, noteCommandFinished } = useTerminalsStore.getState();
  const pane = tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
  // Marked already, and not seen since: one sound is enough.
  if (!pane || pane.commandFinished) return;
  noteCommandFinished(sessionId);
  if (useSettingsStore.getState().settings.command_done_sound) playDoneSound();
}

/** OSC 133: A a prompt starts, C a command starts, D it ended. B (the end of the prompt) is not needed. */
function noteCommand(marks: ShellMarks, sessionId: string, data: string): void {
  const kind = data.split(";", 1)[0];
  if (kind === "A") notePrompt(marks);
  else if (kind === "C") marks.commandStart = Date.now();
  else if (kind === "D") {
    // A D with no C before it is the first prompt's, or an empty line's.
    const started = marks.commandStart;
    marks.commandStart = undefined;
    if (started === undefined) return;
    marks.commandEnd = Date.now();
    noteCommandEnded(sessionId, marks.commandEnd - started);
  }
}

/**
 * Reads what a shell set up for it says about itself: its folder (OSC 7), and
 * where prompts and commands start and end (OSC 133). The folder lets Browse
 * files open there; the prompts are jumped between with `PROMPT_KEYS`; a long
 * command that ends off screen marks its tab. Nothing is written to the server:
 * the shell sends these only once set up, see docs/terminal-ux.md.
 */
export const shellIntegration: TerminalExtension = {
  id: "shell-integration",
  onCreate({ term, sessionId }) {
    const marks: ShellMarks = { term, prompts: [] };
    shellMarks.set(sessionId, marks);
    const folder = term.parser.registerOscHandler(7, (data) => {
      noteFolder(marks, data);
      return true;
    });
    const command = term.parser.registerOscHandler(133, (data) => {
      noteCommand(marks, sessionId, data);
      return true;
    });
    // A dropped connection killed the running command: the new shell's first prompt is not its end.
    const dropped = useTerminalsStore.subscribe((state) => {
      if (marks.commandStart === undefined) return;
      const pane = state.tabs.flatMap((t) => t.panes).find((p) => p.sessionId === sessionId);
      if (pane?.reconnect) marks.commandStart = undefined;
    });
    return () => {
      dropped();
      folder.dispose();
      command.dispose();
      marks.prompts.forEach((marker) => marker.dispose());
      if (shellMarks.get(sessionId) === marks) shellMarks.delete(sessionId);
    };
  },
  onKey({ term, sessionId }, event) {
    const direction = PROMPT_KEYS[normalizeEvent(event) ?? ""];
    if (direction === undefined) return;
    // With no prompts to jump to, or a full-screen program up, the key is the program's (tmux, vim).
    const prompts = shellMarks.get(sessionId)?.prompts.some((marker) => !marker.isDisposed);
    if (!prompts || term.buffer.active.type !== "normal") return;
    jumpToPrompt(sessionId, direction);
    // Kept from the shell, which would read it as a cursor move.
    return false;
  },
};
