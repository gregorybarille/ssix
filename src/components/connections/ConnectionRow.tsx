import React from "react";
import { ChevronRight, CircleCheck, Ellipsis, FolderOpen, Play } from "lucide-react";
import { CONNECTION_ICONS } from "@/lib/connectionIcons";
import { KIND_LABELS, endpointSubtitle, isForwardConnection } from "@/lib/sshTerms";
import { connectionDetails } from "@/lib/connectionDetails";
import { useSettingsStore } from "@/store/useSettingsStore";
import { colorCss, connectionColorName, doneTint } from "@/lib/colors";
import { ITEM, ITEM_BUTTON, ITEM_NAME, ITEM_TEXT, ItemIcon, TagBadges, TILE } from "@/components/ui/item-list";
import { useTagColors } from "@/hooks/useTagColors";
import { cn } from "@/lib/utils";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useChangedSinceSync } from "@/store/useGitSyncStore";
import { CHANGED_SINCE_SYNC, ChangedDot } from "@/components/common/ChangedDot";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection, Credential } from "@/types";
import { OpenForwardBadge } from "./OpenForwardBadge";
import { ConnectionDetails } from "./RowDetailsTooltip";
import { useOpenRowsStore } from "@/store/useOpenRowsStore";
import { isOpenToNetwork } from "@/lib/bindAddress";
import { Button } from "@/components/ui/button";

import type { ConnectionRowActions } from "@/hooks/useConnectionRowMenu";

function describe(conn: Connection): string {
  return isForwardConnection(conn) ? `${endpointSubtitle(conn)} via ${conn.gateway_host}` : endpointSubtitle(conn);
}

/**
 * The per-row actions, identical in row and tile layouts: Connect, Browse
 * files (no port forward has any), and a "More actions" button that opens the
 * row's menu.
 */
