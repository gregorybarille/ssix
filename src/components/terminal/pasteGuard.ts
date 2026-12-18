import { showToast } from "@/services/appToast";
import { stripControlChars } from "@/services/snippets";
import { outputHeld, whenOutputReleased } from "@/lib/terminalOutput";
import { type KeptInput, keptInput as kept, takesInput, writeToSession } from "@/services/terminalRegistry";
import { BRACKETED_PASTE } from "./broadcastInput";
import type { TerminalExtension, TerminalExtensionContext } from "./extensions";

/** xterm sends each key on its own, and only sequences starting with an escape run to several characters. */
const isPaste = (data: string) => data.length > 1 && !data.startsWith("\x1b");

/**
 * Input kept from a terminal without modes that goes on as it is: one
 * character, one escape sequence (a key, or a report of xterm's), or the cursor
 * keys in a row that a click with Alt on a prompt sends. Anything else was
 * pasted. Two sequences in a row are: a shell can take the first for text and
 * the second for the key that runs it.
 */
const KEY = /^(?:[\s\S]|\x1b(?:\[[0-?]*[ -/]*[@-~]|O[@-~]|[\s\S]?)|(?:\x1b[[O][A-D])+)$/u;
/**
 * The answers of xterm's that carry text: a colour (OSC) and a setting
 * (DECRQSS). Only once the scrollback is being read: before it nothing was
 * written that xterm could answer, so text of this shape was pasted, and a
 * program like vim would take its letters for commands.
 */
const ANSWER =
  /^\x1b(?:\]\d+(?:;\d+)?;rgb:[0-9a-f]{4}\/[0-9a-f]{4}\/[0-9a-f]{4}(?:\x1b\\|\x07)|P[01]\$r[\d;]*[ "]?[a-zA-Z]?\x1b\\)$/;

/** Cursor keys (arrows, Home, End) in the form of a terminal without modes. */
const CURSOR_KEYS = /^(?:\x1b\[[A-DHF])+$/;

/** Keys kept before the modes were known, as xterm would send them now: `ESC O A` in application cursor mode (vim, less). */
const inMode = (term: TerminalExtensionContext["term"], data: string) =>
  term.modes.applicationCursorKeysMode && CURSOR_KEYS.test(data) ? data.replace(/\x1b\[/g, "\x1bO") : data;

/**
 * Keep a moved terminal's input until xterm has parsed the scrollback, and so
 * knows the shell's modes: sent before, a paste would go out without its
 * brackets, and several lines would run.
 */
function keepUntilModes(ctx: TerminalExtensionContext): KeptInput {
  const queue: KeptInput = [];
  const mine = () => kept.get(ctx.sessionId) === queue;
  kept.set(ctx.sessionId, queue);
  whenOutputReleased(ctx.sessionId, (withScrollback) => {
    if (!mine()) return;
    // After the scrollback, which was written just before this.
    ctx.term.write("", () => {
      if (!mine()) return;
      kept.delete(ctx.sessionId);
      // The shell ended or dropped meanwhile: what was typed was for it.
      if (!takesInput(ctx.sessionId)) return;
      let pasteLost = false;
      for (const { data, held, direct } of queue) {
        if (direct) {
          writeToSession(ctx.sessionId, data);
          continue;
        }
        // Since the release it may be xterm's own, or a paste it put brackets on.
        const asItIs = KEY.test(data) || (!held && (ANSWER.test(data) || BRACKETED_PASTE.test(data)));
        if (asItIs) ctx.term.input(inMode(ctx.term, data));
        // Through xterm again, which puts the brackets on it now. With no
        // scrollback the modes stay unknown, and the paste is not sent.
        else if (withScrollback) ctx.term.paste(data);
        else pasteLost = true;
      }
      if (pasteLost) showToast("error", "A paste made while the terminal moved was not sent. Paste it again.");
    });
  });
  return queue;
}

/**
 * Takes control characters out of a paste, under the same rule as a snippet.
 * xterm strips nothing, so clipboard text holding `ESC [ 201 ~` would end its
 * bracketed paste early and what follows would run. This is the one point every
 * paste passes through, xterm's own paste listener included.
 *
 * It also keeps all input back while a terminal moved from another window
 * waits for its modes, and sends it once it has them.
 *
 * A program that did not ask for bracketed paste gets no markers to go by, but
 * xterm sends each key on its own, and only sequences starting with an escape
 * run to several characters. So anything else that long is pasted text.
 */
export const pasteGuard: TerminalExtension = {
  id: "paste-guard",
  onCreate(ctx) {
    if (outputHeld(ctx.sessionId)) keepUntilModes(ctx);
    return () => {
      kept.delete(ctx.sessionId);
    };
  },
  onData(ctx, data) {
    const queue =
      kept.get(ctx.sessionId) ?? (outputHeld(ctx.sessionId) ? keepUntilModes(ctx) : undefined);
    if (queue) {
      queue.push({ data, held: outputHeld(ctx.sessionId) });
      return null;
    }
    const paste = BRACKETED_PASTE.exec(data);
    if (paste) return `\x1b[200~${stripControlChars(paste[1])}\x1b[201~`;
    // shortcut: an unbracketed paste opening with ESC reads as a key or a report, and one control character as a key, so both pass; to catch them, mark pastes at their source.
    return isPaste(data) ? stripControlChars(data) : data;
  },
};
