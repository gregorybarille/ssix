import { otherError, toCommandError } from "@/lib/errors";
import type { CommandError, Connection, ScpResult } from "@/types";
import { invoke } from "@/lib/tauri";
import { freeBroadcastGroup, MAX_PANES } from "@/lib/paneLayout";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { suffixedLocalDownloadPath } from "@/lib/tags";
import { isForwardConnection } from "@/lib/sshTerms";
import { isOpen } from "@/services/disconnect";
import type { StepStatus } from "@/lib/scripts";

export type { StepStatus };

/**
 * Connections that can't participate in bulk SSH/SCP operations or run
 * scripts: the forwards (`ssh -L`, `-R`, `-D`). They open no shell and
 * the SCP and script commands reject them server-side anyway.
 * Centralized so the filter rule lives in one place.
 */
export function isBulkActionable(conn: Connection): boolean {
  return !isForwardConnection(conn);
}

/** What Connect does something with: a host opens one more tab, a port forward starts unless it runs. */
export function canConnect(conn: Connection): boolean {
  return isBulkActionable(conn) || !isOpen(conn.id);
}

/**
 * Fire `connect()` once per actionable connection, without awaiting it.
 *
 * `connect()` resolves only after the host has logged in, so awaiting each
 * call would hold "Connect all" until every host had. Its placeholder tab is
 * added before its first await, so the tabs still open in `connections`
 * order while the handshakes run side by side.
 *
 * `connect()` reports its own failures on the affected pane, through the
 * session's output channel (`error` notification), exactly as a single
 * connection does. A rejection left over is swallowed so it is not unhandled.
 */
export async function connectMany(
  connections: Connection[],
): Promise<{ started: number; skipped: number }> {
  // Forwards first: each start shows Port forwards, each host Terminals, and the last one shown stays.
  const targets = [
    ...connections.filter((c) => !isBulkActionable(c) && canConnect(c)),
    ...connections.filter(isBulkActionable),
  ];
  const skipped = connections.length - targets.length;
  const connect = useTerminalsStore.getState().connect;
  for (const conn of targets) {
    void connect(conn, { mode: "tab" }).catch(() => {});
  }
  return { started: targets.length, skipped };
}

/**
 * Open each connection in a tab of its own and add those tabs to the broadcast
 * group `group`, with the tabs already in it. The tabs are there at once, while
 * their shells connect: a pane gets what is typed once it is live. A new group
 * opens side by side instead (`openBroadcastSplit`).
 */
export async function connectAsBroadcastGroup(connections: Connection[], group: number): Promise<void> {
  const before = new Set(useTerminalsStore.getState().tabs.map((t) => t.id));
  await connectMany(connections.filter(isBulkActionable));
  const { tabs, setBroadcast } = useTerminalsStore.getState();
  setBroadcast(
    tabs.filter((t) => !before.has(t.id) || t.broadcast === group).map((t) => t.id),
    group,
  );
}

/** A new broadcast group opens side by side in one tab: at most this many hosts. */
export const MAX_BROADCAST_SPLIT = MAX_PANES;

/** Why these connections cannot open as a new broadcast group, if they cannot. */
export function broadcastSplitProblem(connections: Connection[]): string | null {
  const count = connections.filter(isBulkActionable).length;
  if (count > MAX_BROADCAST_SPLIT) {
    return `A broadcast group opens side by side in one tab, of ${MAX_BROADCAST_SPLIT} hosts at most: untick ${count - MAX_BROADCAST_SPLIT}.`;
  }
  return null;
}

/**
 * Open the connections side by side in one new tab, tiled, and make that tab a
 * new broadcast group beside the groups there are: every host typed to is on
 * screen. Refused past `MAX_BROADCAST_SPLIT`; one host is a plain tab.
 */
export function openBroadcastSplit(connections: Connection[]): void {
  const problem = broadcastSplitProblem(connections);
  if (problem) throw new Error(problem);
  const targets = connections.filter(isBulkActionable);
  if (targets.length === 0) return;
  const store = useTerminalsStore.getState();
  if (targets.length === 1) {
    void store.connect(targets[0], { mode: "tab" }).catch(() => {});
    return;
  }
  const tabId = store.connectSplit(targets);
  const { tabs, setBroadcast } = useTerminalsStore.getState();
  setBroadcast([tabId], freeBroadcastGroup(tabs));
}


/** Per-host outcome for a bulk SCP operation. */
export interface BulkScpStep {
  connectionId: string;
  connectionName: string;
  /** Final remote path that was actually attempted (for download = input; for upload = backend-resolved). */
  remotePath: string;
  /** Final local path that was actually attempted (download = suffixed; upload = unchanged). */
  localPath: string;
  status: StepStatus;
  /** Bytes transferred on success; undefined otherwise. */
  bytes?: number;
  /** Item count on success; undefined otherwise. */
  entries?: number;
  /** Why the step failed (`status === "error"`) or was skipped. */
  error?: CommandError;
  /** Why a stop ended this row, in neutral words. */
  note?: string;
}

