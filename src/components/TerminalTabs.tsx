import React, { useState } from "react";
import { Terminal } from "./Terminal";
import { FailedTerminal } from "./FailedTerminal";
import { AuthPrompt } from "./AuthPrompt";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { Button } from "./ui/button";
import {
  KeyRound,
  X,
  Plus,
  Radio,
  SplitSquareHorizontal,
  SplitSquareVertical,
  ChevronDown,
  FolderOpen,
  CircleCheck,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { AppSettings, Connection, OpenMode } from "@/types";
import { getColorHex } from "@/lib/colors";
import { isPanelOpen, markArrowed, nobodyTypingElsewhere } from "@/lib/focus";
import { activeSessionId, focusSession } from "@/lib/terminalRegistry";
import type { ReconnectState } from "@/lib/reconnect";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { BroadcastToggle } from "./terminal/BroadcastToggle";
import { TerminalLinkConfirm } from "./terminal/TerminalLinkConfirm";
import { TerminalPaneOverlays } from "./terminal/TerminalPaneOverlays";
import { shellFolder } from "@/lib/shellMarks";
import { browseFiles } from "@/store/useSftpStore";
import { Group, Panel, Separator as PanelSeparator } from "react-resizable-panels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  ContextMenu,
  isContextMenuKey,
  useContextMenu,
  type ContextMenuItem,
} from "./ContextMenu";

export interface TerminalSession {
  /** Unique ID returned by ssh_connect, or a synthetic ID for failed sessions. */
  sessionId: string;
  connectionName: string;
  /** Set when the connection attempt failed before a shell was opened. */
  error?: string;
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
  /** A long command ended while the pane was not on screen; cleared when it is. */
  commandFinished?: boolean;
}

export type SplitMode = "single" | "horizontal" | "vertical";

export interface TerminalTab {
  id: string;
  mode: SplitMode;
  panes: TerminalSession[]; // length 1 or 2
  /** What is typed in one pane also goes to the others. See `terminal/broadcastInput.ts`. */
  broadcast?: boolean;
  /** The panes the last broadcast paste could not safely go to, by connection name. */
  broadcastSkipped?: string[];
}

