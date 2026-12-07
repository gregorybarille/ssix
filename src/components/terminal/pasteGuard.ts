import { stripControlChars } from "@/lib/snippets";
import { outputHeld } from "@/lib/terminalOutput";
import { BRACKETED_PASTE } from "./broadcastInput";
import type { TerminalExtension } from "./extensions";

/**
 * Takes control characters out of a paste, under the same rule as a snippet.
 * xterm strips nothing, so clipboard text holding `ESC [ 201 ~` would end its
 * bracketed paste early and what follows would run. This is the one point every
 * paste passes through, xterm's own paste listener included.
 *
 * It also holds all input back while a terminal moved from another window
 * waits for its modes.
 *
 * A program that did not ask for bracketed paste gets no markers to go by, but
 * xterm sends each key on its own, and only sequences starting with an escape
 * run to several characters. So anything else that long is pasted text.
 */
export const pasteGuard: TerminalExtension = {
  id: "paste-guard",
  onData(ctx, data) {
    // A terminal moved from another window knows the shell's modes only once
    // its scrollback has come: until then a paste would go out without its
    // brackets, and several lines would run. Nothing is sent meanwhile.
    if (outputHeld(ctx.sessionId)) return null;
    const paste = BRACKETED_PASTE.exec(data);
    if (paste) return `\x1b[200~${stripControlChars(paste[1])}\x1b[201~`;
    // shortcut: an unbracketed paste opening with ESC reads as a key or a report, and one control character as a key, so both pass; to catch them, mark pastes at their source.
    return data.length > 1 && !data.startsWith("\x1b") ? stripControlChars(data) : data;
  },
};
