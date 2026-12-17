import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { fillVariables, snippetVariables } from "@/services/snippets";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";

const NO_VALUES: ReadonlyMap<string, string> = new Map();

/**
 * What to add to `typed` to get the newest command that starts with it: one of
 * this connection, then of the others, then a snippet. Null for none. `byHand`:
 * no server wrote any of it.
 */
export function suggestionFor(typed: string, connectionId: string | undefined): { rest: string; byHand: boolean } | null {
  // A line break or an escape would not only show once it is taken, but act.
  const fits = (command: string) => command.length > typed.length && command.startsWith(typed) && !/\p{Cc}/u.test(command);
  const { commands } = useTypedCommandsStore.getState();
  const found =
    commands.find((c) => c.connection_id === connectionId && fits(c.command)) ??
    // What a server wrote itself stays its own: it must not reach another one.
    commands.find((c) => c.by_hand && fits(c.command));
  if (found) return { rest: found.command.slice(typed.length), byHand: found.by_hand };
  for (const { command } of useSnippetsStore.getState().snippets) {
    if (!command.startsWith(typed) || snippetVariables(command).length > 0) continue;
    const text = fillVariables(command, NO_VALUES);
    if (fits(text)) return { rest: text.slice(typed.length), byHand: true };
  }
  return null;
}

let started = false;

/** Once per window: read what was typed before, and follow what other windows add or clear. */
export function startSuggestions(): void {
  if (started) return;
  started = true;
  void (async () => {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<Parameters<ReturnType<typeof useTypedCommandsStore.getState>["changed"]>[0]>(
      "ssix:typed-commands:changed",
      ({ payload }) => useTypedCommandsStore.getState().changed(payload),
    );
    await Promise.all([useTypedCommandsStore.getState().fetch(), useSnippetsStore.getState().fetchSnippets()]);
  })().catch((err) => {
    started = false;
    appLog.warn("terminal", `Could not read the commands typed before: ${errorMessage(err)}`);
  });
}
