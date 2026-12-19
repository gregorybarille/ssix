import type { IBufferLine, IMarker, Terminal as XTerm } from "@xterm/xterm";

/**
 * Which command ran last in a terminal, where its output is and when it ended,
 * told from the screen alone: nothing is set up on the server.
 *
 * What is left of the cursor when the user starts typing is the prompt. Enter
 * starts a command, and it ended once the cursor is back behind a prompt seen
 * before, or one that looks like it (another folder), and stays there. It is a
 * guess, so whatever does not add up is `unsure`, never a wrong text: above all
 * a second line entered before the prompt was seen again, which can be an
 * answer, the rest of the command or another one. See "The last command" in
 * docs/terminal-ux.md.
 */

/** Output still coming can stop on something like a prompt for a moment. */
export const SETTLE_MS = 200;
const PROMPTS_KEPT = 10;
/** Lines entered since the last prompt: the command, then its answers to questions. */
const ENTERED_KEPT = 50;
/** A prompt is no longer than this: one endless line (minified JSON) is not read whole at each write. */
const PROMPT_ROWS = 10;
/** Nor than this: the patterns below slow down with the square of the text, which the server chooses. */
const PROMPT_CHARS = 500;
/** Rows looked through for zsh's and fish's sign, over a prompt of several lines. */
const SIGN_ROWS = 5;
/** A prompt shorter than this is not looked for at the end of other text: "$ " ends too much. */
const PROMPT_AFTER_TEXT = 6;

interface Entered {
  prompt: string;
  /** How much text was on the line before the prompt: output with no line break at its end. */
  before: number;
  /** What was typed there, or null once a key edited it (Tab, an arrow, a backspace). */
  text: string | null;
  line: IMarker;
  at: number;
  /** Several lines went at once. */
  several: boolean;
  /** `CommandWatch.line` as it was entered. */
  byHand: string | null;
  /** See `CommandWatch.notTyped`. */
  notTyped: boolean;
  /** It has a `!!`, a `$TOKEN`…: a key as plain as Tab or a space can put what they stand for there. */
  expands: boolean;
}

/** A command the user entered, as the screen shows it. */
export interface TypedByUser {
  command: string;
  /** Each character was typed: none came from Tab. */
  byHand: boolean;
  /** When it was entered. */
  at: number;
}

/**
 * Tab, and keys that only move back or delete. Any other can bring text back that
 * was not to be kept: Up, Ctrl+R, a yank, Right arrow on a shell's own suggestion.
 */
