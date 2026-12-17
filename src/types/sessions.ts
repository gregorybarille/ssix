/**
 * The sessions the stores keep and the terminal and port forward views show.
 * Here, not in a component, so a store can name them without importing UI.
 */
import type { PaneLayout } from "@/lib/paneLayout";
import type { ReconnectState } from "@/lib/reconnect";
import type { CommandError, Connection, ForwardConnection } from "@/types";

/** A command to run, or only to type, in a new terminal. */
export interface TerminalRun {
  /** What is typed in the shell, its Enter included; without one it waits for the user's. */
  text: string;
  closeOnSuccess?: boolean;
}

export interface TerminalSession {
  /** Unique ID returned by ssh_connect, or a synthetic ID for failed sessions. */
  sessionId: string;
  connectionName: string;
  /** Set when the connection attempt failed before a shell was opened. */
  error?: CommandError;
  /** True while a retry attempt is in flight. */
  retrying?: boolean;
  /** Set while this pane's live shell has lost its connection. */
  reconnect?: ReconnectState;
  /** The shell ended by itself; the pane stays until the user closes it. */
  ended?: boolean;
  /** The originating Connection, kept so Retry / Edit can reuse it. */
  connection?: Connection;
  /** The folder it was opened at from the Files view, instead of the connection's own; a retry keeps it. */
  remotePath?: string;
  /** Opened with a login of its own, where terminals share one; a retry keeps it. */
  newLogin?: boolean;
  /** Sent once, when the shell first answers: kept through a failed attempt's Retry, never sent again after. */
  run?: TerminalRun;
  /** Its command closes the shell when it succeeds, and the pane goes with it. */
  closeOnSuccess?: boolean;
  /** A long command ended while the pane was not on screen; cleared when it is. */
  commandFinished?: boolean;
}

export interface TerminalTab {
  id: string;
  /** Where the panes are; none means one row of them. See `src/lib/paneLayout.ts`. */
  layout?: PaneLayout;
  /** The pane the keyboard was last in: the next split splits it. Not saved. */
  focusedPaneId?: string;
  /** The pane shown alone over the others of its split. Not saved. */
  maximizedPaneId?: string;
  panes: TerminalSession[];
  /**
   * The broadcast group the tab is in, numbered from 1; in none when absent. What is
   * typed in a pane also goes to the other panes of its group. See `terminal/broadcastInput.ts`.
   */
  broadcast?: number;
  /** The group it left last: its button puts it back there, while that group has a tab. */
  broadcastWas?: number;
  /** The panes the last broadcast paste could not safely go to, by connection name. */
  broadcastSkipped?: string[];
}

export interface ForwardSession {
  sessionId: string;
  connectionName: string;
  // A forward session is, by construction, only ever
  // started for a forward connection. Narrow at the source so the
  // row's prop type doesn't need a runtime guard.
  connection: ForwardConnection;
  error?: CommandError;
  retrying?: boolean;
  /** It ran and then ended on its own; `error` says why. */
  lost?: boolean;
  /** Clients connected right now, from the forward's status events. */
  activeClients?: number;
  /** Carried since the forward started: to the SSH server and from it. */
  bytesSent?: number;
  bytesReceived?: number;
  sentPerSecond?: number;
  receivedPerSecond?: number;
  /** Why the last client that could not be served failed; the forward goes on. */
  clientError?: string;
}
