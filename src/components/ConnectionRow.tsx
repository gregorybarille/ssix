import React from "react";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import {
  AppWindow,
  ArrowRight,
  ArrowUpDown,
  Braces,
  Cable,
  Clipboard,
  Copy,
  CornerDownRight,
  Edit,
  Ellipsis,
  FileCode,
  FolderInput,
  FolderOpen,
  Play,
  Server,
  SplitSquareHorizontal,
  SquareTerminal,
  Unplug,
  Trash2,
} from "lucide-react";
import { KIND_LABELS, forwardEndpoint, isForwardConnection } from "@/lib/sshTerms";
import { connectionColorName, getColorHex } from "@/lib/colors";
import { useTagColors } from "@/hooks/useTagColors";
import { buildSshCommand } from "@/lib/ssh-command";
import { cn } from "@/lib/utils";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { Checkbox } from "./ui/checkbox";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { describeOpen, openHere } from "@/lib/disconnect";
import { focusSession } from "@/lib/terminalRegistry";
import { openInNewWindow } from "@/lib/windowMove";
import { MAX_PANES } from "@/lib/paneLayout";
import { runGroupAction } from "@/lib/groupActions";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import type { Connection, Credential } from "@/types";
import { Badge } from "./ui/badge";
import { OpenForwardBadge } from "./OpenForwardBadge";
import { isOpenToNetwork } from "@/lib/bindAddress";
import { Button } from "./ui/button";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "./ContextMenu";

function ConnIcon({ conn, className }: { conn: Connection; className?: string }) {
  const cls = cn("h-5 w-5 text-muted-foreground", className);
  if (isForwardConnection(conn)) return <Cable className={cls} aria-hidden="true" />;
  if (conn.type === "jump_shell") return <CornerDownRight className={cls} aria-hidden="true" />;
  return <Server className={cls} aria-hidden="true" />;
}

function describe(conn: Connection): React.ReactNode {
  if (isForwardConnection(conn)) {
    return (
      <>
        {forwardEndpoint(conn)} via {conn.gateway_host}
      </>
    );
  }
  if (conn.type === "jump_shell") {
    return (
      <>
        {conn.destination_host}:{conn.destination_port} via {conn.gateway_host}
      </>
    );
  }
  return (
    <>
      {conn.host}:{conn.port}
    </>
  );
}

/**
 * The kind of a connection that is not a plain one, as a small capitalised
 * word with no outline: drawn unlike the tag chips beside it, so a kind is not
 * read as a tag.
 */
function TypeBadge({ conn }: { conn: Connection }) {
  if (conn.type === "direct") return null;
  return (
    <span
      className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
      data-testid="connection-kind"
    >
      {KIND_LABELS[conn.type].toLowerCase()}
    </span>
  );
}

/** A live terminal of this connection is open: a green dot; the row's name says it in words. */
function OpenSessionMark({ id }: { id: string }) {
  return (
    <span
      aria-hidden="true"
      // 600, not 500: 3:1 against a light row, as a mark that carries meaning must be.
      className="inline-block h-2 w-2 shrink-0 rounded-full bg-green-600 dark:bg-green-500"
      title="A terminal of it is open"
      data-testid={`connection-open-${id}`}
    />
  );
}

function TagBadges({ tags }: { tags?: string[] }) {
  return (
    <>
      {tags?.map((t) => (
        <Badge key={t} variant="outline" className="text-[10px] py-0 px-1.5">
          {t}
        </Badge>
      ))}
    </>
  );
}

const ACTION_BUTTON = "h-7 w-7";

/** What a connection's row and its context menu can do. */
export interface ConnectionRowActions {
  onEdit: (connection: Connection) => void;
  onDelete: (id: string) => void;
  onClone: (connection: Connection) => void;
  onConnect?: (connection: Connection) => void;
  onScp?: (connection: Connection) => void;
  onBrowse?: (connection: Connection) => void;
  /** Show the Scripts view with the command to run once, and this connection picked as the host. */
  onRunCommand?: (connection: Connection) => void;
  /** Show the Scripts view with this connection picked as the host to run on. */
  onRunScript?: (connection: Connection) => void;
  /** Open a terminal on it and the snippet palette, to paste a saved command there. */
  onPasteSnippet?: (connection: Connection) => void;
  /** Offered in the context menu only: the row's keyboard path to another folder. */
  onMove?: (connection: Connection) => void;
}

