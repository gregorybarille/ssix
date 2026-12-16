import type { IBufferLine, IMarker, Terminal as XTerm } from "@xterm/xterm";

/**
 * Which command ran last in a terminal, where its output is and when it ended,
 * told from the screen alone: nothing is set up on the server.
 *
 * What is left of the cursor when the user starts typing is the prompt. Enter
 * starts a command, and it ended once the cursor is back behind a prompt seen
 * before, or one that looks like it (another folder), and stays there. It is a
 * guess, so whatever does not add up is `unsure`, never a wrong text. See
 * "The last command" in docs/terminal-ux.md.
 */

/** Output still coming can stop on something like a prompt for a moment. */
export const SETTLE_MS = 200;
const PROMPTS_KEPT = 10;
/** Lines entered since the last prompt: the command, then its answers to questions. */
const ENTERED_KEPT = 50;

interface Entered {
  prompt: string;
  line: IMarker;
  at: number;
}

interface Finished {
  command: string;
  start: IMarker;
  /** The prompt after it. */
  end: IMarker;
}

/** The last command, or why there is none to give. `gone`: its start was cleared, or left the scrollback. */
export type LastCommand =
  | { state: "known"; command: string; from: number; to: number }
  | { state: "none" | "running" | "unsure" | "gone" };

