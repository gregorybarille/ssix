import type { Terminal as XTerm } from "@xterm/xterm";
import type { TerminalSession } from "@/types/sessions";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import { commandWatches, type LastCommand } from "@/lib/commandWatch";
import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { invoke } from "@/lib/tauri";

/**
 * Live xterm instances by session id, for code outside a `<Terminal>` that
 * has to reach one: sending text to a session, finding the active one.
 *
 * The WebGL renderer draws to a canvas, so a terminal's text is no longer
 * in the DOM. The e2e suite reads it through `window.__ssixTerminalText` and
 * `window.__ssixTerminalState` instead; nothing else should depend on those.
 */
const terminals = new Map<string, XTerm>();

/**
 * The session that last had keyboard focus. It survives focus moving to a
 * palette or panel, and its terminal being replaced: `activeSessionId` trusts
 * it only while that session can take input.
 */
let lastFocusedSessionId: string | null = null;

/** The session `handKeyboardTo` gave the keyboard, until an Enter there ends `isHeldEnter`. */
let heldEnterSessionId: string | null = null;
/** The next terminal to open takes its place: see `holdEnterInNextTerminal`. */
let holdInNext = false;

/** Call after `term.open()`: xterm has no input element to watch before that. */
export function registerTerminal(sessionId: string, term: XTerm): void {
  terminals.set(sessionId, term);
  if (holdInNext) heldEnterSessionId = sessionId;
  holdInNext = false;
  term.textarea?.addEventListener("focus", () => {
    lastFocusedSessionId = sessionId;
  });
}

export function unregisterTerminal(sessionId: string): void {
  terminals.delete(sessionId);
  if (heldEnterSessionId === sessionId) heldEnterSessionId = null;
}

/**
 * Whether a pane is showing a live shell, the only thing that may receive text. A
 * pane that is still connecting, lost its connection or whose shell ended would
 * lose it: the backend discards what reaches a shell that is not there. Neither
 * does a pane showing a login prompt: what the user is shown there is a question,
 * not a shell, even over a dropped shell that keeps its terminal behind the prompt.
 */
export function isLiveShell(pane: TerminalSession): boolean {
  if (useAuthPromptStore.getState().prompts[pane.sessionId]) return false;
  return !pane.error && !pane.retrying && !pane.reconnect && !pane.ended;
}

/**
 * Input kept back, by session, while a terminal moved from another window
 * waits for the shell's modes (see `pasteGuard`, which fills and sends it).
 * `held`: it came while the scrollback was still awaited, when xterm had
 * nothing to answer. `direct`: it was written for the session, not typed.
 */
export type KeptInput = { data: string; held: boolean; direct?: true }[];
export const keptInput = new Map<string, KeptInput>();

/** Whether text may go to a session: it has a terminal, in a pane with a live shell. */
export function takesInput(sessionId: string): boolean {
  const pane = useTerminalsStore
    .getState()
    .tabs.flatMap((tab) => tab.panes)
    .find((candidate) => candidate.sessionId === sessionId);
  return terminals.has(sessionId) && !!pane && isLiveShell(pane);
}

/** A session's xterm, for what has no function of its own here. */
export function registeredTerminal(sessionId: string): XTerm | undefined {
  return terminals.get(sessionId);
}

/** Give the keyboard to a session's terminal, when it can take it. */
export function focusSession(sessionId: string): void {
  terminals.get(sessionId)?.focus();
}

/**
 * Send text to a session as if it were typed: it goes straight to `ssh_write`,
 * like keyboard input, and the remote shell echoes it. Terminal extensions'
 * `onData` hooks do not run, so an extension can call this without looping.
 *
 * Returns whether the session can take text (see `takesInput`). A write that
 * fails after that is logged; the session's `closed` notification follows it.
 */
export function writeToSession(sessionId: string, text: string): boolean {
  if (!takesInput(sessionId)) return false;
  // In its turn, after what was typed before it.
  const kept = keptInput.get(sessionId);
  if (kept) {
    kept.push({ data: text, held: false, direct: true });
    return true;
  }
  commandWatches.get(sessionId)?.input(text, true);
  invoke("ssh_write", { sessionId, data: text }).catch((error) => {
    appLog.error("terminal", `Could not write to the session: ${errorMessage(error)}`);
  });
  return true;
}

/**
 * Whether the program in this session asked for bracketed paste (DECSET 2004),
 * so line breaks inside a paste reach it as text instead of pressing Enter.
 */
export function acceptsBracketedPaste(sessionId: string): boolean {
  return terminals.get(sessionId)?.modes.bracketedPasteMode ?? false;
}

/**
 * Give a session's terminal the keyboard after a paste. The Enter that chose
 * the snippet may still be down: see `isHeldEnter`.
 */
export function handKeyboardTo(sessionId: string): void {
  heldEnterSessionId = sessionId;
  terminals.get(sessionId)?.focus();
}

/** A command is to wait for Enter in a terminal about to open: the Enter that asked for it may still be down. */
export function holdEnterInNextTerminal(): void {
  holdInNext = true;
}

/**
 * Whether this key event is the auto-repeat of an Enter pressed before the
 * terminal had the keyboard. It must not reach the shell, or holding the key
 * would run what was just pasted. Releasing Enter or pressing it afresh ends
 * this, so a release the terminal never saw costs nothing, and holding a later
 * Enter repeats as usual.
 */
export function isHeldEnter(sessionId: string, e: KeyboardEvent): boolean {
  if (e.key !== "Enter" || heldEnterSessionId !== sessionId) return false;
  if (e.repeat) return true;
  heldEnterSessionId = null;
  return false;
}

