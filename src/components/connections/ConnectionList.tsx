import { EmptyState } from "@/components/ui/EmptyState";
import { memo, type MouseEvent as ReactMouseEvent } from "react";
import { Connection, Credential, LayoutMode } from "@/types";
import { Server } from "lucide-react";
import { LIST_BOX, TILE_GRID } from "@/components/ui/item-list";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useFirstScreen } from "@/hooks/useFirstScreen";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { ConnectionRow } from "./ConnectionRow";
import { RowDetailsTooltip } from "./RowDetailsTooltip";
import { useOpenRowsStore } from "@/store/useOpenRowsStore";
import {
  useConnectionRowMenu,
  useStableRowActions,
  type ConnectionRowActions,
} from "@/hooks/useConnectionRowMenu";
import { selectionClick, selectionKey, useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";

interface ConnectionListProps extends ConnectionRowActions {
  connections: Connection[];
  credentials: Credential[];
  /** "tile" renders a grid of cards; "list" (default) renders rows. */
  layout?: LayoutMode;
}

export const ConnectionList = memo(function ConnectionList({
  connections,
  credentials,
  layout = "list",
  ...rowActions
}: ConnectionListProps) {
  const isTile = layout === "tile";
  const itemSize = useSettingsStore((s) => s.settings.item_size);

  // Roving tabindex + activation for the list / grid. A click on a row picks it, Space
  // adds it or takes it out; a double-click and Enter connect. Action buttons inside the row stop propagation
  // and keep their own behaviour.
  const actions = useStableRowActions(rowActions);
  const activateRow = useLatestCallback((conn: Connection) => actions.onConnect?.(conn));
  const roving = useRovingFocus({
    itemCount: connections.length,
    onActivate: (index, key) => {
      if (!connections[index]) return;
      if (key === " ") useConnectionSelectionStore.getState().toggle(connections[index].id);
      else activateRow(connections[index]);
    },
    orientation: isTile ? "grid" : "vertical",
  });

  const shown = useFirstScreen(connections, roving.focusedIndex + 1);
  const { onRowContextMenu, onRowKeyDown, onRowMenuButton, menuButtonOpenFor, menu } = useConnectionRowMenu(credentials, actions);
  const selected = useConnectionSelectionStore((s) => s.selected);
  // In the order shown, for a Shift-click range.
  const selectClick = useLatestCallback((conn: Connection, e: ReactMouseEvent) =>
    selectionClick(e, conn.id, connections.map((c) => c.id)),
  );

  if (connections.length === 0) {
    return (
      <EmptyState icon={Server} title="No connections yet" hint="Create your first SSH connection, or import those you already have" />
    );
  }

  const rows = (
    <div
      // New rows for another layout or size: `contain-intrinsic-size: auto` remembers a row's last
      // size, and one off screen would stay as high as it was.
      key={`${isTile ? "grid" : "rows"} ${itemSize}`}
      className={isTile ? TILE_GRID : LIST_BOX}
      data-testid={isTile ? "connection-grid" : "connection-list-rows"}
      role="list"
      aria-label="Connections"
      onKeyDown={(e) => {
        if (selectionKey(e, connections.map((c) => c.id))) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // A row's details, as a tree opens a folder: Right shows them, Left hides them.
        const id = (e.target as HTMLElement).dataset.connectionId;
        const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
        if (!isTile && id && plain && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
          e.preventDefault();
          useOpenRowsStore.getState().toggle(id, e.key === "ArrowRight");
          return;
        }
        roving.onKeyDown(e);
      }}
    >
      {shown.map((conn, index) => (
        <ConnectionRow
          key={conn.id}
          {...roving.getItemProps(index)}
          onRowContextMenu={onRowContextMenu}
          onRowKeyDown={onRowKeyDown}
          onRowMenuButton={onRowMenuButton}
          menuOpen={menuButtonOpenFor === conn.id}
          conn={conn}
          credentials={credentials}
          tile={isTile}
          actions={actions}
          onActivate={activateRow}
          selected={selected.has(conn.id)}
          onSelectClick={selectClick}
        />
      ))}
    </div>
  );

  return (
    <>
      {/* A row opens on its details; a tile, which cannot, has them in a tooltip. */}
      {isTile ? (
        <RowDetailsTooltip connections={connections} credentials={credentials}>
          {rows}
        </RowDetailsTooltip>
      ) : (
        rows
      )}
      {menu}
    </>
  );
});
