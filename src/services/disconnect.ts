import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";

/**
 * Sent to every window: each closes its own terminals of these connections.
 * Terminals moved to a detached window live in that window's store only.
 */
export const DISCONNECT_EVENT = "ssix:connections:disconnect";

/** What a connection has open in this window. */
export interface OpenHere {
  terminals: number;
  forwards: number;
  files: boolean;
}

/**
 * What `connectionId` has open here: its live terminal panes (connecting
 * included, failed or ended ones not), running port forwards and Files session.
 * Disconnect closes the others too; they are just not worth counting.
 */
export function openHere(connectionId: string): OpenHere {
  const terminals = useTerminalsStore
    .getState()
    .tabs.reduce(
      (n, tab) => n + tab.panes.filter((p) => p.connection?.id === connectionId && !p.error && !p.ended).length,
      0,
    );
  const forwards = usePortForwardsStore
    .getState()
    .sessions.filter((s) => s.connection.id === connectionId && !s.error).length;
  const sftp = useSftpStore.getState();
  return { terminals, forwards, files: sftp.connectionId === connectionId };
}

/** "2 terminals, 1 port forward, Files", or null when nothing is open here. */
export function describeOpen(open: OpenHere): string | null {
  const parts: string[] = [];
  if (open.terminals > 0) parts.push(`${open.terminals} terminal${open.terminals === 1 ? "" : "s"}`);
  if (open.forwards > 0) parts.push(`${open.forwards} port forward${open.forwards === 1 ? "" : "s"}`);
  if (open.files) parts.push("Files");
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Closes this window's terminal panes of the connections, without asking: the
 * user confirmed the whole group. A pane still connecting is cancelled.
 * Every close starts before any is awaited: a pane still connecting changes
 * its id when its session opens, so one left for later could be missed.
 */
export async function closeTerminalsOf(connectionIds: readonly string[]): Promise<void> {
  const ids = new Set(connectionIds);
  const { tabs, closePane } = useTerminalsStore.getState();
  const panes = tabs.flatMap((tab) => tab.panes).filter((p) => p.connection && ids.has(p.connection.id));
  await Promise.all(panes.map((pane) => closePane(pane.sessionId)));
}

/**
 * Everything the connections have open: terminals in every window, port
 * forwards, and the Files view's session. Transfers and files opened for
 * editing are left alone, as the Files view's own Disconnect leaves them.
 */
export async function disconnectConnections(connectionIds: readonly string[]): Promise<void> {
  if (connectionIds.length === 0) return;
  // The other windows first: they close theirs while this one does.
  try {
    const { emit } = await import("@tauri-apps/api/event");
    await emit(DISCONNECT_EVENT, { connectionIds: [...connectionIds] });
  } catch (err) {
    appLog.warn("window", `Could not ask the other windows to disconnect: ${errorMessage(err)}`);
  }
  await closeTerminalsOf(connectionIds);
  const forwards = usePortForwardsStore.getState();
  await Promise.all(connectionIds.map((id) => forwards.stopForwardsOf(id)));
  const sftp = useSftpStore.getState();
  if (sftp.connectionId && connectionIds.includes(sftp.connectionId)) sftp.disconnect();
}

/**
 * In a detached window: close its terminals when another window disconnects
 * connections. Returns the function that stops listening.
 */
export async function listenForDisconnects(): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ connectionIds: string[] }>(DISCONNECT_EVENT, ({ payload }) => {
    void closeTerminalsOf(payload.connectionIds).catch((err: unknown) =>
      appLog.error("window", `Could not close the terminals asked: ${errorMessage(err)}`),
    );
  });
}
