import React, { useState } from "react";
import { Terminal } from "./Terminal";
import { FailedTerminal } from "./FailedTerminal";
import { AuthPrompt } from "./AuthPrompt";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { Button } from "@/components/ui/button";
import { PRESS_KEEPS_FOCUS } from "@/components/ui/dialog";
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
  ClipboardCopy,
  AppWindow,
  Copy,
  Maximize2,
  Minimize2,
  Save,
  TextCursorInput,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatCombo, MAXIMIZE_PANE_COMBO } from "@/hooks/useGlobalShortcuts";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { AppSettings, Connection, OpenMode } from "@/types";
import type { TerminalSession, TerminalTab } from "@/types/sessions";
import { colorCss, connectionColorName, doneTint } from "@/lib/colors";
import { ColorStripe } from "@/components/ui/color-stripe";
import { useTagColors } from "@/hooks/useTagColors";
import { isPanelOpen, markArrowed, nobodyTypingElsewhere } from "@/lib/focus";
import {
  activeSessionId,
  focusSession,
  isLiveShell,
  registeredTerminal,
  selectAllIn,
} from "@/services/terminalRegistry";
import { isBulkActionable } from "@/services/bulk-actions";
import { copyLast } from "@/services/copyLastOutput";
import { saveTerminalOutput } from "@/services/saveTerminalOutput";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { BroadcastToggle } from "./BroadcastToggle";
import { TerminalLinkConfirm } from "./TerminalLinkConfirm";
import { TerminalPaneOverlays } from "./TerminalPaneOverlays";
import { shellFolder } from "@/lib/shellMarks";
import { browseTargets } from "@/lib/browseTargets";
import { browseFiles } from "@/store/useSftpStore";
import { tabMovable } from "@/services/windowMove";
import { useTerminalMenu, type MenuPane } from "./TerminalMenu";
import { Group, Panel, Separator as PanelSeparator } from "react-resizable-panels";
import {
  broadcastAsks,
  broadcastGroups,
  broadcastTarget,
  freeBroadcastGroup,
  panesIn,
  layoutOf,
  MAX_PANES,
  paneIds,
  tabLabel,
  type PaneLayout,
} from "@/lib/paneLayout";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  isContextMenuKey,
  useContextMenu,
  type ContextMenuItem,
} from "@/components/common/ContextMenu";

/**
 * Open the hosts of a tab again in a new tab, as saved now: one alone in a tab,
 * several side by side (tiled, as a new split is). A failure shows in its pane.
 * A host deleted since (or waiting out its Undo) is left out.
 */
function duplicateTab(hosts: Connection[]): void {
  const saved = useConnectionsStore.getState().connections;
  const current = hosts.flatMap((host) => saved.filter((c) => c.id === host.id));
  const store = useTerminalsStore.getState();
  if (current.length === 0) return;
  if (current.length === 1) void store.connect(current[0], { mode: "tab" }).catch(() => {});
  else store.connectSplit(current);
}

export type { TerminalSession, TerminalTab };

