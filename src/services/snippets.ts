import type { Snippet } from "@/types";
import { detectPlatform } from "@/lib/platform";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import { showToast } from "./appToast";
import { acceptsBracketedPaste, handKeyboardTo, inputSessionId, isLiveShell, writeToSession } from "./terminalRegistry";

/**
 * A `{{variable}}`: a name that starts with a letter or `_` and goes on with
 * letters, digits, `_` or `-`, with optional spaces inside the braces, all on
 * one line. Names are case-sensitive.
 *
 * Anything else stays literal text, so an unclosed `{{` and the templates of
 * other tools (`docker ps --format '{{.Names}}'`, `{{json .}}`) paste as
 * written.
 *
 * Backslashes right in front of a variable pair up: `\\` is one backslash, and
 * one left over keeps the braces literal, for a template word that looks like
 * a name. So `\{{end}}` pastes `{{end}}`, and `C:\Users\\{{user}}` pastes one
 * backslash and the value. Backslashes anywhere else are plain text: the second
 * alternative takes such a run in one go, so a long one stays linear.
 */
const PLACEHOLDER = /(\\*)\{\{[ \t]*([\p{L}_][\p{L}\p{N}_-]*)[ \t]*\}\}|\\+/gu;

/** Control characters other than tab and line breaks. */
const CONTROL_CHARS = /[^\P{Cc}\t\r\n]/gu;

/** The text without what would act on a shell rather than land on its prompt. */
export function stripControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, "");
}

/** The variables of a command, each once, in order of first appearance. */
export function snippetVariables(command: string): string[] {
  const names = new Set<string>();
  for (const [, backslashes, name] of command.matchAll(PLACEHOLDER)) {
    if (name && backslashes.length % 2 === 0) names.add(name);
  }
  return [...names];
}

/**
 * The command with every variable replaced by its value and escapes resolved.
 * One pass: a value containing `{{x}}` is not expanded again. A variable with
 * no value (or an empty one) stays as written, which is what the preview shows.
 */
export function fillVariables(command: string, values: ReadonlyMap<string, string>): string {
  return command.replace(PLACEHOLDER, (whole: string, backslashes: string, name?: string) => {
    if (!name) return whole;
    const braces = whole.slice(backslashes.length);
    const text = backslashes.length % 2 === 0 ? values.get(name) || braces : braces;
    return "\\".repeat(Math.floor(backslashes.length / 2)) + text;
  });
}

/**
 * The command with a plain word in place of each variable, of the same length so
 * that a place in one is the same place in the other: for a check of the shell
 * code, which would take the braces for its own.
 */
export function maskVariables(command: string): string {
  return command.replace(PLACEHOLDER, (whole: string, backslashes: string, name?: string) =>
    name && backslashes.length % 2 === 0 ? backslashes + "v".repeat(whole.length - backslashes.length) : whole,
  );
}

export const NO_TERMINAL_MESSAGE =
  "There is no live terminal to paste into. Connect to a host, or go back to Terminals and pick a tab that is connected.";

export const LOGIN_PROMPT_MESSAGE =
  "This terminal is waiting for an answer to its login prompt, and a snippet is not one. Answer it, then try again.";

export const RECONNECTING_MESSAGE =
  "This terminal has lost its connection, and what is sent to it now would be lost. Try again once it is back.";

export const CONNECTING_MESSAGE =
  "This terminal is still connecting. Try again once its shell is up.";

export const ENDED_MESSAGE =
  "The shell in this terminal has ended, so there is nothing to paste into. Connect to the host again, or pick a tab that is connected.";

export const SEVERAL_LINES_MESSAGE =
  "Nothing was pasted: this snippet has several lines, and the program in this terminal has not asked for bracketed paste, so each line would run as soon as it arrived. Put the command on one line (a && b), or use a shell with bracketed paste (bash 5.1 or later, zsh, fish).";

export const TAB_MESSAGE =
  "Nothing was pasted: this snippet has a tab, and the program in this terminal has not asked for bracketed paste, so the shell would take the tab as a request to complete, which can change the text or swallow what follows. Replace the tab with spaces, or use a shell with bracketed paste (bash 5.1 or later, zsh, fish).";