interface BulkScpUploadInput {
  /** Local file or directory to push to every host. */
  localPath: string;
  /** Optional remote path; same value used for every host. */
  remotePath?: string;
  recursive: boolean;
}

interface BulkScpDownloadInput {
  /** Remote path to fetch — same value used for every host. */
  remotePath: string;
  /** Local DIRECTORY where per-host files will be written. */
  localDir: string;
  recursive: boolean;
}

/**
 * Build the initial `BulkScpStep[]` array for an upload operation.
 * Port forwards become `"skipped"` rows so they're still
 * visible in the progress UI (silent skips are confusing — the user
 * needs to see why the count dropped).
 */
export function planBulkUpload(
  connections: Connection[],
  input: BulkScpUploadInput,
): BulkScpStep[] {
  return connections.map((conn) => ({
    connectionId: conn.id,
    connectionName: conn.name,
    remotePath: input.remotePath ?? conn.remote_path ?? "",
    localPath: input.localPath,
    status: isBulkActionable(conn) ? "pending" : "skipped",
    error: isBulkActionable(conn) ? undefined : otherError(FORWARD_SKIP_REASON),
  }));
}

/** Why a forward is skipped by bulk SCP. */
const FORWARD_SKIP_REASON = "Port forwards cannot transfer files";
/** Why a stop skipped a host. */
const STOP_SKIP_REASON = "Not started: the transfer was stopped";

/**
 * Build the initial `BulkScpStep[]` for a download. Each step's
 * `localPath` is precomputed via {@link suffixedLocalDownloadPath}
 * so the user can see exactly where each file will land before
 * the transfer starts. Two names that give one file (`Prod` and `prod` on
 * a disk that folds case, `a/b` and `a:b`) get `-2`, `-3` so no host's file
 * replaces another's.
 */
export function planBulkDownload(
  connections: Connection[],
  input: BulkScpDownloadInput,
): BulkScpStep[] {
  const taken = new Set<string>();
  return connections.map((conn) => {
    const actionable = isBulkActionable(conn);
    const pathFor = (name: string) =>
      suffixedLocalDownloadPath(input.localDir, input.remotePath, name);
    let localPath = pathFor(conn.name);
    if (actionable) {
      for (let n = 2; taken.has(localPath.toLowerCase()); n++) {
        localPath = pathFor(`${conn.name}-${n}`);
      }
      taken.add(localPath.toLowerCase());
    }
    return {
      connectionId: conn.id,
      connectionName: conn.name,
      remotePath: input.remotePath,
      localPath,
      status: actionable ? "pending" : "skipped",
      error: actionable ? undefined : otherError(FORWARD_SKIP_REASON),
    };
  });
}

/**
 * Run a planned bulk SCP operation sequentially, invoking
 * `onProgress` with a fresh array on every status change so the
 * caller (a React component) can re-render. Sequential execution
 * gives us:
 *
 *  - predictable per-row UX (one row spins at a time),
 *  - bounded memory / no SFTP-handle storms,
 *  - simpler error narratives — a host that hangs only blocks the
 *    rest of the batch, never the whole IPC.
 *
 * The function never throws; per-host failures are recorded on the
 * row. The returned promise resolves once every row has reached a
 * terminal state. Once `stopAsked` is true no further host starts: those
 * rows end as `skipped`, and a host a stop ended as `cancelled`.
 */
export async function runBulkScp(
  steps: BulkScpStep[],
  mode: "upload" | "download",
  recursive: boolean,
  onProgress: (steps: BulkScpStep[]) => void,
  stopAsked: () => boolean = () => false,
): Promise<BulkScpStep[]> {
  // Defensive copy — we mutate per-row state in place to avoid
  // re-allocating the whole array on every transition. The caller
  // gets a fresh shallow copy via the progress callback.
  const working = steps.map((s) => ({ ...s }));
  const emit = () => onProgress(working.map((s) => ({ ...s })));

  for (let i = 0; i < working.length; i++) {
    const step = working[i];
    if (step.status === "skipped") continue;
    if (stopAsked()) {
      step.status = "skipped";
      step.note = STOP_SKIP_REASON;
      emit();
      continue;
    }
    step.status = "running";
    emit();
    try {
      const result =
        mode === "upload"
          ? await invoke<ScpResult>("scp_upload", {
              input: {
                connection_id: step.connectionId,
                local_path: step.localPath,
                remote_path: step.remotePath || undefined,
                recursive,
              },
            })
          : await invoke<ScpResult>("scp_download", {
              input: {
                connection_id: step.connectionId,
                local_path: step.localPath,
                remote_path: step.remotePath,
                recursive,
              },
            });
      if (result.stopped) {
        step.status = "cancelled";
        step.note = result.stopped;
      } else {
        step.status = "success";
        step.bytes = result.bytes;
        step.entries = result.entries ?? undefined;
        // Backend may resolve a relative remote path against
        // `conn.remote_path`; surface the real value to the user.
        step.remotePath = result.remote_path;
        step.localPath = result.local_path;
      }
    } catch (err) {
      step.status = "error";
      step.error = toCommandError(err);
    }
    emit();
  }
  return working;
}