interface TerminalTabsProps {
  tabs: TerminalTab[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  /** Several tabs closed with one menu action. */
  onCloseTabs: (tabIds: string[]) => void;
  onClosePane: (tabId: string, sessionId: string) => void;
  /** Without it there is no + menu: a detached window opens no connections. */
  /**
   * `"broadcast"`: pick several saved connections, to open as a broadcast group:
   * a new one, or `group` when they are to join one that is there.
   */
  onNewTab?: (mode: OpenMode | "broadcast", group?: number) => void;
  onRetry: (conn: Connection, sessionId: string) => void;
  onEdit: (conn: Connection, sessionId: string) => void;
  /** A tab's menu item that moves it to another window, its sessions still connected. */
  moveTab?: { label: string; onMove: (tabId: string, sessionId?: string) => void };
  /** Browse files in a tab's menu: only the main window has the Files view. */
  browse?: boolean;
  settings?: AppSettings;
  /**
   * Another view is showing. Everything stays mounted, so terminals keep their
   * scrollback and go on receiving output, but nothing here takes space or keys.
   */
  hidden?: boolean;
}

/** A pane as its terminal's menu names it, with its header's buttons in a split. */
const menuPane = (pane: TerminalSession, header?: MenuPane["header"]): MenuPane => ({
  sessionId: pane.sessionId,
  name: pane.connection?.name ?? pane.connectionName,
  live: isLiveShell(pane),
  header,
});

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

/** What a pane can ask of its tab bar, passed down unchanged. */
interface PaneActions {
  onClosePane: (tabId: string, sessionId: string) => void;
  onRetryPane: (conn: Connection, sessionId: string) => void;
  onEditPane: (conn: Connection, sessionId: string) => void;
  settings?: AppSettings;
}

/**
 * A tab's panes: the layout's empty slots, and its terminals over them. The
 * terminals sit flat, in an order that never changes, so splitting a pane or
 * closing one never remounts a terminal, which would lose its scrollback; each
 * one is placed over its slot as the slots move. See "L2a" in docs/windows.md.
 */
const TabBody = React.memo(function TabBody({
  tab,
  isActiveTab,
  hidden,
  onClosePane,
  onRetryPane,
  onEditPane,
  moveLabel,
  onMovePane,
  settings,
}: {
  tab: TerminalTab;
  isActiveTab: boolean;
  hidden: boolean;
  /** What moving to another window is called here; none where panes cannot move. */
  moveLabel?: string;
  onMovePane: (tabId: string, sessionId: string) => void;
} & PaneActions) {
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const terminalMenu = useTerminalMenu();
  const slots = React.useRef(new Map<string, HTMLElement>());
  const wrappers = React.useRef(new Map<string, HTMLElement>());
  const focusPane = useTerminalsStore((s) => s.focusPane);
  const toggleMaximized = useTerminalsStore((s) => s.toggleMaximized);
  const maximized = tab.maximizedPaneId;

  // Each wrapper takes its slot's box, written to the DOM without a render.
  const place = React.useCallback(() => {
    const body = bodyRef.current?.getBoundingClientRect();
    // A tab off screen has no boxes: its terminals keep their last place.
    if (!body || body.width === 0) return;
    for (const [sessionId, slot] of slots.current) {
      const wrapper = wrappers.current.get(sessionId);
      if (!wrapper) continue;
      if (sessionId === maximized) {
        Object.assign(wrapper.style, { left: "0px", top: "0px", width: "100%", height: "100%" });
        continue;
      }
      const box = slot.getBoundingClientRect();
      Object.assign(wrapper.style, {
        left: `${box.left - body.left}px`,
        top: `${box.top - body.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      });
    }
  }, [maximized]);
  // One observer for the life of the tab: the slots are handed to it once.
  const latestPlace = useLatestCallback(place);
  const observer = React.useMemo(
    () => (typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => latestPlace())),
    [latestPlace],
  );
  React.useEffect(() => () => observer?.disconnect(), [observer]);
  const onSlot = React.useCallback(
    (sessionId: string, slot: HTMLElement | null) => {
      const before = slots.current.get(sessionId);
      if (before && before !== slot) observer?.unobserve(before);
      if (slot) {
        slots.current.set(sessionId, slot);
        observer?.observe(slot);
      } else if (before) {
        slots.current.delete(sessionId);
      }
    },
    [observer],
  );
  // A split or a close moves slots that kept their size.
  React.useLayoutEffect(place, [place, tab.layout, tab.panes.length, isActiveTab, hidden]);

  const layout = layoutOf(tab);
  // The pane the keyboard was last in, when another one closed; else the last
  // pane with a shell to type in; else the last with a terminal at all (an
  // ended shell still scrolls and copies); else the last pane.
  const newestFirst = [...tab.panes].reverse();
  const hasTerminal = (p: TerminalSession) => !!p.reconnect || !(p.error || p.retrying);
  const heir = (
    tab.panes.find((p) => p.sessionId === tab.focusedPaneId && !p.ended && hasTerminal(p)) ??
    newestFirst.find((p) => !p.ended && hasTerminal(p)) ??
    newestFirst.find(hasTerminal) ??
    newestFirst[0]
  )?.sessionId;
  // A split pane's header buttons, as its menu has them too: the same words as their titles.
  const maximizeLabel = maximized ? "Show every pane" : "Maximize pane";
  const maximize = (pane: TerminalSession) => {
    toggleMaximized(pane.sessionId);
    focusSession(pane.sessionId);
  };
  const header = (pane: TerminalSession): MenuPane["header"] =>
    tab.panes.length > 1
      ? {
          actions: [
            {
              label: maximizeLabel,
              icon: maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />,
              onClick: () => maximize(pane),
              testId: "terminal-menu-maximize",
            },
            ...(moveLabel
              ? [
                  {
                    label: moveLabel,
                    icon: <AppWindow className="h-3.5 w-3.5" />,
                    disabled: !isLiveShell(pane),
                    onClick: () => onMovePane(tab.id, pane.sessionId),
                    testId: "terminal-menu-move",
                  },
                ]
              : []),
          ],
          close: {
            label: "Close pane",
            icon: <X className="h-3.5 w-3.5" />,
            onClick: () => onClosePane(tab.id, pane.sessionId),
            testId: "terminal-menu-close-pane",
          },
        }
      : undefined;
  return (
    <div
      ref={bodyRef}
      role="tabpanel"
      id={`terminal-panel-${tab.id}`}
      aria-labelledby={`terminal-tab-${tab.id}`}
      className="absolute inset-0"
      style={{ display: isActiveTab ? "block" : "none" }}
    >
      {tab.broadcast && <BroadcastFrame />}
      <LayoutSlots node={layout} onSlot={onSlot} />
      {terminalMenu.menu}
      {tab.panes.map((pane) => (
        <div
          key={pane.sessionId}
          ref={(el) => {
            if (el) wrappers.current.set(pane.sessionId, el);
            else wrappers.current.delete(pane.sessionId);
          }}
          className={cn(
            "absolute inset-0 flex flex-col overflow-hidden",
            // Over the dividers (z-10). The others keep their size, so their programs see no
            // resize; hidden, they take no key and no click.
            maximized === pane.sessionId && "z-20 bg-background",
            maximized && maximized !== pane.sessionId && "invisible",
          )}
          data-testid="terminal-pane"
          data-covered={(maximized && maximized !== pane.sessionId) || undefined}
          data-session-id={pane.sessionId}
          onFocus={() => focusPane(pane.sessionId)}
          onContextMenu={(e) => terminalMenu.onContextMenu(e, menuPane(pane, header(pane)))}
          onKeyDown={(e) => terminalMenu.onKeyDown(e, menuPane(pane, header(pane)))}
        >
          {/* A split names each pane and closes it on its own, as the tab bar does for tabs. */}
          {tab.panes.length > 1 && (
            <div
              className="flex h-6 shrink-0 items-center gap-1 border-b border-border bg-card pl-2 pr-0.5 text-xs text-muted-foreground"
              data-testid="terminal-pane-header"
              // Its right-click opens the pane's menu (`useTerminalMenu`).
              data-pane-menu
              // A press anywhere on it, a greyed-out button included, leaves the keyboard in
              // the pane being typed in; a click on the name gives it to this one.
              onMouseDown={(event) => event.preventDefault()}
            >
              <span
                className="min-w-0 flex-1 select-none truncate"
                // In full, for a pane too narrow for it.
                title={pane.connectionName}
                onClick={() => focusSession(pane.sessionId)}
              >
                {pane.connectionName}
              </span>
              {maximized && (
                <span className="shrink-0 select-none px-1" data-testid="terminal-panes-hidden">
                  {tab.panes.length - 1} hidden
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-5"
                aria-label={`${maximized ? "Show every pane, not only" : "Maximize pane"} ${pane.connectionName}`}
                title={`${maximizeLabel} (${formatCombo(MAXIMIZE_PANE_COMBO)})`}
                {...PRESS_KEEPS_FOCUS}
                onClick={() => maximize(pane)}
                data-testid="terminal-pane-maximize"
              >
                {maximized ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              </Button>
              {moveLabel && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  // Set apart from Close by a rule: a press a little off must not do the other.
                  className="size-5 mr-1"
                  // Only a live shell moves; the other panes stay, whatever they show.
                  disabled={!isLiveShell(pane)}
                  aria-label={`${moveLabel}: pane ${pane.connectionName}`}
                  title={`${moveLabel}: this pane alone, still connected`}
                  {...PRESS_KEEPS_FOCUS}
                  onClick={() => onMovePane(tab.id, pane.sessionId)}
                  data-testid="terminal-pane-move"
                >
                  <AppWindow aria-hidden="true" />
                </Button>
              )}
              {moveLabel && <span aria-hidden="true" className="mr-1 h-3 w-px shrink-0 bg-border" />}
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-5 hover:bg-destructive/20 hover:text-destructive dark:hover:bg-destructive/20"
                aria-label={`Close pane ${pane.connectionName}`}
                title="Close pane"
                // The question it may open gives the keyboard back to the pane being typed in.
                {...PRESS_KEEPS_FOCUS}
                onClick={() => onClosePane(tab.id, pane.sessionId)}
                data-testid="terminal-pane-close"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          )}
          {/* Clips what the pane shows and scrolls it, as the panel it used to sit in did. */}
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="h-full w-full relative">
              <PaneRenderer
                tabId={tab.id}
                session={pane}
                paneCount={tab.panes.length}
                heir={pane.sessionId === heir}
                isVisible={isActiveTab && !hidden}
                onClosePane={onClosePane}
                onRetryPane={onRetryPane}
                onEditPane={onEditPane}
                settings={settings}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
});

/** The empty slots of a layout, with the separators that resize them. */
function LayoutSlots({
  node,
  onSlot,
}: {
  node: PaneLayout;
  onSlot: (sessionId: string, slot: HTMLElement | null) => void;
}) {
  if (node.kind === "pane") {
    return <div ref={(el) => onSlot(node.sessionId, el)} className="h-full w-full" />;
  }
  return (
    <Group orientation={node.direction} className="h-full">
      {node.children.map((child, idx) => {
        // A pane split in place keeps its id, so the split it sits in keeps its sizes.
        const key = paneIds(child)[0];
        return (
          <React.Fragment key={key}>
            {idx > 0 && (
              <PanelSeparator
                data-testid="terminal-split-separator"
                // Above the terminals, with a grab area wider than the line: the
                // terminals are not inside the Group, so a press on one is not the divider's.
                className={cn(
                  "relative z-10 bg-border hover:bg-primary/30 transition-colors before:absolute",
                  node.direction === "horizontal"
                    ? "w-px before:inset-y-0 before:-inset-x-1"
                    : "h-px before:inset-x-0 before:-inset-y-1",
                )}
              />
            )}
            {/* 15%, or less once that many no longer fit in the split. */}
            {/* No id: a split keeps its first pane's key, and two Panels would share a DOM id. */}
            <Panel minSize={`${Math.min(15, 90 / node.children.length)}%`}>
              <LayoutSlots node={child} onSlot={onSlot} />
            </Panel>
          </React.Fragment>
        );
      })}
    </Group>
  );
}

// Memoized, with handlers that keep their identity: App re-renders often (a tab
// switch, a dialog, a forward count), and that must not redraw every pane.
const PaneRenderer = React.memo(function PaneRenderer({
  tabId,
  session,
  paneCount,
  heir,
  isVisible,
  onClosePane,
  onRetryPane,
  onEditPane,
  settings,
}: {
  tabId: string;
  session: TerminalSession;
  /** How many panes its tab has. */
  paneCount: number;
  /** The pane that takes the keyboard when another of its tab closes. */
  heir: boolean;
  isVisible: boolean;
} & PaneActions) {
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
  // Closing a pane leaves this terminal as it was, and the keyboard with a pane
  // that is gone: it comes to the heir, unless a panel or someone typing (in
  // another pane, say) has it. The question that closed the pane is still open
  // then, so it waits for the answer.
  const askingToClose = useDialogsStore((state) => state.confirmClosePane !== null);
  const paneCountBefore = React.useRef(paneCount);
  const keyboardOwed = React.useRef(false);
  React.useEffect(() => {
    if (paneCount < paneCountBefore.current && heir) keyboardOwed.current = true;
    paneCountBefore.current = paneCount;
    if (!keyboardOwed.current || askingToClose) return;
    keyboardOwed.current = false;
    if (isVisible && !isPanelOpen() && nobodyTypingElsewhere(null)) {
      focusSession(session.sessionId);
    }
  }, [paneCount, heir, askingToClose, isVisible, session.sessionId]);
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
            settings={settings}
            connection={saved ?? session.connection}
          />
          <TerminalPaneOverlays
            sessionId={session.sessionId}
            isVisible={isVisible && !authPrompt}
            statusShown={!!session.reconnect || !!session.ended}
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
        (neverConnected || session.reconnect || session.ended) && (
          <FailedTerminal
            connectionName={session.connectionName}
            error={session.error}
            connection={session.connection}
            isVisible={isVisible}
            retrying={session.retrying}
            reconnect={session.reconnect}
            ended={session.ended}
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
  moveTab,
  browse = true,
  settings,
  hidden = false,
}: TerminalTabsProps) {
  const closePane = useLatestCallback(onClosePane);
  const retryPane = useLatestCallback(onRetry);
  const editPane = useLatestCallback(onEdit);
  const movePane = useLatestCallback((tabId: string, sessionId: string) => moveTab?.onMove(tabId, sessionId));
  const [menuOpen, setMenuOpen] = useState(false);
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const tabRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const doneColor = useSettingsStore((s) => s.settings.command_done_color);
  const prompts = useAuthPromptStore((state) => state.prompts);

  // Right-click context menu for terminal tabs.
  const ctx = useContextMenu();
  const tagColors = useTagColors();
  const [ctxTabId, setCtxTabId] = React.useState<string | null>(null);
  const openTabContextMenu = (e: React.MouseEvent, tabId: string) => {
    setCtxTabId(tabId);
    ctx.open(e);
  };
  const { toggleBroadcast, setBroadcast } = useTerminalsStore.getState();
  const savedShells = useConnectionsStore((s) => s.connections.filter(isBulkActionable).length);
  const severalGroups = broadcastGroups(tabs).length > 1;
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
        label: tab.broadcast
          ? "Stop broadcasting in this tab"
          : `Broadcast in this tab${severalGroups ? `, group ${broadcastTarget(tabs, tab)}` : ""}`,
        icon,
        // Where the button opens its list to ask which tabs, the menu has nothing to ask with.
        disabled: broadcastAsks(tabs, tab),
        onClick: () => toggleBroadcast(tab.id),
        testId: "terminal-tab-broadcast",
      },
      {
        label: "Broadcast in all tabs",
        icon,
        disabled: panesIn(tabs) < 2 || tabs.every((t) => t.broadcast && t.broadcast === tabs[0].broadcast),
        onClick: () => setBroadcast(tabs.map((t) => t.id)),
        testId: "terminal-tab-broadcast-all",
      },
      ...[...tags].map(([key, tag]) => {
        // Every pane must carry it: a split tab with an untagged pane would send there too.
        const tagged = tabs.filter((t) =>
          t.panes.every((pane) => tagsOf(pane).some((x) => x.toLowerCase() === key)),
        );
        return {
          label: `Broadcast to tag ${tag}`,
          icon,
          // One pane is no broadcast, and picking it would quietly end the tab's group.
          disabled: panesIn(tagged) < 2,
          // The tab's own group becomes those tabs, or a new one does: the other groups stay.
          onClick: () =>
            setBroadcast(
              tagged.map((t) => t.id),
              tab.broadcast ?? freeBroadcastGroup(tabs),
            ),
          testId: "terminal-tab-broadcast-tag",
        };
      }),
      {
        label: "Stop broadcasting in all tabs",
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
    const distinct = browseTargets(tab.panes, tab.focusedPaneId, shellFolder);
    const browseItems: ContextMenuItem[] = (browse ? distinct : []).map(({ connection, folder }) => ({
      label: distinct.length > 1 ? `Browse files on ${connection.name}` : "Browse files",
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      onClick: () => browseFiles(connection, folder),
      testId: "terminal-tab-browse",
    }));
    const moveItems: ContextMenuItem[] = moveTab
      ? [
          {
            label: moveTab.label,
            icon: <AppWindow className="h-3.5 w-3.5" />,
            // Only live shells move: a pane connecting, failed or asking would lose its state.
            disabled: !tabMovable(tab),
            onClick: () => moveTab.onMove(tabId),
            testId: "terminal-tab-move",
          },
          { separator: true as const },
        ]
      : [];
    // The same hosts again, in a new tab: a split comes back tiled. Main window only.
    const hosts = tab.panes.flatMap((pane) => (pane.connection ? [pane.connection] : []));
    const duplicateItems: ContextMenuItem[] =
      onNewTab && hosts.length > 0
        ? [
            {
              label: "Duplicate tab",
              icon: <Copy className="h-3.5 w-3.5" />,
              onClick: () => duplicateTab(hosts),
              testId: "terminal-tab-duplicate",
            },
          ]
        : [];
    // What the terminal holds, of the pane the keyboard was last in (else the
    // first with a terminal): selected, to copy, or saved to a file. A pane that
    // dropped keeps its terminal, and its output with it.
    const withTerminal = tab.panes.filter((pane) => registeredTerminal(pane.sessionId));
    const outputPane =
      withTerminal.find((pane) => pane.sessionId === tab.focusedPaneId) ?? withTerminal[0];
    const outputName = outputPane?.connection?.name ?? outputPane?.connectionName ?? "terminal";
    const ofPane = tab.panes.length > 1 ? ` in ${outputName}` : "";
    const outputItems: ContextMenuItem[] = [
          {
            label: `Select all${ofPane}`,
            icon: <TextCursorInput className="h-3.5 w-3.5" />,
            disabled: !outputPane,
            onClick: () => {
              if (!outputPane) return;
              // A tab not on screen comes on screen first: its terminal is hidden,
              // and could neither show the selection nor take the keyboard.
              onSelectTab(tabId);
              selectAllIn(outputPane.sessionId);
              // After the menu gives the keyboard back to the tab: to the
              // terminal, so the copy key copies what is selected.
              window.setTimeout(() => focusSession(outputPane.sessionId));
            },
            testId: "terminal-tab-select-all",
          },
          ...(["output", "command"] as const).map((what) => ({
            label: `Copy last ${what}${ofPane}`,
            icon: <ClipboardCopy className="h-3.5 w-3.5" />,
            disabled: !outputPane,
            onClick: () => outputPane && void copyLast(what, outputPane.sessionId),
            testId: `terminal-tab-copy-${what}`,
          })),
          {
            label: tab.panes.length > 1 ? `Save output of ${outputName}…` : "Save output…",
            icon: <Save className="h-3.5 w-3.5" />,
            disabled: !outputPane,
            onClick: () => outputPane && void saveTerminalOutput(outputPane.sessionId, outputName),
            testId: "terminal-tab-save-output",
          },
          { separator: true as const },
        ];
    return [
      ...duplicateItems,
      ...moveItems,
      ...browseItems,
      ...(browseItems.length > 0 ? [{ separator: true as const }] : []),
      ...outputItems,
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
        // `own-scrollbar`: under the tabs, not over them. See globals.css.
        className="own-scrollbar flex items-center bg-card border-b border-border min-h-[36px] overflow-x-auto"
      >
        {tabs.map((tab, idx) => {
          const headSession = tab.panes[0];
          // Use first pane's color as the tab accent.
          const color = colorCss(connectionColorName(headSession?.connection, tagColors));
          const isActive = activeTabId === tab.id;
          const label = tabLabel(tab);
          /*
           * Any pane in this tab with an
           * error contributes a 'failed' suffix to the tab's
           * accessible name. Without this, a screen-reader user
           * cycling through tabs has no way to know which one
           * needs attention — the visible red dot at line 226
           * is aria-hidden because it's a decorative glyph.
           */
          const hasFailure = tab.panes.some((p) => p.error);
          const splitSuffix = tab.panes.length > 1 ? ` (${tab.panes.length} panes)` : "";
          const failureSuffix = hasFailure ? " — connection failed" : "";
          const promptWaiting = tab.panes.some((p) => prompts[p.sessionId]);
          const promptSuffix = promptWaiting ? " — login prompt waiting" : "";
          /*
           * Append the keyboard close hint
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
          const broadcastSuffix = tab.broadcast
            ? ` — broadcasting input${severalGroups ? `, group ${tab.broadcast}` : ""}`
            : "";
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
              // The name in full, for a tab narrowed to a few letters.
              title={label}
              className={cn(
                "group relative flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-border/80 shadow-[inset_-1px_0_0_hsl(var(--border))] max-w-[200px] transition-colors text-left",
                // No `shrink-0`: tabs narrow before the bar scrolls, which puts some of them
                // out of view. Only the name gives way, down to its own floor, so nothing spills.
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                isActive
                  ? "bg-background text-foreground shadow-[inset_-1px_0_0_hsl(var(--border)),inset_0_-2px_0_hsl(var(--primary))]"
                  : "bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
              style={finished ? { backgroundColor: doneTint(doneColor), color: "hsl(var(--foreground))" } : undefined}
              onClick={() => onSelectTab(tab.id)}
              onBlur={(e) => markArrowed(e.currentTarget, false)}
              onContextMenu={(e) => openTabContextMenu(e, tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <ColorStripe color={color} />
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
                <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5 text-destructive">
                  <Radio className="h-3.5 w-3.5" />
                  {/* Which group, once there is more than one to tell apart. */}
                  {severalGroups && <span data-testid="terminal-tab-broadcast-group">{tab.broadcast}</span>}
                </span>
              )}
              {finished && (
                <span title="A long command finished" aria-hidden="true" data-testid="terminal-tab-command-finished">
                  <CircleCheck className="h-3 w-3 shrink-0" style={{ color: colorCss(doneColor) }} />
                </span>
              )}
              {/* Clamped to a line, not `truncate`: text that may break has a smallest
                  width of a few letters, so the tab can narrow; one that may not has its
                  full width, and the tab would keep it. */}
              <span className="line-clamp-1 min-w-[3ch] break-all">{label}</span>
              {tab.panes.length > 1 && (
                <span
                  className="text-muted-foreground-soft text-[0.625rem] shrink-0"
                  aria-hidden="true"
                >
                  ({tab.panes.length})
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
                // As the menu's Close tab, with its key.
                title={`Close tab (${formatCombo("mod+w")})`}
                data-testid={`close-tab-${tab.id}`}
                // Always there on the tab on screen, as a browser shows it; on the others on hover.
                className={cn(
                  "ml-1 rounded p-0.5 hover:bg-destructive/20 hover:text-destructive transition-opacity",
                  isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                )}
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

        {onNewTab && (
          // A split button, as Broadcast is: + opens a tab at once, the arrow the other ways.
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 ml-1 shrink-0"
            title="New tab…"
            aria-label="New tab…"
            onClick={() => onNewTab("tab")}
            data-testid="terminal-new-tab"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
        {onNewTab && (
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-5 mr-1 shrink-0"
                title="Split, or a new broadcast group"
                aria-label="More ways to open: split or broadcast group"
                data-testid="terminal-new-menu"
              >
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem
                onClick={() => onNewTab("split_right")}
                data-testid="terminal-new-split-right"
                disabled={!activeTab || activeTab.panes.length >= MAX_PANES}
              >
                <SplitSquareHorizontal aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
                Split right…
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => onNewTab("split_down")}
                data-testid="terminal-new-split-down"
                disabled={!activeTab || activeTab.panes.length >= MAX_PANES}
              >
                <SplitSquareVertical aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
                Split down…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onNewTab("broadcast")}
                disabled={savedShells < 2}
                data-testid="terminal-new-broadcast-group"
              >
                <Radio aria-hidden="true" className="h-3.5 w-3.5 mr-2" />
                New broadcast group…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {/* Sticky, so that it stays in view when many tabs make the tab bar scroll. */}
        {activeTab && (
          <div className="sticky right-0 ml-auto flex shrink-0 items-center gap-1 bg-card px-1">
            <BroadcastToggle
              tab={activeTab}
              tabs={tabs}
              onPickSaved={onNewTab && ((group) => onNewTab("broadcast", group))}
            />
            {moveTab && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                // Only live shells move. Not `tabMovable`: no render follows a move that
                // starts or fails, and a second click on a tab on its way does nothing.
                disabled={!activeTab.panes.every(isLiveShell)}
                onClick={() => moveTab.onMove(activeTab.id)}
                aria-label={moveTab.label}
                title={`${moveTab.label}: this tab, with its sessions still connected`}
                data-testid="terminal-move-tab"
              >
                <AppWindow className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Tab bodies — all mounted, only active is visible */}
      <div className="flex-1 min-h-0 relative">
        {tabs.map((tab) => (
          <TabBody
            key={tab.id}
            tab={tab}
            isActiveTab={tab.id === activeTabId}
            hidden={hidden}
            onClosePane={closePane}
            onRetryPane={retryPane}
            onEditPane={editPane}
            moveLabel={moveTab?.label}
            onMovePane={movePane}
            settings={settings}
          />
        ))}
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
