import type { Connection, ScriptPlatform, Script, Snippet } from "@/types";
import { planScriptRun } from "@/lib/scripts";
import { showToast } from "@/services/appToast";
import { keepRun } from "@/services/runHistory";
import { paletteShortcutLabel, preparePaste, stripControlChars, TAB_MESSAGE } from "@/services/snippets";
import { holdEnterInNextTerminal } from "@/services/terminalRegistry";
import { COMMAND_ID, openRunPanel, useScriptsStore } from "@/store/useScriptsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";

/** What can run: the command typed in the Run panel, or a saved item. */
export type Runnable =
  | { kind: "command" }
  | { kind: "snippet"; item: Snippet }
  | { kind: "script"; item: Script };

/**
 * In a terminal of its own per host, typed in one for the user to press Enter,
 * or with the output gathered per host.
 */
export type RunWhere = "terminal" | "typed" | "results";

export const runnableId = (runnable: Runnable): string =>
  runnable.kind === "command" ? COMMAND_ID : runnable.item.id;

/**
 * Where a run goes unless told otherwise: one host opens a terminal, several
 * show their results side by side. A script is sent to its interpreter, which
 * takes no terminal.
 */
export function defaultWhere(runnable: Runnable, hosts: number): RunWhere {
  return runnable.kind !== "script" && hosts === 1 ? "terminal" : "results";
}

/** The command's lines, less the blank ones around it and what would act on the shell. */
const linesOf = (command: string) => stripControlChars(command).trim().split(/\r\n|\r|\n/);

/** Why a terminal cannot run this command, or null. */
export function terminalProblem(command: string): string | null {
  return command.trim().includes("\t")
    ? "It has a tab, which a shell takes as a request to complete. Its results can be shown here instead."
    : null;
}

/** Why this command cannot be typed without running, or null. A new shell may not take pastes yet. */
export function typingProblem(command: string): string | null {
  const typed = preparePaste(command, false);
  if (!("error" in typed)) return null;
  return typed.error === TAB_MESSAGE
    ? "It has a tab, which a shell takes as a request to complete."
    : `It has several lines, and each would run as it is typed. Connect first, then paste it with ${paletteShortcutLabel()}.`;
}

/**
 * Whether `&& exit` can follow the command to close its shell after a success:
 * one line that is whole (no `&`, `|`, `;` or `\` at its end) and without a
 * `#` comment, which would swallow the `&& exit`, in a shell that reads it so
 * (Windows PowerShell 5 does not).
 */
export function canCloseOnSuccess(command: string, platform: ScriptPlatform): boolean {
  const lines = linesOf(command);
  return platform === "posix" && lines.length === 1 && !/[&|;\\]$/.test(lines[0]) && !/(^|[\s;&|()<>])#/.test(lines[0]);
}

/** What is typed in the new shell: each line with its Enter. */
export function terminalInput(command: string, closeOnSuccess: boolean): string {
  return `${linesOf(command).join("\r")}${closeOnSuccess ? " && exit" : ""}\r`;
}

export interface RunRequest {
  runnable: Runnable;
  hosts: Connection[];
  /** The command to send, its variables filled in. Unused for a script. */
  command: string;
  platform: ScriptPlatform;
  where: RunWhere;
  closeOnSuccess: boolean;
}

/** Run it, its results in the store, and keep it in the history once every host is done. */
async function runForResults({ runnable, hosts, command, platform }: RunRequest): Promise<void> {
  const steps = await useScriptsStore.getState().runScript(
    runnableId(runnable),
    planScriptRun(hosts, new Set(hosts.map((h) => h.id))),
    runnable.kind === "script" ? undefined : { body: command, platform },
  );
  if (steps.length > 0) await keepRun({ runnable, command, platform, steps });
}

/** Says the command never reached a new terminal on `host`: its session dropped as it opened. */
const notSent = (host: Connection) => (reason: string) =>
  showToast("error", `The command was not sent to ${host.name}: ${reason}`);

/** Run it: a terminal tab per host, or the results in the store. Or only type it, in a new tab. */
export function startRun(request: RunRequest): void {
  const { runnable, hosts, command, platform, where, closeOnSuccess } = request;
  if (where === "results") {
    void runForResults(request);
    return;
  }
  if (where === "typed") {
    const typed = preparePaste(command, false);
    if ("error" in typed) return showToast("error", typed.error);
    holdEnterInNextTerminal();
    for (const host of hosts) void useTerminalsStore.getState().connect(host, { mode: "tab", run: typed, onRunNotSent: notSent(host) });
    return;
  }
  const close = closeOnSuccess && canCloseOnSuccess(command, platform);
  const run = { text: terminalInput(command, close), closeOnSuccess: close };
  for (const host of hosts) void useTerminalsStore.getState().connect(host, { mode: "tab", run, onRunNotSent: notSent(host) });
  void keepRun({ runnable, command, platform, terminals: hosts });
  if (runnable.kind === "command") {
    showToast("success", "Keep this command?", {
      label: "Save…",
      description: "Save the command as a snippet",
      run: () => openRunPanel(hosts, { save: true }),
    });
  }
}