function RowActions({
  conn,
  onConnect,
  onBrowse,
  onMenuButton,
  menuOpen,
  tabIndex,
}: {
  conn: Connection;
  onConnect?: (connection: Connection) => void;
  onBrowse?: (connection: Connection) => void;
  menuOpen: boolean;
  onMenuButton: (conn: Connection, button: HTMLElement, phase: "press" | "click" | "key") => void;
  tabIndex?: number;
}) {
  const button = { variant: "ghost", size: "icon", tabIndex } as const;
  // As `useStableRowActions` decides it: the button says when it connects all the rows picked.
  const several = useConnectionSelectionStore((s) => s.selected.size > 1 && s.selected.has(conn.id));
  return (
    <div className="flex items-center gap-1">
      {onConnect && (
        <Button
          {...button}
          className={cn(ITEM_BUTTON, "hover:text-primary focus-visible:text-primary")}
          onClick={(e) => {
            e.stopPropagation();
            // The second click of a double-click must not open a second session.
            if (e.detail <= 1) onConnect(conn);
          }}
          aria-label={several ? "Connect to the selected connections…" : `Connect to ${conn.name}`}
          title={several ? "Connect…" : "Connect"}
          data-testid={`connect-button-${conn.id}`}
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      {onBrowse && !isForwardConnection(conn) && (
        <Button
          {...button}
          className={ITEM_BUTTON}
          onClick={(e) => {
            e.stopPropagation();
            onBrowse(conn);
          }}
          aria-label={`Browse files on ${conn.name}`}
          title="Browse files"
          data-testid={`connection-browse-${conn.id}`}
        >
          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      {/* Its place stays empty on a port forward: the same buttons line up from row to row. */}
      {onBrowse && isForwardConnection(conn) && <span aria-hidden="true" className="size-(--item-button)" />}
      <Button
        {...button}
        className={ITEM_BUTTON}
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

interface ConnectionRowProps extends Omit<React.ComponentProps<"div">, "onClick"> {
  conn: Connection;
  credentials: Credential[];
  /** "tile" renders a card; otherwise a row of the list's box. */
  tile?: boolean;
  actions: ConnectionRowActions;
  /** Double-click on the row itself. */
  onActivate: (conn: Connection) => void;
  /** Picked, alone or with others. */
  selected?: boolean;
  /** A click on the row: picks it, as its modifier says. */
  onSelectClick: (conn: Connection, e: React.MouseEvent) => void;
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
  const changedSinceSync = useChangedSinceSync("connections", conn.name);
  // A boolean per row, as above: only a row whose mark changes redraws.
  const openInTerminal = useTerminalsStore((s) =>
    s.tabs.some((tab) => tab.panes.some((p) => p.connection?.id === conn.id && !p.error && !p.ended)),
  );
  const commandDone = useTerminalsStore((s) =>
    s.tabs.some((tab) => tab.panes.some((p) => p.connection?.id === conn.id && p.commandFinished)),
  );
  const doneColor = useSettingsStore((s) => s.settings.command_done_color);
  const colorName = connectionColorName(conn, useTagColors());
  const color = colorCss(colorName);
  const showAddress = useSettingsStore((s) => s.settings.show_addresses);
  const tags = conn.tags?.join(", ");
  // A row opens on its details; a tile has the tooltip instead (`RowDetailsTooltip`).
  const open = useOpenRowsStore((s) => !tile && s.open.has(conn.id));
  const detailsId = `connection-details-list-${conn.id}`;
  return (
    <div
      role="listitem"
      {...rowProps}
      data-testid={`connection-row-${conn.id}`}
      data-name={conn.name}
      // For RowDetailsTooltip, which shows what is written here.
      data-connection-id={conn.id}
      aria-description={connectionDetails(conn, credentials)
        .map(([label, value]) => `${label}: ${value}`)
        .join(", ")}
      aria-label={`${conn.name}${conn.type === "direct" ? "" : `, ${KIND_LABELS[conn.type].toLowerCase()}`}${isOpenToNetwork(conn) ? ", open to the network" : ""}${conn.tags && conn.tags.length > 0 ? `, tagged ${conn.tags.join(", ")}` : ""}${openInTerminal ? ", open in a terminal" : ""}${commandDone ? ", command finished" : ""}${changedSinceSync ? CHANGED_SINCE_SYNC : ""}${selected ? ", selected" : ""}`}
      data-selected={selected || undefined}
      className={cn(
        ITEM,
        "flex items-center gap-3 cursor-default select-none",
        // Rows off screen skip layout and paint, as in the Files view. Sized as they are
        // drawn: an icon, or two lines, between the paddings.
        "[content-visibility:auto] [contain-intrinsic-size:auto_var(--item-icon)]",
        // Without room for its name, a row's buttons go on a line of their own.
        tile ? TILE : "flex-wrap",
        // A tint, which stays quiet over many in a row.
        selected && "bg-primary/10 hover:bg-primary/15",
        className,
      )}
      // Picked rows keep their own tint, which is all that shows they are: the check stays.
      style={commandDone && !selected ? { ...style, backgroundColor: doneTint(doneColor) } : style}
      data-color={colorName}
      onClick={(e) => onSelectClick(conn, e)}
      // Not from a row's button, whose click stops there but whose double-click does not,
      // nor while picking several.
      onDoubleClick={(e) => {
        // Nor from its details, where a double-click selects a word to copy.
        if ((e.target as HTMLElement).closest("button, dl")) return;
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) onActivate(conn);
      }}
      onContextMenu={(e) => {
        // Text selected in its details keeps the app's Copy (`useNoBrowserMenu`), as a forward's error does.
        if ((e.target as Element).closest("dl") && !window.getSelection()?.isCollapsed) return;
        onRowContextMenu(conn, e);
      }}
      onKeyDown={(e) => onRowKeyDown(conn, e)}
      onPointerDown={onRowPointerDown && ((e) => onRowPointerDown(conn, e))}
    >
      {!tile && (
        // A disclosure triangle: its state is `aria-expanded`, and Right and Left on the row do the same.
        <button
          type="button"
          className="-mx-1 flex size-(--item-button-glyph) shrink-0 box-content p-0.5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          aria-label={`Details of ${conn.name}`}
          tabIndex={actionTabIndex}
          onClick={(e) => {
            e.stopPropagation();
            useOpenRowsStore.getState().toggle(conn.id);
          }}
          data-testid={`connection-expand-${conn.id}`}
        >
          <ChevronRight className={cn("size-full", open && "rotate-90")} aria-hidden="true" />
        </button>
      )}
      <ItemIcon
        // Its kind, which the row's name and its details (a tile's tooltip) say in words.
        icon={CONNECTION_ICONS[conn.type]}
        color={color}
        // A live terminal of it is open; the row's name says it in words.
        dot={openInTerminal ? "success" : undefined}
        dotProps={{ title: "A terminal of it is open", "data-testid": `connection-open-${conn.id}` }}
      />
      <div
        className={cn(
          "flex-1",
          // A compact row is one line, while there is room for it.
          tile ? "min-w-0" : "min-w-40 compact-items:flex compact-items:flex-wrap compact-items:items-center compact-items:gap-x-3",
        )}
      >
        <div className={cn("flex max-w-full items-center gap-2", !tile && "flex-wrap")}>
          <span className={cn(ITEM_NAME, "truncate")}>{conn.name}</span>
          {changedSinceSync && <ChangedDot />}
          {commandDone && (
            <span title="A long command finished" aria-hidden="true" data-testid={`connection-command-finished-${conn.id}`}>
              <CircleCheck className="h-3.5 w-3.5 shrink-0" style={{ color: colorCss(doneColor) }} />
            </span>
          )}
          <OpenForwardBadge conn={conn} compact={tile} />
          {/* A tile is two lines, whatever it holds: its tags are on the second. */}
          {!tile && <TagBadges tags={conn.tags} />}
        </div>
        {(showAddress || (tile && tags)) && (
          <p
            className={cn(ITEM_TEXT, "text-muted-foreground truncate", !tile && "compact-items:min-w-40 compact-items:flex-1")}
            data-testid={`connection-details-${conn.id}`}
          >
            {showAddress && describe(conn)}
            {tile && tags && (
              <span className="text-muted-foreground-soft">
                {showAddress && " · "}
                {tags}
              </span>
            )}
          </p>
        )}
      </div>
      <div className="ml-auto shrink-0">
        <RowActions
          conn={conn}
          onConnect={actions.onConnect}
          onBrowse={actions.onBrowse}
          onMenuButton={onRowMenuButton}
          menuOpen={menuOpen}
          tabIndex={actionTabIndex}
        />
      </div>
      {open && (
        <ConnectionDetails
          id={detailsId}
          conn={conn}
          credentials={credentials}
          // Under the name, past the triangle and the icon; text that can be selected and copied.
          className={cn(ITEM_TEXT, "basis-full select-text pb-1 pl-[calc(var(--item-icon)+var(--item-button-glyph)+1.25rem)]")}
          data-testid={`connection-info-${conn.id}`}
        />
      )}
    </div>
  );
});
