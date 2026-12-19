import type { Connection, RunRecord, ScriptPlatform, ScriptResult } from "@/types";
import { errorMessage } from "@/lib/errors";
import { log } from "@/lib/log";
import type { ScriptRunStep } from "@/lib/scripts";
import type { Runnable } from "@/services/run";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { openRunPanel, useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";

interface Ran {
  runnable: Runnable;
  /** The command typed, for one that is not saved. */
  command: string;
  platform: ScriptPlatform;
  /** Its hosts, when it ran in a terminal on each. */
  terminals?: Connection[];
  /** Its hosts and their results, when it did not. */
  steps?: ScriptRunStep[];
}

/** What the history keeps of each stream, in UTF-8 bytes (`STREAM_KEPT` in run_history.rs). */
const STREAM_KEPT = 128 * 1024;

/**
 * The start of `text` the history may keep, so as not to send it all: as many
 * UTF-16 units as it keeps bytes, never fewer than it keeps, and no half of a pair.
 */
function kept(text: string): string {
  if (text.length <= STREAM_KEPT) return text;
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[STREAM_KEPT - 1]) ? STREAM_KEPT - 1 : STREAM_KEPT);
}

/** A host's result with no more output than the history keeps. */
function cutForHistory(result: ScriptResult): ScriptResult {
  const stdout = kept(result.stdout);
  const stderr = kept(result.stderr);
  const cut = stdout !== result.stdout || stderr !== result.stderr;
  return cut ? { ...result, stdout, stderr, truncated: true } : result;
}

/** Keep a run in the history. A failure is logged: the run itself went well or not on its own. */
export async function keepRun({ runnable, command, platform, terminals, steps = [] }: Ran): Promise<void> {
  const saved = runnable.kind === "command" ? undefined : runnable.item;
  try {
    await useRunHistoryStore.getState().recordRun({
      snippet_id: saved?.id,
      name: saved?.name,
      // As saved, not as sent: a variable's value can be a password.
      command: runnable.kind === "snippet" ? runnable.item.command : runnable.kind === "script" ? runnable.item.body : command,
      platform: runnable.kind === "script" ? runnable.item.platform : platform,
      interpreter: runnable.kind === "script" ? runnable.item.interpreter : undefined,
      terminal: !!terminals,
      hosts: terminals
        ? terminals.map((c) => ({ connection_id: c.id, connection_name: c.name }))
        : steps.map((s) => ({
            connection_id: s.connectionId,
            connection_name: s.connectionName,
            result: s.result && cutForHistory(s.result),
            error: s.error?.message,
          })),
    });
  } catch (err) {
    log.warn("runs", `Could not keep the run in the history: ${errorMessage(err)}`);
  }
}

/** The snippet a run was of, if it is still saved. */
const savedItem = (run: RunRecord) =>
  [...useSnippetsStore.getState().snippets, ...useScriptsStore.getState().scripts].find((s) => s.id === run.snippet_id);

/** Whether a run can be asked for again: "unknown" while the saved snippets are not read. */
export function runAgainState(run: RunRecord, snippetsRead: boolean): "yes" | "deleted" | "unknown" {
  if (!run.snippet_id || savedItem(run)) return "yes";
  return snippetsRead ? "deleted" : "unknown";
}

/** The start of a command the list of runs has, in characters (`PREVIEW_CHARS` in run_history.rs). */
const PREVIEW_CHARS = 200;

/** Whether the Run panel holds a command that would be lost: typed, and in no run listed. */
export function typedCommandAtRisk(run: RunRecord): boolean {
  const { body } = useScriptsStore.getState().command;
  if (savedItem(run) || body.trim() === "" || body === run.command) return false;
  const listed = useRunHistoryStore.getState().runs.some((r) => !r.snippet_id && r.command === body);
  return !listed || [...body].length >= PREVIEW_CHARS;
}

/** Open the Run panel on a run from the history (read whole), on its hosts that are still saved. Nothing runs yet. */
export function openRunAgain(run: RunRecord, save = false): void {
  const ids = new Set(run.hosts.map((h) => h.connection_id));
  const hosts = useConnectionsStore.getState().connections.filter((c) => ids.has(c.id));
  const pick = savedItem(run)?.id;
  if (!pick) useScriptsStore.getState().setCommand({ body: run.command, platform: run.platform });
  useRunHistoryStore.setState({ open: false });
  const again = { platform: run.platform, where: run.terminal ? ("terminal" as const) : ("results" as const) };
  openRunPanel(hosts, pick ? { pick, again } : { save, again });
}