/** What a prompt starts with (`user@host`) and the sign it ends with. */
function shapeOf(prompt: string): string | null {
  const head = /^[^\w]*[\w.@-]+/.exec(prompt);
  const sign = /[$#%>❯➜λ»]\s*$/u.exec(prompt);
  return head && sign ? `${head[0]}\n${sign[0]}` : null;
}

/** The same prompt, or the same one in another folder. */
export function samePrompt(a: string, b: string): boolean {
  if (a === b) return true;
  const shape = shapeOf(a);
  return shape !== null && shape === shapeOf(b);
}

export class CommandWatch {
  private prompts: string[] = [];
  /** The prompt the line being typed started at. */
  private typingAt: string | null = null;
  private entered: Entered[] = [];
  private finished: Finished | "unsure" | "gone" | null = null;
  private settling: { timer: ReturnType<typeof setTimeout>; prompt: string; at: number } | null = null;
  /** A command SSIX typed before any prompt showed, and the row to look for it from. */
  private expected: { text: string; at: number; from: number } | null = null;
  private parsed: { dispose: () => void };

  constructor(
    private term: XTerm,
    /** A command ended, this long after the last Enter. */
    private onEnd: (ms: number) => void,
  ) {
    this.parsed = term.onWriteParsed(() => this.check());
  }

  /** Typed or pasted text on its way to the shell, not yet echoed. */
  input(data: string): void {
    if (!this.onShellScreen()) return;
    if (this.settling) this.end();
    // Ctrl+C and Ctrl+D leave the line: the next one starts at a new prompt.
    if (data === "\x03" || data === "\x04") {
      this.typingAt = null;
      return;
    }
    if (this.typingAt === null) {
      const prompt = this.leftOfCursor();
      if (prompt.trim()) this.typingAt = prompt;
    }
    // Line breaks between paste markers are text.
    if (data.startsWith("\x1b[200~") || !/[\r\n]/.test(data)) return;
    this.enter(this.typingAt ?? "", 0, Date.now());
    this.typingAt = null;
  }

  /** SSIX typed `text` in a shell that may not have shown its prompt yet. */
  expect(text: string): void {
    this.expected = { text, at: Date.now(), from: 0 };
  }

  /** The shell is gone: what ran in it never ends here. */
  reset(): void {
    this.stopSettling();
    this.entered.forEach((e) => e.line.dispose());
    this.entered = [];
    this.typingAt = null;
    this.expected = null;
  }

  dispose(): void {
    this.reset();
    this.forgetFinished();
    this.parsed.dispose();
  }

  last(): LastCommand {
    if (this.settling) this.end();
    if (this.entered.length > 0) return { state: "running" };
    const last = this.finished;
    if (last === null) return { state: "none" };
    if (typeof last === "string") return { state: last };
    const start = last.start.line;
    const to = last.end.line;
    if (start < 0 || to < 0) return { state: "gone" };
    // The screen was cleared or drawn over since: what is there is something else.
    if (start >= to || !this.lineAt(start).endsWith(last.command)) return { state: "unsure" };
    let from = start + 1;
    while (from < to && this.row(from)?.isWrapped) from++;
    return { state: "known", command: last.command, from, to };
  }

  private get buffer() {
    return this.term.buffer.normal;
  }

  /** Not in a full-screen program (vim, tmux), which draws a screen of its own. */
  private onShellScreen(): boolean {
    return this.term.buffer.active.type === "normal";
  }

  private row(y: number): IBufferLine | undefined {
    return this.buffer.getLine(y);
  }

  private get cursorRow(): number {
    return this.buffer.baseY + this.buffer.cursorY;
  }

  private firstRowOf(y: number): number {
    while (y > 0 && this.row(y)?.isWrapped) y--;
    return y;
  }

  private leftOfCursor(): string {
    const at = this.cursorRow;
    let text = this.row(at)?.translateToString(false, 0, this.buffer.cursorX) ?? "";
    for (let y = at; y > 0 && this.row(y)?.isWrapped; y--) text = (this.row(y - 1)?.translateToString(false) ?? "") + text;
    return text;
  }

  /** The line a row is part of, over all the rows it is wrapped on. */
  private lineAt(y: number): string {
    const first = this.firstRowOf(y);
    let text = this.row(first)?.translateToString(false) ?? "";
    let next = first + 1;
    for (; this.row(next)?.isWrapped; next++) text += this.row(next)!.translateToString(false);
    text = text.trimEnd();
    // zsh can write at the right edge of the prompt's line (RPROMPT): not typed.
    return next === first + 1 && text.length >= this.term.cols - 1 ? text.replace(/\s{4,}\S.*$/, "") : text;
  }

  private enter(prompt: string, offset: number, at: number): void {
    const line = this.term.registerMarker(offset);
    if (!line) return;
    this.entered.push({ prompt, line, at });
    while (this.entered.length > ENTERED_KEPT) this.entered.shift()!.line.dispose();
    this.remember(prompt);
  }

  private remember(prompt: string): void {
    if (!prompt.trim()) return;
    this.prompts = [...this.prompts.filter((p) => p !== prompt), prompt].slice(-PROMPTS_KEPT);
  }

  private check(): void {
    this.stopSettling();
    if (!this.onShellScreen()) return;
    this.findExpected();
    if (this.entered.length === 0) return;
    const prompt = this.leftOfCursor();
    if (!prompt.trim() || !this.prompts.some((known) => samePrompt(known, prompt))) return;
    this.settling = { prompt, at: Date.now(), timer: setTimeout(() => this.end(), SETTLE_MS) };
  }

  /** The command SSIX typed, once the shell shows it after a prompt. Echoed before one, it has nothing in front. */
  private findExpected(): void {
    const expected = this.expected;
    if (!expected) return;
    for (let y = expected.from; y <= this.cursorRow; y++) {
      if (this.row(y)?.isWrapped) continue;
      const line = this.lineAt(y);
      const prompt = line.slice(0, line.length - expected.text.length);
      if (!prompt.trim() || !line.endsWith(expected.text)) continue;
      this.enter(prompt, y - this.cursorRow, expected.at);
      this.expected = null;
      return;
    }
    expected.from = this.firstRowOf(this.cursorRow);
  }

  private stopSettling(): void {
    if (this.settling) clearTimeout(this.settling.timer);
    this.settling = null;
  }

  private end(): void {
    const { prompt, at } = this.settling!;
    this.stopSettling();
    const entered = this.entered;
    this.entered = [];
    this.remember(prompt);
    const latest = entered[entered.length - 1];
    // Lines entered after it answered its questions (sudo's password, "y").
    const first = entered.find((e) => samePrompt(e.prompt, prompt)) ?? latest;
    entered.forEach((e) => e !== first && e.line.dispose());
    const line = first.line.line < 0 ? null : this.lineAt(first.line.line);
    const typedAt = first.prompt.trimEnd();
    const command = line !== null && typedAt && line.startsWith(typedAt) ? line.slice(first.prompt.length).trim() : null;
    if (command === "") {
      // Enter on an empty line: the last command is still the one before.
      first.line.dispose();
      return;
    }
    this.forgetFinished();
    const end = this.term.registerMarker(this.firstRowOf(this.cursorRow) - this.cursorRow);
    if (command === null || !end) {
      first.line.dispose();
      end?.dispose();
      this.finished = line === null ? "gone" : "unsure";
    } else {
      this.finished = { command, start: first.line, end };
    }
    this.onEnd(at - latest.at);
  }

  private forgetFinished(): void {
    if (this.finished && typeof this.finished !== "string") {
      this.finished.start.dispose();
      this.finished.end.dispose();
    }
    this.finished = null;
  }
}

/** The watch of each open terminal, by session. Filled by the `command-watch` extension. */
export const commandWatches = new Map<string, CommandWatch>();

/** Commands typed for a session whose terminal is not there yet. */
const awaited = new Map<string, string>();

/** SSIX is about to type `text` in a new shell: its first line is the command to look for. */
export function expectCommand(sessionId: string, text: string): void {
  const command = text.split(/[\r\n]/, 1)[0].trim();
  const watch = commandWatches.get(sessionId);
  if (watch) watch.expect(command);
  else awaited.set(sessionId, command);
}

export function openCommandWatch(sessionId: string, term: XTerm, onEnd: (ms: number) => void): () => void {
  const watch = new CommandWatch(term, onEnd);
  commandWatches.set(sessionId, watch);
  const command = awaited.get(sessionId);
  if (command) watch.expect(command);
  awaited.delete(sessionId);
  return () => {
    watch.dispose();
    if (commandWatches.get(sessionId) === watch) commandWatches.delete(sessionId);
  };
}