interface TerminalTabsProps {
  tabs: TerminalTab[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  /** Several tabs closed with one menu action. */
  onCloseTabs: (tabIds: string[]) => void;
  onClosePane: (tabId: string, sessionId: string) => void;
  onNewTab: (mode: OpenMode) => void;
  onRetry: (conn: Connection, sessionId: string) => void;
  onEdit: (conn: Connection, sessionId: string) => void;
  settings?: AppSettings;
  /**
   * Another view is showing. Everything stays mounted, so terminals keep their
   * scrollback and go on receiving output, but nothing here takes space or keys.
   */
  hidden?: boolean;
}

/** The frame that says broadcast is on, around everything it reaches. */
function BroadcastFrame() {
  return (
    <div
      aria-hidden="true"
      data-testid="broadcast-indicator"
      className="pointer-events-none absolute inset-0 z-30 border-2 border-destructive"
    />
  );
}

// Memoized, with handlers that keep their identity: App re-renders often (a tab
// switch, a dialog, a forward count), and that must not redraw every pane.
const PaneRenderer = React.memo(function PaneRenderer({
  tabId,
  session,
  alone,
  isVisible,
  onClosePane,
  onRetryPane,
  onEditPane,
  settings,
}: {
  tabId: string;
  session: TerminalSession;
  /** The only pane of its tab. */
  alone: boolean;
  isVisible: boolean;
  onClosePane: (tabId: string, sessionId: string) => void;
  onRetryPane: (conn: Connection, sessionId: string) => void;
  onEditPane: (conn: Connection, sessionId: string) => void;
  settings?: AppSettings;
}) {
  const onClose = () => onClosePane(tabId, session.sessionId);
  const onRetry = (conn: Connection) => onRetryPane(conn, session.sessionId);
  const onEdit = (conn: Connection) => onEditPane(conn, session.sessionId);
  // A shell that lost its connection keeps its <Terminal> mounted, always at
  // this position in the tree, so its scrollback survives the reconnect.
  const neverConnected = !session.reconnect && (session.error || session.retrying);
  const authPrompt = useAuthPromptStore((state) => state.prompts[session.sessionId]);
  // The pane holds the connection as it was opened; its look follows later edits.
  const saved = useConnectionsStore((s) =>
    s.connections.find((c) => c.id === session.connection?.id),
  );
  // Closing a split leaves this terminal as it was, and the keyboard with a pane
  // that is gone: it comes here, unless a panel or someone typing has it. The
  // question that closed the pane is still open then, so it waits for the answer.
  const askingToClose = useDialogsStore((state) => state.confirmClosePane !== null);
  const wasAlone = React.useRef(alone);
  const keyboardOwed = React.useRef(false);
  React.useEffect(() => {
    if (alone && !wasAlone.current) keyboardOwed.current = true;
    wasAlone.current = alone;
    if (!keyboardOwed.current || askingToClose) return;
    keyboardOwed.current = false;
    if (isVisible && !isPanelOpen() && nobodyTypingElsewhere(null)) {
      focusSession(session.sessionId);
    }
  }, [alone, askingToClose, isVisible, session.sessionId]);
  // A login prompt has the whole pane until it closes, also over a shell that is
  // reconnecting. Its terminal stays where it is underneath, inert: it keeps its
  // scrollback, and cannot take the focus and an answer with it from the prompt.
  // Whether it gets the focus back is up to the prompt (see `AuthPrompt`).
  return (
    <>
      {!neverConnected && (
        <div className="contents" inert={!!authPrompt}>
          <Terminal
            sessionId={session.sessionId}
            isVisible={isVisible}
            onDisconnect={onClose}
            settings={settings}
            connection={saved ?? session.connection}
          />
          <TerminalPaneOverlays
            sessionId={session.sessionId}
            isVisible={isVisible && !authPrompt}
            statusShown={!!session.reconnect}
          />
        </div>
      )}
      {authPrompt ? (
        <AuthPrompt
          key={authPrompt.prompt_id}
          request={authPrompt}
          isVisible={isVisible}
          reconnecting={!!session.reconnect}
          onFocusReleased={() => focusSession(session.sessionId)}
          onAnswer={(answers) => useAuthPromptStore.getState().answer(session.sessionId, answers)}
          // A dropped shell keeps its pane: Cancel ends the attempt, which stops
          // the reconnect and leaves the status bar with Retry.
          onCancel={
            session.reconnect
              ? () => useAuthPromptStore.getState().cancel(session.sessionId)
              : onClose
          }
        />
      ) : (
        (neverConnected || session.reconnect) && (
          <FailedTerminal
            connectionName={session.connectionName}
            error={session.error}
            connection={session.connection}
            isVisible={isVisible}
            retrying={session.retrying}
            reconnect={session.reconnect}
            onCancelReconnect={() =>
              void useTerminalsStore.getState().cancelReconnect(session.sessionId)
            }
            onRetry={(conn) => onRetry(conn)}
            onEdit={(conn) => onEdit(conn)}
            onClose={onClose}
          />
        )
      )}
    </>
  );
});

export function TerminalTabs({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onCloseTabs,
  onClosePane,
  onNewTab,
  onRetry,
  onEdit,
  settings,
  hidden = false,
}: TerminalTabsProps) {
  const closePane = useLatestCallback(onClosePane);
  const retryPane = useLatestCallback(onRetry);
  const editPane = useLatestCallback(onEdit);
  const [menuOpen, setMenuOpen] = useState(false);
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const tabRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const prompts = useAuthPromptStore((state) => state.prompts);

  // Right-click context menu for terminal tabs.
  const ctx = useContextMenu();
  const [ctxTabId, setCtxTabId] = React.useState<string | null>(null);
  const openTabContextMenu = (e: React.MouseEvent, tabId: string) => {
    setCtxTabId(tabId);
    ctx.open(e);
  };
  const { toggleBroadcast, setBroadcast } = useTerminalsStore.getState();
  /** Who receives what is typed: this tab, every tab, the tabs of a tag, or none. */
  const broadcastItems = (tab: TerminalTab): ContextMenuItem[] => {
    const connections = useConnectionsStore.getState().connections;
    // Tags as the connection has them now, not as it was when the tab opened.
    const tagsOf = (pane: TerminalSession) =>
      (connections.find((c) => c.id === pane.connection?.id) ?? pane.connection)?.tags ?? [];
    // Tags compare ignoring case, as everywhere else.
    const tags = new Map<string, string>();
    for (const tag of tab.panes.flatMap(tagsOf)) {
      if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    }
    const icon = <Radio className="h-3.5 w-3.5" />;
    return [
      {
        label: tab.broadcast ? "Stop broadcasting in this tab" : "Broadcast in this tab",
        icon,
        onClick: () => toggleBroadcast(tab.id),
        testId: "terminal-tab-broadcast",
      },
      {
        label: "Broadcast in all tabs",
        icon,
        disabled: tabs.every((t) => t.broadcast),
        onClick: () => setBroadcast(tabs.map((t) => t.id)),
        testId: "terminal-tab-broadcast-all",
      },
      ...[...tags].map(([key, tag]) => {
        // Every pane must carry it: a split tab with an untagged pane would send there too.
        const tagged = tabs
          .filter((t) => t.panes.every((pane) => tagsOf(pane).some((x) => x.toLowerCase() === key)))
          .map((t) => t.id);
        return {
          label: `Broadcast in tabs tagged ${tag}`,
          icon,
          // No tab picked would quietly stop broadcast everywhere.
          disabled: tagged.length === 0,
          onClick: () => setBroadcast(tagged),
          testId: "terminal-tab-broadcast-tag",
        };
      }),
      {
        label: "Stop broadcast in every tab",
        icon: <X className="h-3.5 w-3.5" />,
        disabled: !tabs.some((t) => t.broadcast),
        onClick: () => setBroadcast([]),
        testId: "terminal-tab-broadcast-stop",
      },
    ];
  };
  const buildTabItems = (tabId: string): ContextMenuItem[] => {
    const idx = tabs.findIndex((t) => t.id === tabId);
    const tab = tabs[idx];
    if (!tab) return [];
    const otherTabs = tabs.filter((t) => t.id !== tabId);
    const tabsToRight = tabs.slice(idx + 1);
    // One item per server: a split can hold two, or the same one twice. At
    // the folder its shell reported, when it did (the first pane's, for two).
    const servers = tab.panes.flatMap((pane) =>
      pane.connection ? [{ connection: pane.connection, folder: shellFolder(pane.sessionId) }] : [],
    );
    const distinct = servers.filter(
      (server, i) => servers.findIndex((s) => s.connection.id === server.connection.id) === i,
    );
    const browseItems: ContextMenuItem[] = distinct.map(({ connection, folder }) => ({
      label: distinct.length > 1 ? `Browse files on ${connection.name}` : "Browse files",
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      onClick: () => browseFiles(connection, folder),
      testId: "terminal-tab-browse",
    }));
    return [
      ...browseItems,
      ...(browseItems.length > 0 ? [{ separator: true as const }] : []),
      ...broadcastItems(tab),
      { separator: true as const },
      {
        label: "Close tab",
        icon: <X className="h-3.5 w-3.5" />,
        onClick: () => onCloseTab(tabId),
      },
      {
        label: "Close other tabs",
        icon: <X className="h-3.5 w-3.5" />,
        disabled: otherTabs.length === 0,
        onClick: () => onCloseTabs(otherTabs.map((t) => t.id)),
      },
      {
        label: "Close tabs to the right",
        icon: <X className="h-3.5 w-3.5" />,
        disabled: tabsToRight.length === 0,
        onClick: () => onCloseTabs(tabsToRight.map((t) => t.id)),
      },
    ];
  };

  // The mark of the arrow keys ends with the tab's turn on screen. Its blur ends
  // it too, but a shortcut can show another tab or view with no blur at all, and
  // coming back would find the tab still marked and keep its terminal waiting.
  React.useEffect(() => {
    tabRefs.current.forEach((el, id) => {
      if (hidden || id !== activeTabId) markArrowed(el, false);
    });
  }, [activeTabId, hidden]);
  // The tab on screen: a command that ended in it has been seen.
  const activeFinished = !!activeTab?.panes.some((p) => p.commandFinished);
  React.useEffect(() => {
    if (!hidden && activeFinished && activeTabId) {
      useTerminalsStore.getState().clearCommandFinished(activeTabId);
    }
  }, [hidden, activeFinished, activeTabId]);

  const focusTabAt = (index: number) => {
    const wrapped = (index + tabs.length) % tabs.length;
    const id = tabs[wrapped]?.id;
    if (!id) return;
    const el = tabRefs.current.get(id);
    if (el) markArrowed(el, true);
    el?.focus();
    onSelectTab(id);
  };

  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      focusTabAt(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusTabAt(index - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusTabAt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusTabAt(tabs.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      // The arrow keys leave the keyboard on the tab: this hands it to the terminal.
      e.preventDefault();
      const session = activeSessionId();
      if (session) focusSession(session);
    } else if (e.key === "Delete" && tabs[index]) {
      // Cmd+W is the global shortcut's: handled here too, it closed this tab
      // and then the one that became active.
      e.preventDefault();
      onCloseTab(tabs[index].id);
    } else if (isContextMenuKey(e) && tabs[index]) {
      // Keyboard alternative for the right-click context menu
      // (WCAG 2.1.1 — every mouse-only path must have a keyboard
      // equivalent). Anchor the menu to the bottom-left of the focused
      // tab button.
      e.preventDefault();
      e.stopPropagation();
      setCtxTabId(tabs[index].id);
      ctx.openAt(e.currentTarget);
    }
  };

  return (
    <div className="flex flex-col h-full" style={hidden ? { display: "none" } : undefined}>
      {/* Tab bar */}
      <div
        role="tablist"
        aria-label="Terminal sessions"
        className="flex items-center bg-card border-b border-border min-h-[36px] overflow-x-auto"
      >
        {tabs.map((tab, idx) => {
          const headSession = tab.panes[0];
          // Use first pane's color as the tab accent.
          const color = getColorHex(headSession?.connection?.color);
          const isActive = activeTabId === tab.id;
          const label = tab.panes.map((p) => p.connectionName).join(" | ");
          /*
           * Audit-3 follow-up P1#1: any pane in this tab with an
           * error contributes a 'failed' suffix to the tab's
           * accessible name. Without this, a screen-reader user
           * cycling through tabs has no way to know which one
           * needs attention — the visible red dot at line 226
           * is aria-hidden because it's a decorative glyph.
           */
          const hasFailure = tab.panes.some((p) => p.error);
          const splitSuffix =
            tab.mode !== "single" ? ` (${tab.mode} split)` : "";
          const failureSuffix = hasFailure ? " — connection failed" : "";
          const promptWaiting = tab.panes.some((p) => prompts[p.sessionId]);
          const promptSuffix = promptWaiting ? " — login prompt waiting" : "";
          /*
           * Audit-3 follow-up P2#5: append the keyboard close hint
           * to the active tab's accessible name. The visible "x"
           * is mouse-only (aria-hidden because nesting an
           * interactive element inside a role="tab" button is
           * invalid HTML), so AT users have no way to discover
           * Delete / Cmd+W from the visible UI. Only annotate the
           * focused/active tab to avoid spamming the announcement
           * for every tab in the list.
           */
          const closeHintSuffix = isActive
            ? " — press Delete to close"
            : "";
          const broadcastSuffix = tab.broadcast ? " — broadcasting input" : "";
          const finished = tab.panes.some((p) => p.commandFinished);
          const finishedSuffix = finished ? " — command finished" : "";
          return (
            <button
              key={tab.id}
              ref={(el) => {
                if (el) tabRefs.current.set(tab.id, el);
                else tabRefs.current.delete(tab.id);
              }}
              role="tab"
              type="button"
              id={`terminal-tab-${tab.id}`}
              aria-controls={`terminal-panel-${tab.id}`}
              aria-selected={isActive}
              aria-label={`Terminal ${label}${splitSuffix}${failureSuffix}${promptSuffix}${broadcastSuffix}${finishedSuffix}${closeHintSuffix}`}
              tabIndex={isActive ? 0 : -1}
              className={cn(
                "group flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-border/80 shadow-[inset_-1px_0_0_hsl(var(--border))] shrink-0 max-w-[200px] transition-colors text-left",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                isActive
                  ? "bg-background text-foreground shadow-[inset_-1px_0_0_hsl(var(--border)),inset_0_-2px_0_hsl(var(--primary))]"
                  : "bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
              style={color ? { borderLeft: `3px solid ${color}` } : undefined}
              onClick={() => onSelectTab(tab.id)}
              onBlur={(e) => markArrowed(e.currentTarget, false)}
              onContextMenu={(e) => openTabContextMenu(e, tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {tab.panes.some((p) => p.error) && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-destructive shrink-0"
                  title="Connection failed"
                  aria-hidden="true"
                />
              )}
              {promptWaiting && (
                <span
                  className="shrink-0 text-primary"
                  title="Login prompt waiting"
                  aria-hidden="true"
                  data-testid="terminal-tab-prompt-waiting"
                >
                  <KeyRound className="h-3 w-3" />
                </span>
              )}
              {tab.broadcast && (
                <Radio aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-destructive" />
              )}
              {finished && (
                <span title="A long command finished" aria-hidden="true" data-testid="terminal-tab-command-finished">
                  <CircleCheck className="h-3 w-3 shrink-0 text-primary" />
                </span>
              )}
              <span className="truncate">{label}</span>
              {tab.mode !== "single" && (
                <span
                  className="text-muted-foreground-soft text-[10px] shrink-0"
                  aria-hidden="true"
                >
                  ({tab.mode === "horizontal" ? "⇆" : "⇅"})
                </span>
              )}
              {/*
               * Visual close affordance for mouse users. Keyboard users
               * close the focused tab with Delete (or Cmd/Ctrl+W). We
               * intentionally avoid nesting an interactive element inside
               * the role=tab button (invalid HTML); this span is mouse-only.
               */}
              <span
                aria-hidden="true"
                data-testid={`close-tab-${tab.id}`}
                className="ml-1 rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-destructive/20 hover:text-destructive transition-opacity"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </span>
            </button>
          );
        })}

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-auto px-1 mx-1 shrink-0"
              title="Open a new tab or split"
              aria-label="Open a new tab or split"
              data-testid="terminal-new-menu"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <ChevronDown className="h-3 w-3 ml-0.5" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => onNewTab("tab")}>
              <Plus aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
              New tab
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => onNewTab("split_right")}
              data-testid="terminal-new-split-right"
              disabled={
                !activeTabId ||
                (tabs.find((t) => t.id === activeTabId)?.panes.length ?? 0) >= 2
              }
            >
              <SplitSquareHorizontal aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
              Split right
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => onNewTab("split_down")}
              data-testid="terminal-new-split-down"
              disabled={
                !activeTabId ||
                (tabs.find((t) => t.id === activeTabId)?.panes.length ?? 0) >= 2
              }
            >
              <SplitSquareVertical aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
              Split down
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {activeTab && <BroadcastToggle tab={activeTab} tabs={tabs} />}
      </div>

      {/* Tab bodies — all mounted, only active is visible */}
      <div className="flex-1 min-h-0 relative">
        {tabs.map((tab) => {
          const isActiveTab = tab.id === activeTabId;
          // One tree whatever the number of panes: splitting a tab or closing a
          // split changes the Panels beside a terminal, and never the terminal.
          const direction = tab.mode === "vertical" ? "vertical" : "horizontal";
          return (
            <div
              key={tab.id}
              role="tabpanel"
              id={`terminal-panel-${tab.id}`}
              aria-labelledby={`terminal-tab-${tab.id}`}
              className="absolute inset-0"
              style={{ display: isActiveTab ? "block" : "none" }}
            >
              {tab.broadcast && <BroadcastFrame />}
              <Group orientation={direction} className="h-full">
                {tab.panes.map((pane, idx) => (
                  <React.Fragment key={pane.sessionId}>
                    {idx > 0 && (
                      <PanelSeparator
                        data-testid="terminal-split-separator"
                        className={cn(
                          "bg-border hover:bg-primary/30 transition-colors",
                          direction === "horizontal" ? "w-px" : "h-px",
                        )}
                      />
                    )}
                    <Panel id={pane.sessionId} minSize="15%">
                      <div className="h-full w-full relative">
                        <PaneRenderer
                          tabId={tab.id}
                          session={pane}
                          alone={tab.panes.length === 1}
                          isVisible={isActiveTab && !hidden}
                          onClosePane={closePane}
                          onRetryPane={retryPane}
                          onEditPane={editPane}
                          settings={settings}
                        />
                      </div>
                    </Panel>
                  </React.Fragment>
                ))}
              </Group>
            </div>
          );
        })}
      </div>
      {ctx.state && ctxTabId && (
        <ContextMenu
          position={ctx.state}
          onClose={() => {
            ctx.close();
            setCtxTabId(null);
          }}
          ariaLabel="Tab actions"
          items={buildTabItems(ctxTabId)}
        />
      )}
      <TerminalLinkConfirm />
    </div>
  );
}