/**
 * The bytes to send so that pasting runs nothing, or why that cannot be done.
 * A newline is never added.
 *
 * - Blank lines around the command go, so `uptime\n` does not run itself.
 *   Spaces at its end stay: `kubectl logs ` is a command to finish by hand.
 * - Control characters go, or `\x1b[201~` would end the bracketed paste early
 *   and the lines after it would run; `\x03` or `\x04` would act on the shell.
 * - With `bracketed`, the program has asked to receive pastes between
 *   `\x1b[200~` and `\x1b[201~` and treats line breaks in between as text.
 *   They are sent as `\r`, as xterm's own paste does.
 * - Without it, a line break is the same as pressing Enter, so several lines
 *   cannot be pasted safely. Joining them would change the command. A tab asks
 *   the shell to complete, which can change the text or swallow what follows,
 *   so it is refused as well.
 */
export function preparePaste(
  command: string,
  bracketed: boolean,
): { text: string } | { error: string } {
  const lines = stripControlChars(command).split(/\r\n|\r|\n/);
  let start = 0;
  let end = lines.length;
  while (end - start > 1 && !lines[end - 1].trim()) end--;
  while (end - start > 1 && !lines[start].trim()) start++;
  const kept = lines.slice(start, end);
  if (bracketed) return { text: `\x1b[200~${kept.join("\r")}\x1b[201~` };
  if (kept.length > 1) return { error: SEVERAL_LINES_MESSAGE };
  if (kept[0].includes("\t")) return { error: TAB_MESSAGE };
  return { text: kept[0] };
}

/** Why no pane of the terminal on screen can take a paste right now. */
export function noTargetMessage(): string {
  if (useViewStore.getState().view !== "terminals") return NO_TERMINAL_MESSAGE;
  const { tabs, activeTabId } = useTerminalsStore.getState();
  const panes = tabs.find((tab) => tab.id === activeTabId)?.panes ?? [];
  const { prompts } = useAuthPromptStore.getState();
  if (panes.some((pane) => prompts[pane.sessionId])) return LOGIN_PROMPT_MESSAGE;
  if (panes.some((pane) => pane.reconnect)) return RECONNECTING_MESSAGE;
  if (panes.some((pane) => pane.retrying)) return CONNECTING_MESSAGE;
  if (panes.some((pane) => pane.ended)) return ENDED_MESSAGE;
  return NO_TERMINAL_MESSAGE;
}

type PastePlan = { sessionId: string; text: string } | { error: string };

/** Where a command would go and as what, or why it cannot be pasted right now. */
export function planPaste(command: string): PastePlan {
  const sessionId = inputSessionId();
  if (!sessionId) return { error: noTargetMessage() };
  const prepared = preparePaste(command, acceptsBracketedPaste(sessionId));
  return "error" in prepared ? prepared : { sessionId, text: prepared.text };
}

/** Paste a command into the terminal last used, going to it first; a toast says why it cannot be. */
export function pasteInTerminal(command: string): void {
  useViewStore.getState().setView("terminals", () => {
    const plan = planPaste(command);
    if ("error" in plan) return showToast("error", plan.error);
    if (!writeToSession(plan.sessionId, plan.text)) return showToast("error", noTargetMessage());
    // Once it is on screen: a hidden terminal takes no focus.
    requestAnimationFrame(() => handKeyboardTo(plan.sessionId));
  });
}

/** Whether a snippet has a terminal to go to: a shell up in some tab. */
export function hasLiveShell(): boolean {
  return useTerminalsStore.getState().tabs.some((tab) => tab.panes.some(isLiveShell));
}

/** AND-matched tokens (from `tokenize` in `search.ts`) over name, command and tags. */
export function snippetMatches(snippet: Pick<Snippet, "name" | "command"> & { tags?: string[] }, tokens: string[]): boolean {
  const haystack = [snippet.name, snippet.command, ...(snippet.tags ?? [])]
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** The palette's shortcut (`mod+shift+s` in `useGlobalShortcuts`) as the user types it. */
export function paletteShortcutLabel(): string {
  return detectPlatform() === "macos" ? "Cmd+Shift+S" : "Ctrl+Shift+S";
}
