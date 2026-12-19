import { ChangedMark } from "@/components/common/ChangedDot";
import { useEffect, useMemo, useState } from "react";
import { BulkEditDialog, SelectionBar } from "@/components/connections/BulkEditDialog";
import { selectionClick, selectionKey, useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { runSelectionAction } from "@/services/groupActions";
import { Connection, Credential, ForwardConnection, ItemSize, LayoutMode } from "@/types";
import { formatSize } from "@/lib/sftp";
import { KIND_LABELS, forwardEndpoint, isForwardConnection } from "@/lib/sshTerms";
import { CONNECTION_ICONS } from "@/lib/connectionIcons";
import { OpenForwardBadge } from "@/components/connections/OpenForwardBadge";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { Button, HEADER_BUTTON, HEADER_WORDS } from "@/components/ui/button";
import { VIEW_TITLE, ViewHeader } from "@/components/ui/view-header";
import { ITEM, ITEM_BUTTON, ITEM_NAME, ITEM_TEXT, ItemIcon, LIST_BOX, TILE, TILE_GRID } from "@/components/ui/item-list";
import { ViewOptionsMenu } from "@/components/common/ViewOptionsMenu";
import { LayoutToggle } from "@/components/ui/layout-toggle";
import { Hint } from "@/components/ui/tooltip";
import { useTagColors } from "@/hooks/useTagColors";
import { colorCss, connectionColorName } from "@/lib/colors";
import { useItemMenu } from "@/components/common/ItemMenu";
import { copySshCommandItem, useSelectionMenu } from "@/hooks/useConnectionRowMenu";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { ConnectionFormPanel, type ConnectionFormHandlers } from "@/components/connections/ConnectionFormPanel";
import { EmptyState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ConnectError } from "@/components/terminal/HostKeyChanged";
import {
  Cable,
  Copy,
  Pencil,
  Play,
  Plus,
  Square,
  X,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

import type { ForwardSession } from "@/types/sessions";
export type { ForwardSession };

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

interface PortForwardsViewProps {
  layout?: LayoutMode;
  onLayoutChange?: (layout: LayoutMode) => void;
  onItemSizeChange?: (size: ItemSize) => void;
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
  layout = "list",
  onLayoutChange,
  onItemSizeChange,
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
  // Here, not in App: a forward with clients updates this every second.
  const sessions = usePortForwardsStore((s) => s.sessions);
  const forwardDefs = connections.filter(isForwardConnection);
  /*
   * Stopping a live forward is destructive — every TCP
   * connection going through the forwarded port is dropped. AGENTS.md
   * requires destructive actions to go through <ConfirmDialog>; the
   * same standard that gates "close live terminal pane" applies here.
   */
  const [pendingClose, setPendingClose] = useState<ForwardConnection | null>(null);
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

  // Picked as in Connections: a click, Ctrl/Cmd-click, Shift-click; the Actions bar acts on them.
  const selected = useConnectionSelectionStore((s) => s.selected);
  useEffect(() => () => useConnectionSelectionStore.getState().clear(), []);
  const shownIds = forwardDefs.map((c) => c.id);
  const several = (conn: ForwardConnection) => selected.size > 1 && selected.has(conn.id);
  // The play button and Enter: on one of several picked, for all of them, as in Connections.
  const connectRow = (conn: ForwardConnection) => (several(conn) ? runSelectionAction("connect") : onConnect(conn));
  // As in Connections: on one of several picked, their menu and their Delete.
  const selection = useSelectionMenu();
  // The row's menu: right-click, Shift+F10 or its ⋯.
  const rowMenu = useItemMenu<ForwardConnection>(
    (conn) => {
      const session = getLatestSession(conn);
      const status = getStatus(session);
      const running = status === "connected" || status === "connecting";
      return [
        {
          label: "Connect",
          icon: <Play className="h-3.5 w-3.5" />,
          disabled: running,
          onClick: () => onConnect(conn),
          testId: `forward-connect-${conn.id}`,
        },
        {
          // As its stop button: one still connecting is cancelled, without asking.
          label: status === "connecting" ? "Cancel" : "Disconnect…",
          icon: status === "connecting" ? <X className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />,
          disabled: !running,
          onClick: () => {
            if (session && status === "connecting") onCloseSession(session.sessionId);
            else setPendingClose(conn);
          },
          testId: `forward-disconnect-${conn.id}`,
        },
        { separator: true },
        copySshCommandItem(conn, credentials),
        { separator: true },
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
      ];
    },
    {
      keyOf: (conn) => conn.id,
      moreTestId: (conn) => `forward-more-${conn.id}`,
      buttonClassName: ITEM_BUTTON,
    },
  );

  const getCredentialName = (id?: string) =>
    id ? credentials.find((c) => c.id === id)?.name ?? "Unknown credential" : "No credential";


  const isTile = layout === "tile";
  // Roving focus, as in Connections: arrows move, Enter connects, Space picks.
  const roving = useRovingFocus({
    itemCount: forwardDefs.length,
    onActivate: (index, key) => {
      const conn = forwardDefs[index];
      if (!conn) return;
      if (key === " ") useConnectionSelectionStore.getState().toggle(conn.id);
      else connectRow(conn);
    },
    orientation: isTile ? "grid" : "vertical",
  });
  const tagColors = useTagColors();
  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewHeader>
        <h1 className={cn(VIEW_TITLE, "flex items-center gap-2")}>
          <Cable aria-hidden="true" className="h-5 w-5" />
          Port forwards
          <span className="font-mono text-xs font-normal text-muted-foreground-soft">ssh -L -R -D</span>
        </h1>
        {/* With a selection it holds the most: past the room, the line scrolls. */}
        <div className="own-scrollbar -m-1 flex max-w-full min-w-0 shrink-0 items-center gap-2 overflow-x-auto overflow-y-hidden p-1">
          <SelectionBar />
          <span className="text-xs text-muted-foreground">
            {forwardDefs.length} configured
          </span>
          {onLayoutChange && <LayoutToggle value={layout} onChange={onLayoutChange} />}
          {onItemSizeChange && <ViewOptionsMenu onSizeChange={onItemSizeChange} />}
          {onNew && (
            <Button
              size="sm"
              className={HEADER_BUTTON}
              onClick={onNew}
              title="New port forward…"
              aria-label="New port forward…"
              data-testid="add-forward-button"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className={HEADER_WORDS}>Forward</span>
            </Button>
          )}
        </div>
      </ViewHeader>

      <div
        className="flex-1 overflow-y-auto px-6 py-4"
        // A click on no row lets go of those picked, as in Connections.
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (e.currentTarget.contains(target) && !target.closest('[role="listitem"]')) {
            useConnectionSelectionStore.getState().clear();
          }
        }}
      >
        {forwardDefs.length === 0 ? (
          <EmptyState
            icon={Cable}
            title="No port forwards yet"
            hint="A local, remote or dynamic forward, started and stopped from here."
          />
        ) : (
          <div
            className={isTile ? TILE_GRID : LIST_BOX}
            role="list"
            aria-label="Port forwards"
            onKeyDown={(e) => {
              if (selectionKey(e, shownIds)) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              roving.onKeyDown(e);
            }}
          >
            {forwardDefs.map((conn, index) => {
              const session = getLatestSession(conn);
              const status = getStatus(session);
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
              const clients = session?.activeClients ?? 0;
              const totals = `Since it started: ${formatSize(session?.bytesSent ?? 0)} up, ${formatSize(session?.bytesReceived ?? 0)} down`;
              const through = `via ${conn.gateway_host}:${conn.gateway_port} · ${getCredentialName(conn.gateway_credential_id)}`;
              const state =
                status === "connecting" ? (
                  <span className={cn(ITEM_TEXT, "shrink-0 text-warning")} data-testid={`forward-connecting-${conn.id}`}>
                    Connecting…
                  </span>
                ) : status === "connected" ? (
                  <>
                    <Hint label={totals}>
                      <span
                        className={cn(ITEM_TEXT, "min-w-0 truncate text-muted-foreground-soft")}
                        data-testid={`forward-speed-${conn.id}`}
                      >
                        Up {formatSpeed(session?.sentPerSecond)}, down{" "}
                        {formatSpeed(session?.receivedPerSecond)} · {clients}{" "}
                        {clients === 1 ? "client" : "clients"}
                      </span>
                    </Hint>
                    {/* What the hover shows, for who cannot hover. */}
                    <span className="sr-only" data-testid={`forward-totals-${conn.id}`}>
                      {totals}
                    </span>
                  </>
                ) : null;
              return (
                <div
                  key={conn.id}
                  {...roving.getItemProps(index)}
                  // Shift+F10 or the Menu key, and Delete; arrows, Enter and Space go on to the list.
                  onKeyDown={(e) =>
                    selection.onRowKeyDown(
                      conn.id,
                      e,
                      (row) => rowMenu.openUnder(conn, row, false),
                      () => onDelete(conn.id),
                    )
                  }
                  role="listitem"
                  onContextMenu={(e) => {
                    // The menu is the row's, not its error's: text there keeps the app's Copy (`useNoBrowserMenu`).
                    if ((e.target as Element).closest("[data-forward-error]")) return;
                    selection.onRowContextMenu(conn.id, e, () => rowMenu.openAtPointer(conn, e));
                  }}
                  className={cn(ITEM, isTile && TILE, selected.has(conn.id) && "bg-primary/10 hover:bg-primary/15")}
                  aria-label={`${conn.name}, ${statusLabel}${selected.has(conn.id) ? ", selected" : ""}`}
                  data-selected={selected.has(conn.id) || undefined}
                  data-testid={`forward-row-${conn.id}`}
                  data-name={conn.name}
                  data-status={status}
                  data-session-id={session?.sessionId}
                  data-clients={clients}
                  data-bytes-sent={session?.bytesSent ?? 0}
                  data-bytes-received={session?.bytesReceived ?? 0}
                >
                  <div
                    className="flex items-center gap-3 cursor-default select-none"
                    data-testid={`forward-main-${conn.id}`}
                    // As in Connections. One that runs already stays as it is.
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest("button")) selectionClick(e, conn.id, shownIds);
                    }}
                    onDoubleClick={(e) => {
                      if (!(e.target as HTMLElement).closest("button")) onConnect(conn);
                    }}
                  >
                    <ItemIcon
                      icon={CONNECTION_ICONS[conn.type]}
                      color={colorCss(connectionColorName(conn, tagColors))}
                      busy={status === "connecting"}
                      dot={status === "connected" ? "success" : status === "error" ? "destructive" : undefined}
                      role="img"
                      aria-label={`${conn.name}: ${statusLabel}`}
                      data-testid={`forward-status-${conn.id}`}
                    />
                    <div
                      className={cn(
                        "min-w-0 flex-1",
                        // A compact row is one line.
                        !isTile && "compact-items:flex compact-items:items-center compact-items:gap-x-3",
                      )}
                    >
                      {/* Nothing here makes an item higher as its state changes: those under it stay put. */}
                      <div className="flex min-w-0 items-center gap-2" data-testid={`forward-title-${conn.id}`}>
                        <span className={cn(ITEM_NAME, "truncate")} title={isTile ? conn.name : undefined}>
                          {conn.name}
                        </span>
                        <ChangedMark list="connections" name={conn.name} />
                        <OpenForwardBadge conn={conn} compact />
                        {/* In words, unlike in Connections: here it is what tells the rows apart. */}
                        {!isTile && (
                          <span
                            className="shrink-0 text-(length:--item-badge) font-semibold uppercase tracking-wide text-muted-foreground"
                            data-testid="forward-kind"
                          >
                            {KIND_LABELS[conn.type]}
                          </span>
                        )}
                        {!isTile && state}
                      </div>
                      <p
                        // In a compact row the name and the speed come first: this gives way to them.
                        className={cn(ITEM_TEXT, "truncate text-muted-foreground", !isTile && "compact-items:min-w-32 compact-items:flex-1")}
                        title={isTile ? `${forwardEndpoint(conn)} ${through}` : undefined}
                        data-testid={`forward-address-${conn.id}`}
                      >
                        {forwardEndpoint(conn)}
                        {!isTile && <span className="text-muted-foreground-soft"> {through}</span>}
                      </p>
                      {/* A tile's third line: what it is doing, else the way it goes. */}
                      {isTile && (
                        <p className={cn(ITEM_TEXT, "flex h-(--item-text-line) items-center text-muted-foreground-soft")}>
                          {state || <span className="truncate">{through}</span>}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {status === "connected" || status === "connecting" ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          className={ITEM_BUTTON}
                          onClick={(e) => {
                            // The second click of a double-click on the play button this one replaced.
                            if (e.detail > 1) return;
                            // Nothing uses a forward that is still connecting: no need to ask.
                            if (status === "connecting" && session) onCloseSession(session.sessionId);
                            else setPendingClose(conn);
                          }}
                          data-testid={`forward-stop-${conn.id}`}
                          aria-label={
                            status === "connecting"
                              ? `Cancel connecting ${conn.name}`
                              : `Disconnect ${conn.name}…`
                          }
                          title={status === "connecting" ? "Cancel" : "Disconnect…"}
                        >
                          {status === "connecting" ? (
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(ITEM_BUTTON, "hover:text-primary focus-visible:text-primary")}
                          onClick={() => connectRow(conn)}
                          data-testid={`connect-button-${conn.id}`}
                          aria-label={several(conn) ? "Connect to the selected connections…" : `Connect to ${conn.name}`}
                          title={several(conn) ? "Connect…" : "Connect"}
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      )}
                      {rowMenu.moreButton(conn)}
                    </div>
                  </div>
                  {(session?.error || session?.clientError) && (
                    <div
                      className={cn(ITEM_TEXT, "break-words pl-[calc(var(--item-icon)+0.75rem)] pt-1.5 compact-items:pt-0 compact-items:pb-1 text-destructive")}
                      data-testid={`forward-error-${conn.id}`}
                      data-forward-error
                    >
                      {session.error ? (
                        <ConnectError
                          error={session.error}
                          testId={`forward-trust-host-key-${conn.id}`}
                          onTrusted={() => onConnect(conn)}
                        />
                      ) : (
                        <>Last client error: {session.clientError}</>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selection.menu ?? rowMenu.menu}
      {form && <ConnectionFormPanel credentials={credentials} {...form} />}
      <BulkEditDialog />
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
        confirmLabel="Disconnect"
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