/** Of the active tab's panes that qualify, the one that last had focus, or else the first. */
function activePaneAmong(qualifies: (sessionId: string) => boolean): string | null {
  if (useViewStore.getState().view !== "terminals") return null;
  const { tabs, activeTabId } = useTerminalsStore.getState();
  const tab = tabs.find((candidate) => candidate.id === activeTabId);
  const ids = (tab?.panes ?? [])
    .map((pane) => pane.sessionId)
    // Behind a maximized pane, none is one the user is looking at.
    .filter((id) => (!tab?.maximizedPaneId || id === tab.maximizedPaneId) && qualifies(id));
  return ids.find((id) => id === lastFocusedSessionId) ?? ids[0] ?? null;
}

/**
 * The session of the terminal the user is looking at, for what only reads it, like
 * find, or gives it the keyboard: a shell that dropped still has its scrollback.
 * `null` when there is none: on another view, where terminals stay mounted but none
 * is on screen, and with no tab open or only failed panes or panes behind a login
 * prompt.
 */
export function activeSessionId(): string | null {
  return activePaneAmong(
    (id) => terminals.has(id) && !useAuthPromptStore.getState().prompts[id],
  );
}

/**
 * The session text sent from outside a terminal goes to: like `activeSessionId`,
 * but only a pane that can take it, so a healthy pane comes before one that dropped.
 */
export function inputSessionId(): string | null {
  return activePaneAmong(takesInput);
}

function bufferText(term: XTerm): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (line) lines.push(line.translateToString(true));
  }
  return lines.join("\n");
}

/**
 * Text of one terminal's active buffer, or of every open terminal when no
 * session id is given. Returns null when the session is unknown.
 */
export function terminalText(sessionId?: string): string | null {
  if (sessionId) {
    const term = terminals.get(sessionId);
    return term ? bufferText(term) : null;
  }
  return [...terminals.values()].map(bufferText).join("\n");
}

/** The part of an xterm buffer `outputLines` reads, so a test can hand it lines of its own. */
export interface BufferLike {
  length: number;
  getLine(y: number):
    | {
        isWrapped: boolean;
        length: number;
        translateToString(trimRight?: boolean): string;
        getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
      }
    | undefined;
}

/**
 * A buffer as the lines it was printed as: a line the window was too narrow
 * for, wrapped onto the next rows, is one line again, with no break where the
 * window cut it. Spaces at the end of a line are dropped, and blank lines at
 * the end (the empty rows under the prompt).
 */
export function outputLines(buffer: BufferLike): string[] {
  const lines: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const row = buffer.getLine(y);
    if (!row) continue;
    // A row that goes on into the next keeps its spaces: they are in the line.
    const next = buffer.getLine(y + 1);
    const continues = next?.isWrapped ?? false;
    let text = row.translateToString(!continues);
    // A wide character (CJK) that did not fit in the last column went to the
    // next row and left that column empty: not a space of the line.
    if (continues && next?.getCell(0)?.getWidth() === 2 && row.getCell(row.length - 1)?.getChars() === "") {
      text = text.slice(0, -1);
    }
    if (row.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * What a session printed, as text for a file: its scrollback and screen. The
 * shell's own buffer, also while a full-screen program (vim, less) has the
 * screen, since that program's screen is not output. Null for no terminal.
 */
export function terminalOutput(sessionId: string): string | null {
  const term = terminals.get(sessionId);
  if (!term) return null;
  const lines = outputLines(term.buffer.normal);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Select everything a session's terminal holds, scrollback included, and give
 * it the keyboard, so the copy key copies it (and auto-copy, when on, already
 * has). Whether there was a terminal.
 */
export function selectAllIn(sessionId: string): boolean {
  const term = terminals.get(sessionId);
  if (!term) return false;
  term.selectAll();
  term.focus();
  return true;
}

/** What the e2e suite checks of a terminal. */
export interface TerminalState {
  cols: number;
  rows: number;
  fontSize: number | undefined;
  fontFamily: string | undefined;
  background: string | undefined;
  bracketedPaste: boolean;
  /** A full-screen program has the screen: `buffer.active` is its own. */
  altScreen: boolean;
  focused: boolean;
  /** The buffer line at the top of the screen. */
  viewportY: number;
  hasSelection: boolean;
  /** What the last command's watch knows: "known" once a command ended at a prompt (Copy output). */
  lastCommand: LastCommand["state"] | null;
}

/** One terminal's state, or null when the session is unknown. */
export function terminalState(sessionId: string): TerminalState | null {
  const term = terminals.get(sessionId);
  if (!term) return null;
  return {
    cols: term.cols,
    rows: term.rows,
    fontSize: term.options.fontSize,
    fontFamily: term.options.fontFamily,
    background: term.options.theme?.background,
    bracketedPaste: term.modes.bracketedPasteMode,
    altScreen: term.buffer.active.type === "alternate",
    focused: document.activeElement === term.textarea,
    viewportY: term.buffer.active.viewportY,
    hasSelection: term.hasSelection(),
    lastCommand: commandWatches.get(sessionId)?.lastState() ?? null,
  };
}

declare global {
  interface Window {
    __ssixTerminalText?: (sessionId?: string) => string | null;
    __ssixTerminalState?: (sessionId: string) => TerminalState | null;
  }
}

if (typeof window !== "undefined") {
  window.__ssixTerminalText = terminalText;
  window.__ssixTerminalState = terminalState;
}
