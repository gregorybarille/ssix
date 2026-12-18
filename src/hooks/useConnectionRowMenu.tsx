import React from "react";
import {
  AppWindow,
  ArrowRight,
  ArrowUpDown,
  Clipboard,
  Copy,
  Edit,
  FolderInput,
  FolderOpen,
  KeyRound,
  Play,
  SplitSquareHorizontal,
  SquareTerminal,
  Unplug,
  Trash2,
} from "lucide-react";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { isForwardConnection } from "@/lib/sshTerms";
import { buildSshCommand } from "@/lib/ssh-command";
import { isOpen } from "@/services/disconnect";
import { focusSession } from "@/services/terminalRegistry";
import { openInNewWindow } from "@/services/windowMove";
import { MAX_PANES } from "@/lib/paneLayout";
import { groupMenuItems, runSelectionAction } from "@/services/groupActions";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection, Credential } from "@/types";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { useAnchoredMenu } from "@/components/common/AnchoredMenu";

/*
 * The menu of a connection's row, the same in the list, the tiles and the
 * folder tree: what the row can do (`ConnectionRowActions`), the items built
 * from it, and the hooks the lists use to open it and to keep the actions'
 * identity for their memoized rows.
 */

/** What a connection's row and its context menu can do. */
export interface ConnectionRowActions {
  onEdit: (connection: Connection) => void;
  onDelete: (id: string) => void;
  onClone: (connection: Connection) => void;
  onConnect?: (connection: Connection) => void;
  onScp?: (connection: Connection) => void;
  onBrowse?: (connection: Connection) => void;
  /** Open the Run panel with this connection picked as the host. */
  onRun?: (connection: Connection) => void;
  /** Offered in the context menu only: the row's keyboard path to another folder. */
  onMove?: (connection: Connection) => void;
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
  { onEdit, onDelete, onClone, onConnect, onScp, onBrowse, onRun, onMove }: ConnectionRowActions,
): ContextMenuItem[] {
  // No Connect on a host: the row itself (double-click, Enter) and its play button connect,
  // and Open in split and the rest say where.
  const items: ContextMenuItem[] = [];
  const onHost = !isForwardConnection(conn);
  // Where to open it this once, when the default open mode is not wanted.
  if (onConnect && onHost) {
    // As the + menu: beside the tab on screen, while it has room for one more.
    const { tabs, activeTabId } = useTerminalsStore.getState();
    const active = tabs.find((t) => t.id === activeTabId);
    items.push({
      label: "Open in split",
      icon: <SplitSquareHorizontal className="h-3.5 w-3.5" />,
      disabled: !active || active.panes.length >= MAX_PANES,
      onClick: () => void useTerminalsStore.getState().connect(conn, { mode: "split_right" }).catch(() => {}),
      testId: `open-in-split-${conn.id}`,
    });
    items.push({
      label: "Open in new window",
      icon: <AppWindow className="h-3.5 w-3.5" />,
      onClick: () => void openInNewWindow(conn).catch(() => {}),
      testId: `open-in-window-${conn.id}`,
    });
    // Anything else opens on the login of the terminals it has.
    if (useSettingsStore.getState().settings.share_logins && !conn.agent_forwarding) {
      items.push({
        label: "Open with a new login",
        icon: <KeyRound className="h-3.5 w-3.5" />,
        disabled: tabOf(conn.id) < 0,
        onClick: () => void useTerminalsStore.getState().connect(conn, { newLogin: true }).catch(() => {}),
        testId: `open-new-login-${conn.id}`,
      });
    }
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
  if (onRun && onHost) {
    items.push({
      label: "Run…",
      icon: <SquareTerminal className="h-3.5 w-3.5" />,
      onClick: () => onRun(conn),
      testId: `run-command-${conn.id}`,
    });
  }
  // A port forward has no tab to open it in: it starts, unless it runs.
  if (onConnect && !onHost) {
    items.push({
      label: "Connect",
      icon: <Play className="h-3.5 w-3.5" />,
      disabled: isOpen(conn.id),
      onClick: () => onConnect(conn),
      testId: `row-menu-connect-${conn.id}`,
    });
  }
  // What it has open: a way to it, and a way to close it all. Left out while nothing is.
  if (onHost) {
    items.push({
      label: "Go to its terminal",
      icon: <ArrowRight className="h-3.5 w-3.5" />,
      disabled: tabOf(conn.id) < 0,
      onClick: () => {
        // Read again: it may have closed while the menu was open.
        const { tabs, selectTabByIndex } = useTerminalsStore.getState();
        const at = tabOf(conn.id);
        if (at < 0) return;
        selectTabByIndex(at);
        // Its pane, in a tab split between hosts.
        const pane = tabs[at].panes.find((p) => p.connection?.id === conn.id && !p.error && !p.ended);
        if (!pane) return;
        const { maximizedPaneId } = tabs[at];
        // Behind a maximized pane it could not take the keyboard.
        if (maximizedPaneId && maximizedPaneId !== pane.sessionId) {
          useTerminalsStore.getState().toggleMaximized(maximizedPaneId);
        }
        requestAnimationFrame(() => focusSession(pane.sessionId));
      },
      testId: `go-to-terminal-${conn.id}`,
    });
  }
  items.push({
    label: "Disconnect…",
    icon: <Unplug className="h-3.5 w-3.5" />,
    disabled: !isOpen(conn.id),
    onClick: () =>
      useDialogsStore
        .getState()
        .setConfirmTagAction({ kind: "disconnect", label: conn.name, connections: [conn], row: true }),
    testId: `disconnect-connection-${conn.id}`,
  });
  items.push({ separator: true });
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
  const anchored = useAnchoredMenu<Connection>({
    itemsFor: (conn) => rowMenuItems(conn, credentials, actions),
    keyOf: (conn) => conn.id,
    labelFor: (conn) => `Actions for ${conn.name}`,
    // macOS WebKit does not focus a button on click, so name it; in a
    // one-tab-stop layout ⋯ is out of the tab order, so its row instead.
    focusBackTo: (button) =>
      button && button.tabIndex < 0 ? button.closest<HTMLElement>("[data-roving-index]") : button,
  });

  // On one of several rows picked, the menu is theirs. On another row, that row is picked
  // first, so what the menu acts on is what is tinted.
  const several = useContextMenu();
  const picked = useConnectionSelectionStore((s) => s.selected);
  const connections = useConnectionsStore((s) => s.connections);
  const isForSeveral = (conn: Connection) => {
    const { selected, set } = useConnectionSelectionStore.getState();
    if (!selected.has(conn.id)) set([conn.id]);
    return selected.size > 1 && selected.has(conn.id);
  };
  const onRowContextMenu = useLatestCallback((conn: Connection, e: React.MouseEvent) =>
    isForSeveral(conn) ? several.open(e) : anchored.openAtPointer(conn, e),
  );
  const onRowKeyDown = useLatestCallback(
    (conn: Connection, e: React.KeyboardEvent<HTMLElement>) => {
      // Keyboard alternative for the context menu (Shift+F10 or
      // the ContextMenu key). The container-level roving-focus
      // handler still runs on bubble for arrows / Home / End.
      if (isContextMenuKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        if (isForSeveral(conn)) several.openAt(e.currentTarget);
        else anchored.openUnder(conn, e.currentTarget, false);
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
        runSelectionAction("delete");
      } else {
        actions.onDelete(conn.id);
      }
    },
  );
  const onRowMenuButton = useLatestCallback(
    (conn: Connection, button: HTMLElement, phase: "press" | "click" | "key") => {
      if (phase === "press") anchored.pressButton(button);
      else anchored.clickButton(conn, button, phase === "key");
    },
  );

  // The connection whose ⋯ button has its menu open, for `aria-expanded`.
  return {
    onRowContextMenu,
    onRowKeyDown,
    onRowMenuButton,
    menuButtonOpenFor: anchored.openFor,
    menu: several.state ? (
      <ContextMenu
        position={several.state}
        onClose={several.close}
        ariaLabel="Actions for the selected connections"
        items={groupMenuItems(
          connections.filter((c) => picked.has(c.id)),
          runSelectionAction,
          { testPrefix: "selection-menu" },
        )}
      />
    ) : (
      anchored.menu
    ),
  };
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
  const hasRun = !!actions.onRun;
  const hasMove = !!actions.onMove;
  return React.useMemo(
    () => ({
      onEdit: (conn) => latest.current.onEdit(conn),
      onDelete: (id) => latest.current.onDelete(id),
      onClone: (conn) => latest.current.onClone(conn),
      // On one of several rows picked, for all of them, as the menu and Delete are.
      onConnect: hasConnect
        ? (conn) => {
            const { selected } = useConnectionSelectionStore.getState();
            if (selected.size > 1 && selected.has(conn.id)) runSelectionAction("connect");
            else latest.current.onConnect?.(conn);
          }
        : undefined,
      onScp: hasScp ? (conn) => latest.current.onScp?.(conn) : undefined,
      onBrowse: hasBrowse ? (conn) => latest.current.onBrowse?.(conn) : undefined,
      onRun: hasRun ? (conn) => latest.current.onRun?.(conn) : undefined,
      onMove: hasMove ? (conn) => latest.current.onMove?.(conn) : undefined,
    }),
    [hasConnect, hasScp, hasBrowse, hasRun, hasMove],
  );
}
