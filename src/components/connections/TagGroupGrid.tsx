import React from "react";
import type { Connection } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ArrowUpDown, Ellipsis, Play, Tags as TagsIcon } from "lucide-react";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "@/components/common/ContextMenu";
import { cn } from "@/lib/utils";
import { groupMenuItems } from "@/services/groupActions";
import { escapeSelection, useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { colorCss, connectionColorName, tagColorName } from "@/lib/colors";
import { ColorStripe } from "@/components/ui/color-stripe";
import { useTagColors } from "@/hooks/useTagColors";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { NoConnectionsYet } from "./NoConnectionsYet";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  filterTagGroups,
  groupConnectionsByTag,
  UNTAGGED_KEY,
  type TagGroup,
  type TagMenuAction,
} from "@/lib/tags";
import { isBulkActionable } from "@/services/bulk-actions";

interface TagGroupGridProps {
  connections: Connection[];
  /**
   * Free-text query — matched against the tag label only (the whole
   * point of the tags view is to filter by tag, not by host/name).
   * Empty / whitespace shows every group.
   */
  query?: string;
  /** Bulk-connect every actionable connection in the group. */
  onConnectAll: (group: TagGroup) => void;
  /** Open the bulk-SCP dialog for every actionable connection. */
  onScpAll: (group: TagGroup) => void;
  /** An item of a tile's menu (right-click, Shift+F10 or its ⋯ button); no menu without it. */
  onAction?: (action: TagMenuAction, group: TagGroup) => void;
}

/** What a tile's menu offers: the list every group shows, and the tag's color. */
function tagMenuItems(
  group: TagGroup,
  onAction: (action: TagMenuAction, group: TagGroup) => void,
): ContextMenuItem[] {
  return groupMenuItems(group.connections, (action) => onAction(action, group), {
    testPrefix: "tag-menu",
    color: { enabled: group.key !== UNTAGGED_KEY },
  });
}

/**
 * The third connection-list view mode: one tile per distinct tag.
 *
 * Each tile shows the tag name, member count, a stack of color
 * accent dots (the union of member colors, deduped), inline member
 * names (truncated when the list runs long), and two action
 * buttons — Connect-all (opens a tab per host) and SCP (opens the
 * bulk transfer dialog). A connection that carries multiple tags
 * appears under each of its tags so bulk operations on `prod`
 * really do hit every prod host even when some are also in `db`.
 *
 * Connections with no tags collect into an "Untagged" tile pinned
 * at the end of the grid so it never shifts the position of real
 * tags as the user adds new ones.
 */
/**
 * Convert a user-entered tag label to a safe, stable CSS-selector
 * fragment for use in `data-testid` attributes. Quotes, brackets and
 * other CSS-special characters in tag names would otherwise break
 * selector strings like `[data-testid="tag-group-${label}"]`.
 *
 * Examples:
 *   "prod"      → "prod"
 *   "My Tag!"   → "my-tag"
 *   "[backend]" → "backend"
 */
