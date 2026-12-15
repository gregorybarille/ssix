import { useMemo, useState } from "react";
import { Connection, Credential, ForwardConnection } from "@/types";
import { DEFAULT_BIND_ADDRESS } from "@/lib/bindAddress";
import { parseHostKeyMismatch } from "@/lib/hostKey";
import { formatSize } from "@/lib/sftp";
import { forwardEndpoint, hopTerms, isForwardConnection } from "@/lib/sshTerms";
import { OpenForwardBadge } from "@/components/connections/OpenForwardBadge";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { Button, HEADER_BUTTON } from "@/components/ui/button";
import { useItemMenu } from "@/components/common/ItemMenu";
import { ConnectionFormPanel, type ConnectionFormHandlers } from "@/components/connections/ConnectionFormPanel";
import { EmptyState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { HostKeyChanged } from "@/components/terminal/HostKeyChanged";
import {
  Cable,
  ChevronDown,
  ChevronRight,
  Copy,
  Pencil,
  Play,
  Plus,
  Loader2,
  Square,
  X,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface ForwardSession {
  sessionId: string;
  connectionName: string;
  // A forward session is, by construction, only ever
  // started for a forward connection. Narrow at the source so the
  // row's prop type doesn't need a runtime guard.
  connection: ForwardConnection;
  error?: string;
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

function formatSpeed(bytesPerSecond = 0): string {
  return `${formatSize(bytesPerSecond)}/s`;
}

/** What stopping `conn` closes, for the confirmation. */
function stopConsequence(conn: ForwardConnection): string {
  switch (conn.type) {
    case "port_forward":
      return "closes its local port";
    case "remote_forward":
      return "closes its port on the SSH server";
    case "dynamic_forward":
      return "closes its SOCKS port";
  }
}

/** The label of the port a forward listens on. */
function listenPortLabel(conn: ForwardConnection): string {
  switch (conn.type) {
    case "port_forward":
      return "Local port";
    case "remote_forward":
      return "Remote port";
    case "dynamic_forward":
      return "SOCKS port";
  }
}

interface PortForwardsViewProps {
  connections: Connection[];
  credentials: Credential[];
  onCloseSession: (sessionId: string) => void;
  onConnect: (conn: Connection) => void;
  onEdit: (conn: Connection) => void;
  onDelete: (id: string) => void;
  onClone: (conn: Connection) => void;
  /** "+ Forward": the connection form, set to a local port forward. */
  onNew?: () => void;
  /** Saving the connection form, which opens beside this list for Edit, Clone and + Forward. */
  form?: ConnectionFormHandlers;
}

export function PortForwardsView({
  connections,
  credentials,
  onCloseSession,
  onConnect,
  onEdit,
  onDelete,
  onClone,
  onNew,
  form,
}: PortForwardsViewProps) {
  const listUnknown = useConnectionsStore((s) => s.isLoading || s.error !== null);
  // Here, not in App: a forward with clients updates this every second.
  const sessions = usePortForwardsStore((s) => s.sessions);
  const forwardDefs = connections.filter(isForwardConnection);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /*
   * Stopping a live forward is destructive — every TCP
   * connection going through the forwarded port is dropped. AGENTS.md
   * requires destructive actions to go through <ConfirmDialog>; the
   * same standard that gates "close live terminal pane" applies here.
   */
  const [pendingClose, setPendingClose] = useState<ForwardConnection | null>(null);
  // Edit…, Clone… and Delete… in the row's menu: right-click, Shift+F10 or its ⋯.
  const rowMenu = useItemMenu<ForwardConnection>(
    (conn) => [
      {
        label: "Edit…",
        icon: <Pencil className="h-3.5 w-3.5" />,
        onClick: () => onEdit(conn),
        testId: `forward-edit-${conn.id}`,
      },
      {
        label: "Clone…",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => onClone(conn),
        testId: `forward-clone-${conn.id}`,
      },
      { separator: true },
      {
        label: "Delete…",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        destructive: true,
        onClick: () => onDelete(conn.id),
        testId: `forward-delete-${conn.id}`,
      },
    ],
    {
      keyOf: (conn) => conn.id,
      moreTestId: (conn) => `forward-more-${conn.id}`,
      // As Connect and Disconnect beside it.
      buttonClassName: "size-9",
    },
  );

  const getCredentialName = (id?: string) =>
    id ? credentials.find((c) => c.id === id)?.name ?? "Unknown credential" : "No credential";

  const latestSessionByConnectionId = useMemo(() => {
    const map = new Map<string, ForwardSession>();
    // `sessions` is append-ordered in the port forwards store, so the last entry
    // seen for each connection id is the same "latest session" previously
    // returned by `filter(...).at(-1)`, but with O(1) lookup during render.
    for (const session of sessions) {
      map.set(session.connection.id, session);
    }
    return map;
  }, [sessions]);

  const getLatestSession = (conn: ForwardConnection) =>
    latestSessionByConnectionId.get(conn.id) ?? null;

  const getStatus = (session: ForwardSession | null) => {
    if (!session) return "disconnected";
    if (session.error) return "error";
    if (session.retrying) return "connecting";
    return "connected";
  };

  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <Cable aria-hidden="true" className="h-5 w-5" />
          Port forwards
          <span className="font-mono text-xs font-normal text-muted-foreground-soft">ssh -L -R -D</span>
        </h1>
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {forwardDefs.length} configured
          </span>
          {onNew && (
            <Button
              size="sm"
              className={HEADER_BUTTON}
              onClick={onNew}
              aria-label="New port forward"
              data-testid="add-forward-button"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Forward
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {forwardDefs.length === 0 ? (
          <EmptyState
            icon={Cable}
            title="No port forwards yet"
            hint="A local, remote or dynamic forward, started and stopped from here."
            actions={
              // Not while the list is loading or failed to load: it may not be empty.
              onNew && !listUnknown && (
                <Button
                  size="sm"
                  className="min-w-28"
                  onClick={onNew}
                  aria-label="New port forward"
                  data-testid="empty-add-forward"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Forward
                </Button>
              )
            }
          />
        ) : (
          <div className="space-y-3">
            {forwardDefs.map((conn) => {
              const session = getLatestSession(conn);
              const status = getStatus(session);
              const isExpanded = expanded.has(conn.id);
              const mismatch = parseHostKeyMismatch(session?.error);
              const statusLabel =
                status === "connected"
                  ? "Connected"
                  : status === "error"
                    ? session?.lost
                      ? "Connection lost"
                      : "Error connecting"
                    : status === "connecting"
                      ? "Connecting"
                      : "Not connected";
              return (
                <section
                  key={conn.id}
                  data-testid={`forward-row-${conn.id}`}
                  data-name={conn.name}
                  data-status={status}
                  data-session-id={session?.sessionId}
                  data-clients={session?.activeClients ?? 0}
                  data-bytes-sent={session?.bytesSent ?? 0}
                  data-bytes-received={session?.bytesReceived ?? 0}
                  className="rounded-lg border bg-card overflow-hidden"
                >
                  {/* The menu is the row's, not its details': text there keeps the system's Copy. */}
                  <div className="flex items-center gap-3 px-3 py-2" {...rowMenu.rowProps(conn)}>
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      onClick={() => toggleExpanded(conn.id)}
                      aria-expanded={isExpanded}
                      aria-controls={`forward-details-${conn.id}`}
                      data-testid={`forward-expand-${conn.id}`}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      )}
                      {status === "connecting" ? (
                        <Loader2
                          data-testid={`forward-status-${conn.id}`}
                          className="h-3.5 w-3.5 -mx-0.5 shrink-0 animate-spin text-warning"
                          aria-label={`${conn.name}: ${statusLabel}`}
                          role="img"
                        />
                      ) : (
                        <span
                          data-testid={`forward-status-${conn.id}`}
                          className={cn(
                            "h-2.5 w-2.5 shrink-0 rounded-full border",
                            status === "connected" && "bg-success border-success",
                            status === "error" && "bg-destructive border-destructive",
                            status === "disconnected" &&
                              "bg-muted-foreground/60 border-muted-foreground/50",
                          )}
                          aria-label={`${conn.name}: ${statusLabel}`}
                          role="img"
                        />
                      )}
                      <span className="min-w-0">
                        {/* The warning and the status sit beside the name: a row is two
                            lines high whatever its state, so the rows under it never move. */}
                        <span className="flex items-center gap-2" data-testid={`forward-title-${conn.id}`}>
                          <span className="truncate text-sm font-medium">{conn.name}</span>
                          <OpenForwardBadge conn={conn} compact />
                          {status === "connecting" && (
                            <span
                              className="shrink-0 text-xs text-warning"
                              data-testid={`forward-connecting-${conn.id}`}
                            >
                              Connecting…
                            </span>
                          )}
                          {status === "connected" && (
                            <span
                              className="shrink-0 text-xs text-muted-foreground-soft"
                              data-testid={`forward-speed-${conn.id}`}
                            >
                              Up {formatSpeed(session?.sentPerSecond)}, down{" "}
                              {formatSpeed(session?.receivedPerSecond)}
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {forwardEndpoint(conn)}
                        </span>
                      </span>
                    </button>
                    {status === "connected" || status === "connecting" ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          // Nothing uses a forward that is still connecting: no need to ask.
                          if (status === "connecting" && session) onCloseSession(session.sessionId);
                          else setPendingClose(conn);
                        }}
                        data-testid={`forward-stop-${conn.id}`}
                        aria-label={
                          status === "connecting"
                            ? `Cancel connecting ${conn.name}`
                            : `Disconnect ${conn.name}`
                        }
                        title={status === "connecting" ? "Cancel" : "Disconnect"}
                      >
                        {status === "connecting" ? (
                          <X className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Square className="h-4 w-4" aria-hidden="true" />
                        )}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => onConnect(conn)}
                        data-testid={`connect-button-${conn.id}`}
                        aria-label={`Connect ${conn.name}`}
                        title="Connect"
                      >
                        <Play className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                    {rowMenu.moreButton(conn)}
                  </div>
                  {isExpanded && (
                    <div
                      id={`forward-details-${conn.id}`}
                      className="border-t bg-background/40 px-4 py-3 text-sm"
                    >
                      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
                        <dt className="text-muted-foreground">Status</dt>
                        <dd>{statusLabel}</dd>
                        <dt className="text-muted-foreground">SSH server</dt>
                        <dd>{conn.gateway_host}:{conn.gateway_port}</dd>
                        <dt className="text-muted-foreground">Credential</dt>
                        <dd>{getCredentialName(conn.gateway_credential_id)}</dd>
                        {conn.type !== "dynamic_forward" && (
                          <>
                            <dt className="text-muted-foreground">{hopTerms(conn.type).target}</dt>
                            <dd>{conn.destination_host}:{conn.destination_port}</dd>
                          </>
                        )}
                        {conn.type !== "remote_forward" && (
                          <>
                            <dt className="text-muted-foreground">Listens on</dt>
                            <dd data-testid={`forward-listen-address-${conn.id}`}>
                              {conn.bind_address || DEFAULT_BIND_ADDRESS}
                            </dd>
                          </>
                        )}
                        <dt className="text-muted-foreground">{listenPortLabel(conn)}</dt>
                        <dd>{conn.type === "remote_forward" ? conn.remote_port : conn.local_port}</dd>
                        {status === "connected" && (
                          <>
                            <dt className="text-muted-foreground">Clients</dt>
                            <dd>{session?.activeClients ?? 0}</dd>
                            <dt className="text-muted-foreground">Uploaded</dt>
                            <dd data-testid={`forward-uploaded-${conn.id}`}>
                              {formatSize(session?.bytesSent ?? 0)}
                            </dd>
                            <dt className="text-muted-foreground">Downloaded</dt>
                            <dd data-testid={`forward-downloaded-${conn.id}`}>
                              {formatSize(session?.bytesReceived ?? 0)}
                            </dd>
                          </>
                        )}
                        {session?.clientError && (
                          <>
                            <dt className="text-muted-foreground">Last client error</dt>
                            <dd className="text-destructive">{session.clientError}</dd>
                          </>
                        )}
                        {session?.error && (
                          <>
                            <dt className="text-muted-foreground">Error</dt>
                            <dd className="text-destructive">
                              {mismatch ? (
                                <HostKeyChanged
                                  mismatch={mismatch}
                                  testId={`forward-trust-host-key-${conn.id}`}
                                  onTrusted={() => onConnect(conn)}
                                />
                              ) : (
                                session.error
                              )}
                            </dd>
                          </>
                        )}
                      </dl>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {rowMenu.menu}
      {form && <ConnectionFormPanel credentials={credentials} {...form} />}
      <ConfirmDialog
        open={pendingClose !== null}
        onOpenChange={(open) => {
          if (!open) setPendingClose(null);
        }}
        title="Disconnect forward?"
        description={
          pendingClose
            ? `Disconnecting "${pendingClose.name}" ${stopConsequence(pendingClose)} and drops every connection using it.`
            : ""
        }
        confirmLabel="Disconnect forward"
        variant="destructive"
        testId="confirm-stop-forward"
        onConfirm={() => {
          if (pendingClose) {
            // Looked up now: a forward still connecting when the dialog opened
            // has a new session id by the time it is confirmed, or may be over.
            const current = getLatestSession(pendingClose);
            if (current && !current.error) onCloseSession(current.sessionId);
            setPendingClose(null);
          }
        }}
      />
    </div>
  );
}