const EDITS = /^(\t|[\x01\x02\x08\x0b\x15\x17\x7f]|\x1b[[O][DH]|\x1b\[[13]~)$/;

interface Finished {
  command: string;
  start: IMarker;
  /** The prompt after it, or its own last line when that has no line break. */
  end: IMarker;
  /** That last line. */
  tail?: string;
}

interface PromptFound {
  prompt: string;
  /** How much text is on its line before it. */
  before: number;
  /** That text can as well be the start of a new prompt: `(venv) me@web:~$ `. */
  unsure?: boolean;
}

/** The last command, or why there is none to give. `gone`: its start was cleared, or left the scrollback. */
export type LastCommand =
  | { state: "known"; command: string; from: number; to: number; tail?: string }
  | { state: "none" | "running" | "unsure" | "gone" };

const SIGN = /[$#%>❯➜λ»✗✘✔]\s*$/u;

/** oh-my-zsh's own theme, which ends with no sign: `➜  folder git:(branch) ✗ `. */
const ROBBYRUSSELL = /^➜ {2}\S+( git:\([^)]*\))?( ✗)? $/u;

/** What a prompt starts with (`user@host`) and the sign it ends with. */
function shapeOf(prompt: string): string | null {
  if (ROBBYRUSSELL.test(prompt)) return "➜";
  const head = /^[^\w]*[\w.@-]+/.exec(prompt);
  const sign = SIGN.exec(prompt);
  if (!head || !sign) return null;
  // The sign is there before, too: a prompt, and a command typed behind it that ends like one.
  if (prompt.slice(0, sign.index).includes(`${sign[0][0]} `)) return null;
  return `${head[0]}\n${sign[0]}`;
}

/** The same prompt, or the same one in another folder. */
export function samePrompt(a: string, b: string): boolean {
  if (a === b) return true;
  const shape = shapeOf(a);
  return shape !== null && shape === shapeOf(b);
}

/**
 * Whether `left` can be output with no line break and then `known`, with the
 * clock moved or in another folder: `1.2.3$ `. A prompt that names its user, or
 * its shell, where the known one does not is one of its own.
 */
export function canEndWith(left: string, known: string): boolean {
  const bare = (p: string) => p.replace(/^\([\w./ -]+\) /, "").replace(/\d{1,2}/g, "0");
  const a = bare(left);
  const b = bare(known);
  if (a === b || (!b.includes("@") && /^(\W?[\w.-]+@[\w.-]+|\w*sh-0)/.test(a))) return false;
  if (a.endsWith(b)) return true;
  const name = /[a-z][\w.@-]{2,}/i.exec(b)?.[0] ?? /[~/]/.exec(b)?.[0];
  if (!name || !a.includes(name) || SIGN.exec(a)?.[0] !== SIGN.exec(b)?.[0]) return false;
  const [x, y] = [a.slice(0, a.indexOf(name)), b.slice(0, b.indexOf(name))];
  // Only the folder above changed, in a prompt that is a path: `~/src $ ` and `~/proj/src $ `.
  return x !== y && !(y.endsWith("/") && x.startsWith(y) && x.endsWith("/"));
}

/**
 * Whether text first typed at while a command ran can be a new shell's prompt
 * (`sudo -i`): not a question, a percentage, nor the `> ` and `for> ` of a command that goes on.
 */
function shellLike(prompt: string): boolean {
  if (!/\s$/.test(prompt) || /(^|[^\p{L}\d-])[\d.]+%\s*$/u.test(prompt) || /^[\w\s.>]*>\s*$/.test(prompt) || /[?:]\s*\S?\s*$/.test(prompt)) return false;
  return shapeOf(prompt) !== null || SIGN.test(prompt);
}

/**
 * Whether the shell reads part of `command` as an earlier one: `^old^new` at its
 * start, or a `!` with something behind it (`!!`, `!$`) outside single quotes
 * and not escaped. `awk '!seen[$0]++'` runs as it is written.
 */
function recalls(command: string): boolean {
  if (command.startsWith("^")) return true;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\" && quote !== "'") i++;
    else if ((c === "'" || c === '"') && (quote === "" || quote === c)) quote = quote ? "" : c;
    // Known limit: tcsh expands `!` inside single quotes too, which this reads as left alone.
    else if (c === "!" && quote !== "'" && /[^\s=("']/.test(command[i + 1] ?? " ")) return true;
  }
  return false;
}

/** The same, for a prompt with no space at its end: `router#`, `C:\\Users\\me>`. */
const isShells = (prompt: string) => shellLike(`${prompt} `);

export class CommandWatch {
  private prompts: string[] = [];
  /** The prompt the line being typed started at. */
  private typingAt: { prompt: string; before: number } | null = null;
  /** What was typed on that line; see `Entered.text`. */
  private typed: string | null = "";
  /** The same, with a backspace followed: null once anything else edited it. */
  private line: string | null = "";
  /** Some of that line came from SSIX (with a snippet's values, say) or from the shell's history. */
  private notTyped = false;
  /** See `Entered.expands`. */
  private expands = false;
  /** The prompt of the connection's own shell, not of one reached from it. */
  private home: string | null;
  private entered: Entered[] = [];
  private finished: Finished | "unsure" | "gone" | null = null;
  private settling: (PromptFound & { timer: ReturnType<typeof setTimeout>; at: number }) | null = null;
  /** A command SSIX typed before any prompt showed, and the row to look for it from. */
  private expected: { text: string; several: boolean; at: number; from: number; notEntered?: string } | null = null;
  private parsed: { dispose: () => void };

  constructor(
    private term: XTerm,
    /** A command ended, this long after the last Enter. `typed`: what may be remembered of it. */
    private onEnd: (ms: number, typed?: TypedByUser) => void,
    /** The shell was followed in another window until now: whose prompt this is cannot be told. */
    midway = false,
  ) {
    this.home = midway ? "" : null;
    this.parsed = term.onWriteParsed(() => this.check());
  }

  /** Typed or pasted text on its way to the shell, not yet echoed. `ours`: SSIX writes it, a snippet say. */
  input(data: string, ours = false): void {
    if (!this.onShellScreen()) return;
    if (this.settling) this.end();
    // Entered before the prompt showed: as if SSIX had sent the Enter too.
    if (this.expected?.notEntered !== undefined) {
      if (data === "\r" && this.typed === "") {
        this.expected = { ...this.expected, notEntered: undefined, at: Date.now() };
        return;
      }
      // It went elsewhere, to a password question say: a later line that ends like it is not it.
      this.expected = null;
    }
    // Ctrl+C leaves the line: the next one starts at a new prompt.
    if (data === "\x03") {
      this.startLine();
      return;
    }
    // Ctrl+D leaves an empty one, and deletes a character in any other.
    if (data === "\x04") {
      if (this.typed) this.typed = null;
      if (this.line) this.line = null;
      return;
    }
    const text = data.replace(/^\x1b\[200~([^]*)\x1b\[201~$/, "$1").replace(/[\r\n]+$/, "");
    if (/[!^$`]/.test(text)) this.expands = true;
    if (ours || (/\p{Cc}/u.test(text) && !EDITS.test(data))) this.notTyped = true;
    if (this.typed !== null) this.typed = /\p{Cc}/u.test(text) ? null : this.typed + text;
    this.line = this.lineAfter(data, text);
    if (this.typingAt === null) {
      const left = this.leftOfCursor(Infinity);
      if (left.trim()) this.typingAt = this.promptIn(left) ?? { prompt: left.length > PROMPT_CHARS ? "" : left, before: 0 };
    }
    // Line breaks between paste markers are text.
    if (data.startsWith("\x1b[200~") || !/[\r\n]/.test(data)) return;
    const several = /[\r\n]/.test(data.replace(/(\r\n|\r|\n)$/, ""));
    const { prompt, before } = this.typingAt ?? { prompt: "", before: 0 };
    this.enter({ prompt, before, text: this.typed, at: Date.now(), several, byHand: this.line, notTyped: this.notTyped, expands: this.expands }, 0);
    this.startLine();
  }

  private startLine(): void {
    this.typingAt = null;
    this.typed = "";
    this.line = "";
    this.notTyped = false;
    this.expands = false;
  }

  /** The line once `data` is typed at its end, `text` being what it holds to show. */
  private lineAfter(data: string, text: string): string | null {
    if (this.line === null) return null;
    if (data === "\x7f") return [...this.line].slice(0, -1).join("");
    if (data === "\x15") return "";
    return /\p{Cc}/u.test(text) ? null : this.line + text;
  }

  /** A suggestion a server had a part in was typed on the line. */
  tookFromServer(): void {
    this.line = null;
  }

  /**
   * What is typed behind the prompt, the cursor at its end, and how many cells
   * are free after it. Null when the screen does not show just that: typing a
   * password, the echo still to come, a shell that writes there itself.
   */
  typedLine(): { text: string; room: number } | null {
    if (!this.line || !this.typingAt || this.notTyped || this.entered.length > 0 || !this.onShellScreen()) return null;
    const { prompt, before } = this.typingAt;
    // With a command of SSIX's still to show, what looks like a prompt can be its program's.
    if (!this.prompts.some((known) => samePrompt(known, prompt)) && (this.expected || !shellLike(prompt))) return null;
    if (this.leftOfCursor().slice(before) !== prompt + this.line) return null;
    const after = this.row(this.cursorRow)?.translateToString(true, this.buffer.cursorX) ?? "";
    let room = this.term.cols - this.buffer.cursorX;
    if (after.trim()) {
      // zsh can write at the right edge of the prompt's line (RPROMPT).
      const gap = after.search(/\S/);
      if (gap < 4 || after.length < room - 1) return null;
      room = gap - 1;
    }
    return room > 0 ? { text: this.line, room } : null;
  }

  /** SSIX typed `text` in a shell that may not have shown its prompt yet. */
  expect(text: string): void {
    const [first, ...more] = text.split(/[\r\n]+/).filter((line) => line.trim());
    const notEntered = /[\r\n]$/.test(text) ? undefined : text;
    if (first) this.expected = { text: first.trim(), several: more.length > 0, at: Date.now(), from: 0, notEntered };
  }

  /** The shell is gone: what ran in it never ends here. */
  reset(): void {
    this.stopSettling();
    this.entered.forEach((e) => e.line.dispose());
    this.entered = [];
    this.startLine();
    this.expected = null;
    this.home = null;
  }

  dispose(): void {
    this.reset();
    this.forgetFinished();
    this.parsed.dispose();
  }

  /** What `last()` says, without ending a command whose prompt is still settling. */
  lastState(): LastCommand["state"] {
    return this.settling ? "running" : this.last().state;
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
    return { state: "known", command: last.command, from, to, tail: last.tail };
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

  /**
   * A row's text, as part of its line: a wide character (CJK) that did not fit at
   * the row's end went to the next row, and left an empty cell there that nobody typed.
   */
  private rowText(y: number): string {
    const row = this.row(y);
    const text = row?.translateToString(false) ?? "";
    const pushedOn = this.row(y + 1)?.isWrapped && this.row(y + 1)!.getCell(0)?.getWidth() === 2;
    // Only a real empty cell: the right half of a wide character at the end has no chars either.
    const end = row?.getCell(this.term.cols - 1);
    return pushedOn && end?.getWidth() === 1 && !end.getChars() ? text.slice(0, -1) : text;
  }

  /** What is left of the cursor on its line, from at most `rows` rows up. */
  private leftOfCursor(rows = PROMPT_ROWS): string {
    const at = this.cursorRow;
    let text = this.row(at)?.translateToString(false, 0, this.buffer.cursorX) ?? "";
    for (let y = at; y > 0 && at - y < rows && this.row(y)?.isWrapped; y--) text = this.rowText(y - 1) + text;
    return text;
  }

  /** The line a row is part of, over all the rows it is wrapped on. */
  private lineAt(y: number): string {
    const first = this.firstRowOf(y);
    let text = this.rowText(first);
    let next = first + 1;
    for (; this.row(next)?.isWrapped; next++) text += this.rowText(next);
    text = text.trimEnd();
    // zsh can write at the right edge of the prompt's line (RPROMPT): not typed.
    return next === first + 1 && text.length >= this.term.cols - 1 ? text.replace(/\s{4,}\S.*$/, "") : text;
  }

  /** The known prompt at the end of `left`, alone or after output with no line break at its end. */
  private promptIn(left: string): PromptFound | null {
    if (!left.trim()) return null;
    if (left.length <= PROMPT_CHARS && this.prompts.some((known) => samePrompt(known, left))) return { prompt: left, before: 0 };
    const [known] = this.prompts
      .filter((p) => p.length >= PROMPT_AFTER_TEXT && left.endsWith(p) && shellLike(p))
      .sort((a, b) => b.length - a.length);
    if (!known) return null;
    const before = left.length - known.length;
    // What ends in a sign (`}` of JSON) is output. A word, a space or `[this]` can belong to the prompt.
    const text = left.slice(0, before);
    // A Python environment: `(venv) `.
    if (/^\([\w./ -]+\) $/.test(text)) return { prompt: left, before: 0 };
    const output = /[^\s\p{L}\p{N}_.@-]$/u.test(text) && !/^[[(][^,"{]*$/.test(text);
    return output ? { prompt: known, before } : { prompt: left, before: 0, unsure: true };
  }

  private enter(entry: Omit<Entered, "line">, offset: number): void {
    // On the line's first row: xterm drops a marker on a row that a wider window joins to the one above.
    const line = this.term.registerMarker(this.firstRowOf(this.cursorRow + offset) - this.cursorRow);
    if (!line) return;
    // While a command runs, only what looks like a shell's prompt is one.
    // Nor is a pager's `:`, or what may be output and the prompt.
    const atShell = this.entered.length === 0 && (this.prompts.length === 0 || !/^\W*[:：]\s*$/u.test(entry.prompt));
    if (!this.maybeOutput(entry.prompt, line) && (atShell || shellLike(entry.prompt))) this.remember(entry.prompt);
    if (isShells(entry.prompt)) this.home ??= entry.prompt;
    this.entered.push({ ...entry, line });
    while (this.entered.length > ENTERED_KEPT) this.entered.shift()!.line.dispose();
  }

  /** Output with no line break and the prompt behind it, for all that shows. */
  private maybeOutput(prompt: string, line: IMarker): boolean {
    const found = this.promptIn(prompt);
    if (found) return found.unsure === true;
    if (!this.prompts.some((known) => canEndWith(prompt, known))) return false;
    // Enter on an empty line prints nothing: what shows again is the prompt.
    const previous = this.entered[this.entered.length - 1];
    return !(previous?.text === "" && previous.prompt === prompt && previous.line.line !== line.line);
  }

  /** A password: typed at a question of its own, and nothing of it shows. */
  private isHidden({ prompt, line, text, several }: Entered, previous: Entered): boolean {
    if (text === "" || several || line.line < 0 || previous.line.line < 0 || !/[:：]\s*$/u.test(prompt)) return false;
    // Typed before the server answered, the cursor is still on the line entered before.
    if (this.firstRowOf(line.line) === this.firstRowOf(previous.line.line)) return false;
    return this.lineAt(line.line) === prompt.trimEnd();
  }

  private remember(prompt: string): void {
    if (!prompt.trim() || prompt.length > PROMPT_CHARS) return;
    this.prompts = [...this.prompts.filter((p) => p !== prompt), prompt].slice(-PROMPTS_KEPT);
  }

  private check(): void {
    this.stopSettling();
    if (!this.onShellScreen()) return;
    this.findExpected();
    if (this.entered.length === 0) return;
    const found = this.promptIn(this.leftOfCursor());
    if (!found) return;
    this.settling = { ...found, at: Date.now(), timer: setTimeout(() => this.end(), SETTLE_MS) };
  }

  /** The command SSIX typed, once the shell shows it after a prompt. Echoed before one, it has nothing in front. */
  private findExpected(): void {
    const expected = this.expected;
    if (!expected) return;
    if (expected.notEntered !== undefined) {
      // As if typed there: the user's Enter comes later. A suggestion can show behind the cursor.
      const left = this.leftOfCursor(Infinity);
      const prompt = left.slice(0, -expected.notEntered.length);
      if (!prompt.trim() || !left.endsWith(expected.notEntered)) return;
      this.typingAt = { prompt, before: 0 };
      this.typed = expected.notEntered;
      this.notTyped = true;
      this.expected = null;
      return;
    }
    for (let y = expected.from; y <= this.cursorRow; y++) {
      if (this.row(y)?.isWrapped) continue;
      const line = this.lineAt(y);
      const prompt = line.slice(0, line.length - expected.text.length);
      if (!prompt.trim() || !line.endsWith(expected.text)) continue;
      this.enter({ prompt, before: 0, at: expected.at, text: expected.text, several: expected.several, byHand: null, notTyped: true, expands: false }, y - this.cursorRow);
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
    const { prompt, before, unsure, at } = this.settling!;
    this.stopSettling();
    const entered = this.entered;
    this.entered = [];
    // Keys a program took (`q` in a pager) are no part of the next command.
    this.typingAt = null;
    if (this.typed) this.typed = null;
    this.line = "";
    this.notTyped = false;
    this.expands = false;
    const latest = entered[entered.length - 1];
    // The last line entered at this prompt: one before it was in another shell (`sudo -i`).
    const first = entered.filter((e) => samePrompt(e.prompt, prompt)).pop() ?? entered[0];
    const after = entered.slice(entered.indexOf(first) + 1);
    const alone = !first.several && after.every((e, i) => this.isHidden(e, after[i - 1] ?? first));
    entered.forEach((e) => e !== first && e.line.dispose());
    const line = first.line.line < 0 ? null : this.lineAt(first.line.line).slice(first.before);
    const typedAt = first.prompt.trimEnd();
    const behind = line !== null && typedAt && line.startsWith(typedAt) ? line.slice(first.prompt.length) : null;
    const shown = behind?.trim() ?? null;
    // A line typed and erased with backspaces is as empty as one never typed in. Not
    // one SSIX typed: `byHand` does not hold that text, so it can be empty with text on the line.
    const text = first.text ?? (first.byHand === "" && !first.notTyped ? "" : null);
    // Enter on an empty line prints nothing: what shows again is the prompt.
    const sure = !unsure || (entered.length === 1 && text === "" && shown === "" && first.prompt === prompt);
    if (sure) this.remember(prompt);
    // What was typed plainly must be what is read there.
    const asTyped = text === null ? shown !== "" : text.trim() === shown;
    // `!!` and `^old^new` stay on the line, and the shell prints what it stands for.
    const command = sure && alone && asTyped && !recalls(shown ?? "") ? shown : null;
    if (command === "" && entered.length === 1) {
      // Enter on an empty line: the last command is still the one before.
      first.line.dispose();
      return;
    }
    this.forgetFinished();
    const { row, tail } = this.endOfOutput(before > 0 ? prompt : null, first.line.line);
    const end = this.term.registerMarker(row - this.cursorRow);
    if (!command || !end) {
      first.line.dispose();
      end?.dispose();
      this.finished = line === null ? "gone" : "unsure";
    } else {
      this.finished = { command, start: first.line, end, tail };
    }
    // Not one that starts with a space, as shells have it. Behind another prompt,
    // some of it can have been typed before that one showed, and be missing here.
    const ofShell = !first.notTyped && isShells(first.prompt) && samePrompt(first.prompt, prompt);
    const byHand = first.byHand?.trim() === command;
    // What a server completed is kept for that server only, so not from one reached
    // through it (`ssh`). Wide gaps are a prompt's right part.
    const sound = byHand || (!first.expands && !/\s{4}/.test(command ?? "") && samePrompt(first.prompt, this.home ?? ""));
    const keep = command && !/^\s/.test(behind!) && ofShell && sound;
    this.onEnd(at - latest.at, keep ? { command, byHand, at: first.at } : undefined);
  }

  /** The row the prompt after a command is on, or that of the output's last line when no line break ends it. */
  private endOfOutput(promptAfterText: string | null, start: number): { row: number; tail?: string } {
    const row = this.firstRowOf(this.cursorRow);
    if (promptAfterText !== null) return { row, tail: this.leftOfCursor(Infinity).slice(0, -promptAfterText.length) };
    // zsh then writes a `%` in reverse (`#` for root), fish a `⏎`, and spaces up to the
    // edge, so that the prompt gets a line of its own.
    for (let y = row - 1; y > start && y >= row - SIGN_ROWS; y--) {
      const text = this.row(y)?.translateToString(true) ?? "";
      const at = text.length < this.term.cols - 1 ? -1 : text.search(/[%#⏎]\s*$/u);
      const cell = at < 0 ? undefined : this.row(y)!.getCell(at);
      if (!cell || (cell.getChars() !== "⏎" && !cell.isInverse())) continue;
      const top = this.firstRowOf(y);
      let tail = this.row(y)!.translateToString(false, 0, at);
      for (let up = y - 1; up >= top; up--) tail = this.row(up)!.translateToString(false) + tail;
      return top > start && tail ? { row: top, tail } : { row };
    }
    return { row };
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

/** Sessions taken from another window, whose terminal is not there yet. */
const moved = new Set<string>();

/** The session's terminal comes from another window. */
export function expectMoved(sessionId: string): void {
  moved.add(sessionId);
}

/** SSIX is about to type `text` in a new shell. */
export function expectCommand(sessionId: string, text: string): void {
  const watch = commandWatches.get(sessionId);
  if (watch) watch.expect(text);
  else awaited.set(sessionId, text);
}

export function openCommandWatch(sessionId: string, term: XTerm, onEnd: (ms: number, typed?: TypedByUser) => void): () => void {
  const watch = new CommandWatch(term, onEnd, moved.delete(sessionId));
  commandWatches.set(sessionId, watch);
  const command = awaited.get(sessionId);
  if (command) watch.expect(command);
  awaited.delete(sessionId);
  return () => {
    watch.dispose();
    if (commandWatches.get(sessionId) === watch) commandWatches.delete(sessionId);
  };
}