/**
 * The per-row actions, identical in row and tile layouts: Connect, the one
 * thing a row is for, and a "More actions" button that opens the row's menu.
 */
function RowActions({
  conn,
  onConnect,
  onMenuButton,
  menuOpen,
  tabIndex,
}: {
  conn: Connection;
  onConnect?: (connection: Connection) => void;
  menuOpen: boolean;
  onMenuButton: (conn: Connection, button: HTMLElement, phase: "press" | "click" | "key") => void;
  tabIndex?: number;
}) {
  const button = { variant: "ghost", size: "icon", tabIndex } as const;
  return (
    <div className="flex items-center gap-1">
      {onConnect && (
        <Button
          {...button}
          className={cn(ACTION_BUTTON, "text-green-500 hover:text-green-600")}
          onClick={(e) => {
            e.stopPropagation();
            // The second click of a double-click must not open a second session.
            if (e.detail <= 1) onConnect(conn);
          }}
          aria-label={`Connect to ${conn.name}`}
          title="Connect"
          data-testid={`connect-button-${conn.id}`}
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      <Button
        {...button}
        className={ACTION_BUTTON}
        // Seen before the menu's close-on-outside-press, so a second press only shuts it.
        onMouseDown={(e) => onMenuButton(conn, e.currentTarget, "press")}
        onClick={(e) => {
          e.stopPropagation();
          // A keyboard click (detail 0) had no press of its own to read.
          onMenuButton(conn, e.currentTarget, e.detail > 0 ? "click" : "key");
        }}
        aria-label={`More actions for ${conn.name}`}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-testid={`connection-more-${conn.id}`}
      >
        <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

/** The first tab showing a live terminal of `connectionId`, or -1. */
function tabOf(connectionId: string): number {
  return useTerminalsStore
    .getState()
    .tabs.findIndex((tab) => tab.panes.some((p) => p.connection?.id === connectionId && !p.error && !p.ended));
}

/**
 * The row's menu, most used first: what to do on the host, then copying its
 * command, then changing the connection itself, and Delete apart at the end.
 * An item that asks more before acting (a form, a dialog, a question) ends in "…".
 */
function rowMenuItems(
  conn: Connection,
  credentials: Credential[],
  { onEdit, onDelete, onClone, onConnect, onScp, onBrowse, onRunCommand, onRunScript, onPasteSnippet, onMove }: ConnectionRowActions,
): ContextMenuItem[] {
  // No Connect: the row itself (click, Enter) and its play button connect.
  const items: ContextMenuItem[] = [];
  const onHost = !isForwardConnection(conn);
  // Where to open it this once, when the default open mode is not wanted.
  if (onConnect && onHost) {
    // As the + menu: beside the tab on screen, while it has room for one more.
    const { tabs, activeTabId } = useTerminalsStore.getState();
    const active = tabs.find((t) => t.id === activeTabId);
    if (active && active.panes.length < MAX_PANES) {
      items.push({
        label: "Open in split",
        icon: <SplitSquareHorizontal className="h-3.5 w-3.5" />,
        onClick: () => void useTerminalsStore.getState().connect(conn, { mode: "split_right" }).catch(() => {}),
        testId: `open-in-split-${conn.id}`,
      });
    }
    items.push({
      label: "Open in new window",
      icon: <AppWindow className="h-3.5 w-3.5" />,
      onClick: () => void openInNewWindow(conn).catch(() => {}),
      testId: `open-in-window-${conn.id}`,
    });
  }
  if (onBrowse && onHost) {
    items.push({
      label: "Browse files",
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      onClick: () => onBrowse(conn),
      testId: `browse-files-${conn.id}`,
    });
  }
  if (onScp && onHost) {
    items.push({
      label: "Transfer files…",
      icon: <ArrowUpDown className="h-3.5 w-3.5" />,
      onClick: () => onScp(conn),
      testId: `scp-open-${conn.id}`,
    });
  }
  if (onRunCommand && onHost) {
    items.push({
      label: "Run a command…",
      icon: <SquareTerminal className="h-3.5 w-3.5" />,
      onClick: () => onRunCommand(conn),
      testId: `run-command-${conn.id}`,
    });
  }
  if (onRunScript && onHost) {
    items.push({
      label: "Run a script…",
      icon: <FileCode className="h-3.5 w-3.5" />,
      onClick: () => onRunScript(conn),
      testId: `run-script-${conn.id}`,
    });
  }
  if (onPasteSnippet && onHost) {
    items.push({
      label: "Paste a snippet…",
      icon: <Braces className="h-3.5 w-3.5" />,
      onClick: () => onPasteSnippet(conn),
      testId: `paste-snippet-${conn.id}`,
    });
  }
  // What it has open here: a way to it, and a way to close it all.
  const tab = tabOf(conn.id);
  if (tab >= 0) {
    items.push({
      label: "Go to its terminal",
      icon: <ArrowRight className="h-3.5 w-3.5" />,
      onClick: () => {
        // Read again: it may have closed while the menu was open.
        const { tabs, selectTabByIndex } = useTerminalsStore.getState();
        const at = tabOf(conn.id);
        if (at < 0) return;
        selectTabByIndex(at);
        // Its pane, in a tab split between hosts.
        const pane = tabs[at].panes.find((p) => p.connection?.id === conn.id && !p.error && !p.ended);
        if (pane) requestAnimationFrame(() => focusSession(pane.sessionId));
      },
      testId: `go-to-terminal-${conn.id}`,
    });
  }
  if (describeOpen(openHere(conn.id))) {
    items.push({
      label: "Disconnect…",
      icon: <Unplug className="h-3.5 w-3.5" />,
      onClick: () =>
        useDialogsStore
          .getState()
          .setConfirmTagAction({ kind: "disconnect", label: conn.name, connections: [conn], row: true }),
      testId: `disconnect-connection-${conn.id}`,
    });
  }
  if (items.length > 0) items.push({ separator: true });
  items.push({
    label: "Copy SSH command",
    icon: <Clipboard className="h-3.5 w-3.5" />,
    onClick: () => {
      const cmd = buildSshCommand(conn, credentials);
      // Best-effort; clipboard is async but we don't need to wait.
      navigator.clipboard?.writeText(cmd).catch(() => {
        /* surfacing this would require a toast plumbed from App.tsx;
           the menu has already closed by now. */
      });
    },
  });
  items.push({ separator: true });
  items.push({
    label: "Edit…",
    icon: <Edit className="h-3.5 w-3.5" />,
    onClick: () => onEdit(conn),
    testId: `edit-connection-${conn.id}`,
  });
  items.push({
    label: "Clone…",
    icon: <Copy className="h-3.5 w-3.5" />,
    onClick: () => onClone(conn),
    testId: `clone-connection-${conn.id}`,
  });
  if (onMove) {
    items.push({
      label: "Move to folder…",
      icon: <FolderInput className="h-3.5 w-3.5" />,
      onClick: () => onMove(conn),
    });
  }
  items.push({ separator: true });
  items.push({
    label: "Delete…",
    icon: <Trash2 className="h-3.5 w-3.5" />,
    destructive: true,
    onClick: () => onDelete(conn.id),
    testId: `delete-connection-${conn.id}`,
  });
  return items;
}

/**
 * Right-click context menu for any connection row/tile. We track which
 * connection the menu was opened for so the items list can close over the
 * correct connection without re-creating itself for every row.
 *
 * Render `menu` once beside the rows and pass `rowMenuProps` to each of them.
 */
export function useConnectionRowMenu(credentials: Credential[], actions: ConnectionRowActions) {
  const ctx = useContextMenu();
  const [ctxConn, setCtxConn] = React.useState<Connection | null>(null);

  const onRowContextMenu = useLatestCallback((conn: Connection, e: React.MouseEvent) => {
    setCtxConn(conn);
    setMenuButton(null);
    ctx.open(e);
  });
  const onRowKeyDown = useLatestCallback(
    (conn: Connection, e: React.KeyboardEvent<HTMLElement>) => {
      // Keyboard alternative for the context menu (Shift+F10 or
      // the ContextMenu key). The container-level roving-focus
      // handler still runs on bubble for arrows / Home / End.
      if (isContextMenuKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        setCtxConn(conn);
        setMenuButton(null);
        ctx.openAt(e.currentTarget);
        return;
      }
      // Delete (or Cmd+Backspace on macOS) on the row itself, not on one of its buttons:
      // the rows picked when this is one of them, else this one. Both ask first, and can be undone.
      if (e.target !== e.currentTarget) return;
      if (e.key !== "Delete" && !(e.metaKey && e.key === "Backspace")) return;
      e.preventDefault();
      e.stopPropagation();
      const { selected } = useConnectionSelectionStore.getState();
      if (selected.size > 1 && selected.has(conn.id)) {
        const picked = useConnectionsStore.getState().connections.filter((c) => selected.has(c.id));
        runGroupAction("delete", { label: `${picked.length} selected`, connections: picked, selection: true });
      } else {
        actions.onDelete(conn.id);
      }
    },
  );

  // The ⋯ button the open menu hangs from, if it was opened from one.
  const [menuButton, setMenuButton] = React.useState<HTMLElement | null>(null);
  // Whether the press that leads to this click found that button's menu open:
  // the press itself closes the menu (outside press), and the click must not
  // reopen it. Only good for the click of that same press.
  const pressedOpen = React.useRef(false);
  const onRowMenuButton = useLatestCallback(
    (conn: Connection, button: HTMLElement, phase: "press" | "click" | "key") => {
      if (phase === "press") {
        pressedOpen.current = !!ctx.state && menuButton === button;
        if (pressedOpen.current) {
          // A click comes right after its mouseup, in the same task; a press
          // released elsewhere has none, so forget it once that task is over.
          window.addEventListener(
            "mouseup",
            () => setTimeout(() => (pressedOpen.current = false)),
            { once: true },
          );
        }
        return;
      }
      const wasOpen = pressedOpen.current && phase === "click";
      pressedOpen.current = false;
      if (wasOpen) return;
      setCtxConn(conn);
      setMenuButton(button);
      ctx.openAt(button);
    },
  );

  const menu =
    ctx.state && ctxConn ? (
      <ContextMenu
        // A menu for another row starts afresh: focus, highlight and focus restore.
        key={ctxConn.id}
        position={ctx.state}
        onClose={() => {
          ctx.close();
          setCtxConn(null);
          setMenuButton(null);
        }}
        ariaLabel={`Actions for ${ctxConn.name}`}
        // macOS WebKit does not focus a button on click, so name it; in a
        // one-tab-stop layout ⋯ is out of the tab order, so its row instead.
        restoreFocusTo={
          menuButton && menuButton.tabIndex < 0
            ? menuButton.closest<HTMLElement>("[data-roving-index]")
            : menuButton
        }
        items={rowMenuItems(ctxConn, credentials, actions)}
      />
    ) : null;

  // The connection whose ⋯ button has its menu open, for `aria-expanded`.
  const menuButtonOpenFor = ctx.state && menuButton ? (ctxConn?.id ?? null) : null;
  return { onRowContextMenu, onRowKeyDown, onRowMenuButton, menuButtonOpenFor, menu };
}

/**
 * `actions` as one object that keeps its identity, so rows need not re-render
 * for new handlers. It changes only when an optional action appears or goes,
 * since a row shows a button only for the actions it has.
 */
export function useStableRowActions(actions: ConnectionRowActions): ConnectionRowActions {
  const latest = React.useRef(actions);
  React.useLayoutEffect(() => {
    latest.current = actions;
  });
  const hasConnect = !!actions.onConnect;
  const hasScp = !!actions.onScp;
  const hasBrowse = !!actions.onBrowse;
  const hasRunCommand = !!actions.onRunCommand;
  const hasRunScript = !!actions.onRunScript;
  const hasPasteSnippet = !!actions.onPasteSnippet;
  const hasMove = !!actions.onMove;
  return React.useMemo(
    () => ({
      onEdit: (conn) => latest.current.onEdit(conn),
      onDelete: (id) => latest.current.onDelete(id),
      onClone: (conn) => latest.current.onClone(conn),
      onConnect: hasConnect ? (conn) => latest.current.onConnect?.(conn) : undefined,
      onScp: hasScp ? (conn) => latest.current.onScp?.(conn) : undefined,
      onBrowse: hasBrowse ? (conn) => latest.current.onBrowse?.(conn) : undefined,
      onRunCommand: hasRunCommand ? (conn) => latest.current.onRunCommand?.(conn) : undefined,
      onRunScript: hasRunScript ? (conn) => latest.current.onRunScript?.(conn) : undefined,
      onPasteSnippet: hasPasteSnippet ? (conn) => latest.current.onPasteSnippet?.(conn) : undefined,
      onMove: hasMove ? (conn) => latest.current.onMove?.(conn) : undefined,
    }),
    [hasConnect, hasScp, hasBrowse, hasRunCommand, hasRunScript, hasPasteSnippet, hasMove],
  );
}

interface ConnectionRowProps extends Omit<React.ComponentProps<"div">, "onClick"> {
  conn: Connection;
  credentials: Credential[];
  /** "tile" renders a card; otherwise a full-width row. */
  tile?: boolean;
  actions: ConnectionRowActions;
  /** Click on the row itself. */
  onActivate: (conn: Connection) => void;
  /** Picked for an action on several connections. */
  selected?: boolean;
  /**
   * A click with Ctrl/Cmd or Shift: true when it picked the row (in the
   * selection), so the click does not connect.
   */
  onSelectClick?: (conn: Connection, e: React.MouseEvent) => boolean;
  /** From `useConnectionRowMenu`. */
  onRowContextMenu: (conn: Connection, e: React.MouseEvent) => void;
  onRowKeyDown: (conn: Connection, e: React.KeyboardEvent<HTMLElement>) => void;
  /** The row's "More actions" button: opens the same menu, under it. */
  onRowMenuButton: (conn: Connection, button: HTMLElement, phase: "press" | "click" | "key") => void;
  /** This row's ⋯ menu is open (from `menuButtonOpenFor`). */
  menuOpen?: boolean;
  /** A press on the row, for a layout that can drag it. */
  onRowPointerDown?: (conn: Connection, e: React.PointerEvent<HTMLElement>) => void;
  /**
   * `tabIndex` of the row's action buttons, for a layout that is one tab stop.
   * Everything they do must then also be on the keyboard: Enter on the row
   * connects, and the rest is in the row's context menu.
   */
  actionTabIndex?: number;
}

/** A connection changed since the last Git Sync commit: a dot; the row's name says it in words. */
function ChangedSinceSync() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-orange-600 dark:bg-orange-500"
      title="Changed since the last Git Sync commit"
      data-testid="connection-changed-since-sync"
    >
    </span>
  );
}

/**
 * One connection, in any layout. Everything else on the element (its role, the
 * roving-focus props, a tree row's ARIA) comes from the layout through the
 * remaining props. Memoized: a list re-renders on every focus move and right
 * click, and with hundreds of rows that was most of the wait. Every function
 * passed here has to keep its identity, or this does nothing.
 */
export const ConnectionRow = React.memo(function ConnectionRow({
  conn,
  credentials,
  tile = false,
  actions,
  onActivate,
  selected = false,
  onSelectClick,
  onRowContextMenu,
  onRowKeyDown,
  onRowMenuButton,
  menuOpen = false,
  onRowPointerDown,
  actionTabIndex,
  className,
  style,
  ...rowProps
}: ConnectionRowProps) {
  // Unsynced: a boolean per row, so only a row whose mark changes redraws.
  const changedSinceSync = useGitSyncStore((s) => s.changedConnections.has(conn.name));
  const selecting = useConnectionSelectionStore((s) => s.selecting);
  // In Select mode, a tick box says what a click does; the row's name says "selected".
  const tickBox = selecting && (
    <Checkbox
      checked={selected}
      tabIndex={-1}
      aria-hidden="true"
      className="pointer-events-none shrink-0"
      data-testid={`connection-select-${conn.id}`}
    />
  );
  // A boolean per row, as above: only a row whose mark changes redraws.
  const openInTerminal = useTerminalsStore((s) =>
    s.tabs.some((tab) => tab.panes.some((p) => p.connection?.id === conn.id && !p.error && !p.ended)),
  );
  const colorName = connectionColorName(conn, useTagColors());
  const color = getColorHex(colorName);
  const credentialName = conn.credential_id
    ? (credentials.find((c) => c.id === conn.credential_id)?.name ?? null)
    : null;
  return (
    <div
      role="listitem"
      {...rowProps}
      data-testid={`connection-row-${conn.id}`}
      data-name={conn.name}
      aria-label={`${conn.name}${conn.type === "direct" ? "" : `, ${KIND_LABELS[conn.type].toLowerCase()}`}${isOpenToNetwork(conn) ? ", open to the network" : ""}${conn.tags && conn.tags.length > 0 ? `, tagged ${conn.tags.join(", ")}` : ""}${openInTerminal ? ", open in a terminal" : ""}${changedSinceSync ? ", changed since the last Git Sync commit" : ""}${selected ? ", selected" : ""}`}
      data-selected={selected || undefined}
      className={cn(
        "group rounded-lg cursor-pointer transition-colors hover:bg-accent",
        // Rows off screen skip layout and paint, as in the Files view.
        "[content-visibility:auto]",
        // The content's height: a tile is 142 px with its padding and border, on screen or
        // not, so a row sized before its tiles are drawn cannot cut their buttons.
        tile ? "[contain-intrinsic-size:auto_116px]" : "[contain-intrinsic-size:auto_62px]",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        tile ? "border p-3 flex flex-col gap-2 h-full" : "flex flex-wrap items-center gap-3 p-3",
        selected && "bg-accent ring-2 ring-primary/60",
        className,
      )}
      style={color ? { ...style, borderLeft: `3px solid ${color}` } : style}
      data-color={colorName}
      // The second click of a double-click must not activate again
      // (it used to open two sessions).
      onClick={(e) => {
        if (onSelectClick?.(conn, e)) return;
        if (e.detail <= 1) onActivate(conn);
      }}
      // Shift-click picks a range of rows, not the text between them.
      onMouseDown={onSelectClick && ((e) => e.shiftKey && e.preventDefault())}
      onContextMenu={(e) => onRowContextMenu(conn, e)}
      onKeyDown={(e) => onRowKeyDown(conn, e)}
      onPointerDown={onRowPointerDown && ((e) => onRowPointerDown(conn, e))}
    >
      {tile ? (
        <>
          {/* Each line of a tile has one height, with or without a badge: every tile is as high as the others. */}
          <div className="flex h-6 items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {tickBox}
              <ConnIcon conn={conn} className="shrink-0" />
              <span className="font-medium text-sm truncate">{conn.name}</span>
              {openInTerminal && <OpenSessionMark id={conn.id} />}
              {changedSinceSync && <ChangedSinceSync />}
            </div>
            <TypeBadge conn={conn} />
          </div>
          <p className="h-4 text-xs text-muted-foreground truncate">
            {describe(conn)}
            {credentialName && (
              <span className="ml-1 text-muted-foreground-soft">· {credentialName}</span>
            )}
          </p>
          {/* Always rendered (empty when untagged), and one line cut at the
              tile's edge, so the action row sits on the same baseline across
              every tile. What does not fit shows on hover. */}
          <div
            className="flex h-6 items-center gap-1 overflow-hidden"
            title={conn.tags?.join(", ")}
            data-testid="connection-tile-tags"
          >
            <OpenForwardBadge conn={conn} />
            <TagBadges tags={conn.tags} />
          </div>
          <div className="flex items-center justify-start mt-auto">
            <RowActions
              conn={conn}
              onConnect={actions.onConnect}
              onMenuButton={onRowMenuButton}
              menuOpen={menuOpen}
              tabIndex={actionTabIndex}
            />
          </div>
        </>
      ) : (
        <>
          {tickBox}
          <div className="flex-shrink-0">
            <ConnIcon conn={conn} />
          </div>
          {/* The name keeps its room: without it the actions go on a line of their own. */}
          <div className="flex-1 min-w-40">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium text-sm truncate">{conn.name}</span>
              {openInTerminal && <OpenSessionMark id={conn.id} />}
              {changedSinceSync && <ChangedSinceSync />}
              <TypeBadge conn={conn} />
              <OpenForwardBadge conn={conn} />
              <TagBadges tags={conn.tags} />
            </div>
            <p className="text-xs text-muted-foreground truncate">
              {describe(conn)}
              {credentialName && (
                <span className="ml-2 text-muted-foreground-soft">· {credentialName}</span>
              )}
            </p>
          </div>
          <div className="ml-auto">
            <RowActions
              conn={conn}
              onConnect={actions.onConnect}
              onMenuButton={onRowMenuButton}
              menuOpen={menuOpen}
              tabIndex={actionTabIndex}
            />
          </div>
        </>
      )}
    </div>
  );
});
