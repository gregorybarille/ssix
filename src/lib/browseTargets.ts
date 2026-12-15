import type { Connection } from "@/types";

interface BrowsablePane {
  sessionId: string;
  connection?: Connection;
}

/**
 * The servers of a tab's panes, each once, for "Browse files": a split can
 * hold several servers, or one server more than once. A server opens at the
 * folder the shell of the pane the keyboard is in reported, when that pane is
 * on it; otherwise at the folder of its first pane.
 */
export function browseTargets(
  panes: readonly BrowsablePane[],
  focusedPaneId: string | undefined,
  folderOf: (sessionId: string) => string | undefined,
): { connection: Connection; folder: string | undefined }[] {
  const focused = panes.find((pane) => pane.sessionId === focusedPaneId);
  const targets: { connection: Connection; folder: string | undefined }[] = [];
  for (const pane of panes) {
    const { connection } = pane;
    if (!connection || targets.some((t) => t.connection.id === connection.id)) continue;
    const inFocus = focused?.connection?.id === connection.id ? folderOf(focused.sessionId) : undefined;
    targets.push({ connection, folder: inFocus ?? folderOf(pane.sessionId) });
  }
  return targets;
}