function slugifyTagId(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function TagGroupGrid({
  connections,
  query = "",
  onConnectAll,
  onScpAll,
  onAction,
}: TagGroupGridProps) {
  const ctx = useContextMenu();
  const [menuGroup, setMenuGroup] = React.useState<TagGroup | null>(null);
  // A tile picks all its connections at once, for the bar of selected connections.
  const selected = useConnectionSelectionStore((s) => s.selected);
  const selecting = useConnectionSelectionStore((s) => s.selecting);
  const tagColors = useTagColors();
  const groups = React.useMemo(
    () => filterTagGroups(groupConnectionsByTag(connections), query),
    [connections, query],
  );

  /**
   * Pick a tag's connections, or let go of them: but not of those another tag
   * still picked holds too, so letting go of `db` leaves `prod` picked whole.
   * A tag that only looks picked because it lies inside this one (`db` inside
   * `all`) keeps nothing, and if the others would keep every host, this one
   * lets go of them all: its tile always un-picks.
   */
  const toggleGroup = (group: TagGroup) => {
    const { selected, toggleMany } = useConnectionSelectionStore.getState();
    const ids = group.connections.map((c) => c.id);
    const inGroup = new Set(ids);
    const keep = new Set<string>();
    for (const other of groups) {
      if (other.key === group.key) continue;
      if (!other.connections.every((c) => selected.has(c.id))) continue;
      if (other.connections.every((c) => inGroup.has(c.id))) continue;
      other.connections.forEach((c) => keep.add(c.id));
    }
    toggleMany(ids, ids.every((id) => keep.has(id)) ? undefined : keep);
  };

  // Roving focus across the grid mirrors the tile-mode behaviour
  // for ConnectionList: arrow keys move between tiles, Enter/Space
  // triggers the primary (Connect-all) action.
  const roving = useRovingFocus({
    itemCount: groups.length,
    onActivate: (index) => {
      const group = groups[index];
      // In Select mode, Enter or Space picks the tag's connections, as a click does.
      if (group && useConnectionSelectionStore.getState().selecting) {
        toggleGroup(group);
        return;
      }
      // As the disabled Connect-all button: forwards alone have nothing to open.
      if (group?.connections.some(isBulkActionable)) onConnectAll(group);
    },
    orientation: "grid",
  });

  if (connections.length === 0) {
    return (
      <NoConnectionsYet
        icon={TagsIcon}
        hint="Create your first SSH connection — tagged connections will be grouped here."
      />
    );
  }

  if (groups.length === 0) {
    return (
      <EmptyState
        icon={TagsIcon}
        title="No matching tags"
        hint={`No tag groups match "${query}".`}
      />
    );
  }

  return (
    <div
      className="grid gap-3"
      data-testid="tag-group-grid"
      role="list"
      aria-label="Connections grouped by tag"
      onKeyDown={(e) => {
        // Escape lets go of the tags picked, then leaves Select mode.
        if (e.key === "Escape" && escapeSelection()) {
          e.stopPropagation();
          return;
        }
        roving.onKeyDown(e);
      }}
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}
    >
      {groups.map((group, index) => {
        const itemProps = roving.getItemProps(index);
        const actionable = group.connections.filter(isBulkActionable).length;
        const skipped = group.connections.length - actionable;
        // Dedupe colors so a 12-host `prod` group with three colors
        // shows three dots, not twelve.
        const colors = Array.from(
          new Set(
            group.connections
              .map((c) => colorCss(connectionColorName(c, tagColors)))
              .filter((c): c is string => Boolean(c)),
          ),
        ).slice(0, 6);
        const isUntagged = group.key === UNTAGGED_KEY;
        const tagId = isUntagged ? "untagged" : slugifyTagId(group.label);
        const ownColor = isUntagged ? undefined : colorCss(tagColorName(group.label, tagColors));
        const picked = group.connections.every((c) => selected.has(c.id));
        return (
          <div
            key={group.key}
            {...itemProps}
            onContextMenu={
              onAction
                ? (e) => {
                    setMenuGroup(group);
                    ctx.open(e);
                  }
                : undefined
            }
            onKeyDown={
              onAction
                ? (e) => {
                    if (!isContextMenuKey(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setMenuGroup(group);
                    ctx.openAt(e.currentTarget);
                  }
                : undefined
            }
            onClick={(e) => {
              // Ctrl/Cmd-click, or any click in Select mode, picks the tag's connections.
              if (!(e.ctrlKey || e.metaKey || selecting)) return;
              toggleGroup(group);
            }}
            data-selected={picked || undefined}
            role="listitem"
            data-testid={`tag-group-${tagId}`}
            data-tag={isUntagged ? "" : group.label}
            aria-label={`Tag ${group.label}, ${group.connections.length} connection${group.connections.length === 1 ? "" : "s"}${picked ? ", selected" : ""}`}
            className={cn(
              "group relative rounded-lg border p-3 flex flex-col gap-2 transition-colors hover:bg-accent",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              isUntagged && "border-dashed",
              picked && "bg-accent ring-2 ring-primary/60",
            )}
            data-color={ownColor ? tagColorName(group.label, tagColors) : undefined}
          >
            {/* The tag's own colour, as a connection row shows its colour. */}
            <ColorStripe color={ownColor} />
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <TagsIcon
                  className="h-4 w-4 text-muted-foreground shrink-0"
                  aria-hidden="true"
                />
                <span className="font-medium text-sm truncate">
                  {group.label}
                </span>
              </div>
              <Badge variant="secondary" className="text-xs shrink-0">
                {group.connections.length}
              </Badge>
            </div>

            {colors.length > 0 && (
              <div className="flex items-center gap-1" aria-hidden="true">
                {colors.map((c) => (
                  <span
                    key={c}
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            )}

            <p className="text-xs text-muted-foreground line-clamp-2">
              {group.connections.map((c) => c.name).join(", ")}
            </p>

            {skipped > 0 && (
              <p className="text-[11px] text-muted-foreground-soft">
                {skipped} port forward
                {skipped === 1 ? "" : "s"} will be skipped.
              </p>
            )}

            <div className="flex items-center justify-end gap-1 mt-auto pt-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 hover:text-primary focus-visible:text-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  onConnectAll(group);
                }}
                disabled={actionable === 0}
                aria-label={`Connect to all ${actionable} connection${actionable === 1 ? "" : "s"} tagged ${group.label}`}
                title="Connect all"
                data-testid={`tag-connect-all-${tagId}`}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={(e) => {
                  e.stopPropagation();
                  onScpAll(group);
                }}
                disabled={actionable === 0}
                aria-label={`Transfer files to all ${actionable} connection${actionable === 1 ? "" : "s"} tagged ${group.label}`}
                title="Transfer files to all"
                data-testid={`tag-scp-all-${tagId}`}
              >
                <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              {onAction && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuGroup(group);
                    ctx.openAt(e.currentTarget);
                  }}
                  aria-label={`More actions for tag ${group.label}`}
                  title="More actions"
                  aria-haspopup="menu"
                  data-testid={`tag-more-${tagId}`}
                >
                  <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {ctx.state && menuGroup && onAction && (
        <ContextMenu
          position={ctx.state}
          items={tagMenuItems(menuGroup, onAction)}
          onClose={ctx.close}
          ariaLabel={`Actions for tag ${menuGroup.label}`}
        />
      )}
    </div>
  );
}
