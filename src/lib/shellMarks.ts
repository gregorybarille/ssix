import type { IMarker, Terminal as XTerm } from "@xterm/xterm";

/**
 * What a shell said about itself through OSC 7 and OSC 133, by session; see
 * "Shell integration" in docs/terminal-ux.md. Filled by the `shellIntegration`
 * terminal extension, read by the tab menu and the prompt keys.
 */
export interface ShellMarks {
  term: XTerm;
  /** The host of the first folder report: a report from another one comes from a shell started inside this one. */
  host?: string;
  /** The shell's folder, while it is on the session's own host. */
  folder?: string;
  /** Where the last prompts start, oldest first. */
  prompts: IMarker[];
  /** When the running command started (OSC 133;C). */
  commandStart?: number;
  /** When the shell last said a command ended. */
  commandEnd?: number;
}

export const shellMarks = new Map<string, ShellMarks>();

/**
 * Prompts kept per terminal. Every live marker costs work on each line that
 * leaves a full scrollback, so a flood would slow down with thousands.
 * shortcut: older prompts cannot be jumped to; raise it if someone needs more.
 */
export const PROMPTS_KEPT = 200;

/** The host and folder of an OSC 7 report, `file://host/path`; `null` for anything else. */
export function parseFolderReport(data: string): { host: string; folder: string } | null {
  const match = /^file:\/\/([^/]*)(\/.*)$/.exec(data);
  if (!match) return null;
  let folder = match[2];
  try {
    folder = decodeURIComponent(folder);
  } catch {
    // A `%` the shell did not encode: the path as sent.
  }
  return { host: match[1].toLowerCase(), folder };
}

/** Follow an OSC 7 report. */
export function noteFolder(marks: ShellMarks, data: string): void {
  const report = parseFolderReport(data);
  if (!report) return;
  marks.host ??= report.host;
  // `ssh` to another server from this shell: its folders are not on this connection.
  marks.folder = report.host === marks.host ? report.folder : undefined;
}

/** The folder the session's shell last reported, on the session's own host. */
export function shellFolder(sessionId: string): string | undefined {
  return shellMarks.get(sessionId)?.folder;
}

/** Remember a prompt starting at the cursor (OSC 133;A). */
export function notePrompt(marks: ShellMarks): void {
  const { term } = marks;
  // The prompts of the normal buffer: a full-screen program's rows are other lines.
  if (term.buffer.active.type !== "normal") return;
  const marker = term.registerMarker(0);
  if (!marker) return;
  marks.prompts = marks.prompts.filter((m) => !m.isDisposed);
  // Holding Enter writes the same prompt line over: one mark per line.
  if (marks.prompts.at(-1)?.line === marker.line) marks.prompts.pop()?.dispose();
  marks.prompts.push(marker);
  while (marks.prompts.length > PROMPTS_KEPT) marks.prompts.shift()?.dispose();
}

/**
 * Scroll the session's terminal to the prompt above (-1) or below (1) the top
 * row on screen. Below the last one, it goes back to the bottom. Returns
 * whether it moved to a prompt.
 */
export function jumpToPrompt(sessionId: string, direction: -1 | 1): boolean {
  const marks = shellMarks.get(sessionId);
  if (!marks) return false;
  const { term } = marks;
  const top = term.buffer.active.viewportY;
  const lines = marks.prompts.filter((m) => !m.isDisposed).map((m) => m.line);
  const target = direction < 0 ? lines.filter((line) => line < top).at(-1) : lines.find((line) => line > top);
  if (target === undefined) {
    if (direction > 0) term.scrollToBottom();
    return false;
  }
  term.scrollToLine(target);
  return true;
}
