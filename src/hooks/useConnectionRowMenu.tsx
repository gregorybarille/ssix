import React from "react";
import {
  AppWindow,
  ArrowRight,
  ArrowUpDown,
  Braces,
  Clipboard,
  Copy,
  Edit,
  FileCode,
  FolderInput,
  FolderOpen,
  SplitSquareHorizontal,
  SquareTerminal,
  Unplug,
  Trash2,
} from "lucide-react";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { isForwardConnection } from "@/lib/sshTerms";
import { buildSshCommand } from "@/lib/ssh-command";
import { describeOpen, openHere } from "@/services/disconnect";
import { focusSession } from "@/services/terminalRegistry";
import { openInNewWindow } from "@/services/windowMove";
import { MAX_PANES } from "@/lib/paneLayout";
import { runGroupAction } from "@/services/groupActions";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection, Credential } from "@/types";
import { isContextMenuKey, type ContextMenuItem } from "@/components/common/ContextMenu";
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
  /** Show the Scripts view with the command to run once, and this connection picked as the host. */
  onRunCommand?: (connection: Connection) => void;
  /** Show the Scripts view with this connection picked as the host to run on. */
  onRunScript?: (connection: Connection) => void;
  /** Open a terminal on it and the snippet palette, to paste a saved command there. */
  onPasteSnippet?: (connection: Connection) => void;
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
  const anchored = useAnchoredMenu<Connection>({
    itemsFor: (conn) => rowMenuItems(conn, credentials, actions),
    keyOf: (conn) => conn.id,
    labelFor: (conn) => `Actions for ${conn.name}`,
    // macOS WebKit does not focus a button on click, so name it; in a
    // one-tab-stop layout ⋯ is out of the tab order, so its row instead.
    focusBackTo: (button) =>
      button && button.tabIndex < 0 ? button.closest<HTMLElement>("[data-roving-index]") : button,
  });

  const onRowContextMenu = useLatestCallback((conn: Connection, e: React.MouseEvent) =>
    anchored.openAtPointer(conn, e),
  );
  const onRowKeyDown = useLatestCallback(
    (conn: Connection, e: React.KeyboardEvent<HTMLElement>) => {
      // Keyboard alternative for the context menu (Shift+F10 or
      // the ContextMenu key). The container-level roving-focus
      // handler still runs on bubble for arrows / Home / End.
      if (isContextMenuKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        anchored.openUnder(conn, e.currentTarget, false);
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
    menu: anchored.menu,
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
