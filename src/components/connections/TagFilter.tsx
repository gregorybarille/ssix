import { ArrowUpDown, Ellipsis, Play, Tag } from "lucide-react";
import { ContextMenu, isContextMenuKey, useContextMenu } from "@/components/common/ContextMenu";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTagColors } from "@/hooks/useTagColors";
import { colorCss, tagColorName } from "@/lib/colors";
import { cn } from "@/lib/utils";
import { UNTAGGED_KEY, type TagGroup, type TagMenuAction } from "@/lib/tags";
import { canConnect, isBulkActionable } from "@/services/bulk-actions";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { groupMenuItems } from "@/services/groupActions";

const ALL = "all";
const UNTAGGED = "untagged";
/** A tag may be called "all": a prefix keeps it apart from the choices that are no tag. */
const valueOf = (key: string | null) =>
  key === null ? ALL : key === UNTAGGED_KEY ? UNTAGGED : `tag:${key}`;

/** The tag's own color, as a dot beside its name. */
function TagDot({ group }: { group: Pick<TagGroup, "key" | "label"> }) {
  const tagColors = useTagColors();
  const color = colorCss(tagColorName(group.label, tagColors));
  if (!color || group.key === UNTAGGED_KEY) return null;
  return <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

/** Beside the search box: one tag's connections (or snippets) only, or those with none. */
export function TagFilter({
  groups,
  value,
  onChange,
  testId = "connections-tag-filter",
}: {
  groups: Pick<TagGroup, "key" | "label">[];
  /** A group's key, or null for all. */
  value: string | null;
  onChange: (key: string | null) => void;
  testId?: string;
}) {
  return (
    <Select
      value={valueOf(value)}
      onValueChange={(next) => onChange(groups.find((group) => valueOf(group.key) === next)?.key ?? null)}
      // No tag on any of them: nothing to choose.
      disabled={groups.every((group) => group.key === UNTAGGED_KEY)}
    >
      <SelectTrigger className="min-w-32 max-w-40 flex-1 gap-1.5 px-2.5" aria-label="Filter by tag" data-testid={testId}>
        <Tag aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-left">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL} data-name="All tags">
          All tags
        </SelectItem>
        {groups.map((group) => (
          <SelectItem key={group.key} value={valueOf(group.key)} data-name={group.label}>
            <TagDot group={group} />
            {group.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Above the connections of the tag picked: how many, and what can be done with all of those shown. */
export function TagBar({
  group,
  onAction,
  className,
}: {
  /** The tag, with the connections on screen. */
  group: TagGroup;
  onAction: (action: TagMenuAction, group: TagGroup) => void;
  /** As wide as the list under it. */
  className?: string;
}) {
  const menu = useContextMenu();
  const tagColors = useTagColors();
  const shells = group.connections.filter(isBulkActionable).length;
  const untagged = group.key === UNTAGGED_KEY;
  // Hosts, and the port forwards not running: a number, so a forward's traffic redraws nothing.
  const connectable = usePortForwardsStore(() => group.connections.filter(canConnect).length);
  const tagged = untagged ? "with no tag" : `tagged ${group.label}`;
  const whom = `${shells} connection${shells === 1 ? "" : "s"} ${tagged}`;
  return (
    <div
      className={cn("flex flex-wrap items-center gap-2 pb-2", className)}
      role="toolbar"
      aria-label={untagged ? "Connections with no tag" : `Connections tagged ${group.label}`}
      data-testid="tag-bar"
      data-tag={untagged ? "" : group.label}
      data-color={untagged ? undefined : tagColorName(group.label, tagColors)}
      // The tag's menu, as its ⋯ opens it: a right-click, Shift+F10 or the Menu key.
      // Not from the menu itself, which is portaled but bubbles here in React.
      onContextMenu={(e) => e.currentTarget.contains(e.target as Node) && menu.open(e)}
      onKeyDown={(e) => {
        if (!isContextMenuKey(e) || !e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        menu.openAt(e.target as HTMLElement);
      }}
    >
      <span className="mr-auto flex min-w-0 items-center gap-2 text-sm">
        <TagDot group={group} />
        <span className="truncate font-medium">{group.label}</span>
        <span className="text-muted-foreground" aria-live="polite">
          {group.connections.length}
        </span>
      </span>
      <Button
        size="sm"
        variant="outline"
        className="min-w-28"
        onClick={() => onAction("connect", group)}
        disabled={connectable === 0}
        aria-label={`Connect to ${connectable} connection${connectable === 1 ? "" : "s"} ${tagged}…`}
        data-testid="tag-connect-all"
      >
        <Play aria-hidden="true" />
        Connect…
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="min-w-28"
        onClick={() => onAction("scp", group)}
        disabled={shells === 0}
        aria-label={`Transfer files to ${whom}…`}
        // One word on the button, as AGENTS.md's Wording asks; the tooltip says it as the menu does.
        title="Transfer files…"
        data-testid="tag-scp-all"
      >
        <ArrowUpDown aria-hidden="true" />
        Transfer…
      </Button>
      <Button
        size="icon"
        variant="outline"
        onClick={(e) => menu.openAt(e.currentTarget)}
        aria-label={`More actions for ${untagged ? "connections with no tag" : `tag ${group.label}`}`}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={!!menu.state}
        data-testid="tag-more"
      >
        <Ellipsis aria-hidden="true" />
      </Button>
      {menu.state && (
        <ContextMenu
          position={menu.state}
          onClose={menu.close}
          ariaLabel={untagged ? "Actions for connections with no tag" : `Actions for tag ${group.label}`}
          items={groupMenuItems(group.connections, (action) => onAction(action, group), {
            testPrefix: "tag-menu",
            color: { enabled: !untagged },
          })}
        />
      )}
    </div>
  );
}
