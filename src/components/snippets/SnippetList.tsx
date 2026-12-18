import { type ComponentProps, type ReactNode } from "react";
import { Braces, ClipboardPaste, Play } from "lucide-react";
import type { LayoutMode, Script, Snippet } from "@/types";
import { CHANGED_SINCE_SYNC, ChangedDot } from "@/components/common/ChangedDot";
import { editDeleteItems } from "@/components/common/ItemActions";
import { useItemMenu } from "@/components/common/ItemMenu";
import { Badge } from "@/components/ui/badge";
import {
  ITEM,
  ITEM_BUTTON,
  ITEM_NAME,
  ITEM_TEXT,
  ItemIcon,
  LIST_BOX,
  TagBadges,
  TILE,
  TILE_GRID,
} from "@/components/ui/item-list";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { cn } from "@/lib/utils";
import { pasteSnippet } from "@/services/commands";
import { hasLiveShell, snippetVariables } from "@/services/snippets";
import { openRunPanel } from "@/store/useScriptsStore";
import { useChangedSinceSync } from "@/store/useGitSyncStore";

/**
 * A snippet as the user sees it. Two lists hold them: `snippets` for the host's
 * shell, `scripts` for those an interpreter reads.
 */
export type SavedSnippet = ({ kind: "snippet"; item: Snippet } | { kind: "script"; item: Script }) & {
  name: string;
  tags?: string[];
};

/** What it runs. */
export const codeOf = (saved: SavedSnippet) => (saved.kind === "snippet" ? saved.item.command : saved.item.body);

interface SnippetListProps {
  snippets: SavedSnippet[];
  layout: LayoutMode;
  onEdit: (snippet: SavedSnippet) => void;
  onDelete: (snippet: SavedSnippet) => void;
}

export function SnippetList({ snippets, layout, onEdit, onDelete }: SnippetListProps) {
  const rowMenu = useItemMenu<SavedSnippet>(
    (saved) => [
      {
        label: "Run…",
        icon: <Play className="h-3.5 w-3.5" />,
        onClick: () => openRunPanel([], { pick: saved.item.id }),
        testId: "snippet-row-run",
      },
      // One with an interpreter of its own runs only.
      ...(saved.kind === "snippet"
        ? [
            {
              // Its variables are asked first.
              label: snippetVariables(saved.item.command).length > 0 ? "Paste into terminal…" : "Paste into terminal",
              icon: <ClipboardPaste className="h-3.5 w-3.5" />,
              disabled: !hasLiveShell(),
              onClick: () => pasteSnippet(saved.item),
              testId: "snippet-row-paste",
            },
          ]
        : []),
      { separator: true },
      ...editDeleteItems("snippet", () => onEdit(saved), () => onDelete(saved)),
    ],
    {
      keyOf: (saved) => saved.item.id,
      moreTestId: () => "snippet-row-more",
      buttonClassName: ITEM_BUTTON,
      // The list is one tab stop: Shift+F10 on a row opens the same menu.
      buttonTabIndex: -1,
      onDelete,
    },
  );
  const isTile = layout === "tile";
  const roving = useRovingFocus({
    itemCount: snippets.length,
    // As a credential: it is used from a connection, so here it opens.
    onActivate: (i) => onEdit(snippets[i]),
    orientation: isTile ? "grid" : "vertical",
  });

  return (
    <>
      <div
        className={isTile ? TILE_GRID : LIST_BOX}
        role="list"
        aria-label="Snippets"
        data-testid="snippet-list"
        onKeyDown={roving.onKeyDown}
      >
        {snippets.map((saved, index) => (
          <SnippetRow
            key={saved.item.id}
            saved={saved}
            tile={isTile}
            props={{
              ...roving.getItemProps(index),
              ...rowMenu.rowProps(saved),
              // What Enter does, as in the other lists.
              onDoubleClick: (e) => {
                if (!(e.target as HTMLElement).closest("button")) onEdit(saved);
              },
            }}
            actions={rowMenu.moreButton(saved)}
          />
        ))}
      </div>
      {rowMenu.menu}
    </>
  );
}

/** One snippet, as a row of the list or a tile of the grid. */
function SnippetRow({
  saved,
  tile,
  props,
  actions,
}: {
  saved: SavedSnippet;
  tile: boolean;
  /** Its roving-focus and menu props, from the list. */
  props: ComponentProps<"div">;
  /** Its ⋯ button. */
  actions: ReactNode;
}) {
  const changed = useChangedSinceSync(saved.kind === "snippet" ? "snippets" : "scripts", saved.name);
  const interpreter = saved.kind === "script" ? saved.item.interpreter : null;
  const tags = saved.tags?.join(", ");
  return (
    <div
      {...props}
      role="listitem"
      data-testid="snippet-row"
      data-name={saved.name}
      aria-label={`${saved.name}${interpreter ? `, runs with ${interpreter}` : ""}${tags ? `, tagged ${tags}` : ""}${changed ? CHANGED_SINCE_SYNC : ""}`}
      className={cn(ITEM, "flex items-center gap-3 cursor-default select-none", tile && TILE)}
    >
      <ItemIcon icon={Braces} />
      <div className={cn("flex-1 min-w-0", !tile && "compact-items:flex compact-items:items-center compact-items:gap-x-3")}>
        <div className={cn("flex min-w-0 items-center gap-2", !tile && "flex-wrap")}>
          <span className={cn(ITEM_NAME, "truncate")} title={tile ? saved.name : undefined}>
            {saved.name}
          </span>
          {changed && <ChangedDot />}
          {interpreter && (
            <Badge variant="secondary" className={cn(ITEM_TEXT, "max-w-40 shrink-0 py-0 font-mono")}>
              <span className="truncate">{interpreter}</span>
            </Badge>
          )}
          {/* A tile is two lines, whatever it holds: its tags are on the second. */}
          {!tile && <TagBadges tags={saved.tags} />}
        </div>
        <p className={cn(ITEM_TEXT, "truncate text-muted-foreground", !tile && "compact-items:min-w-32 compact-items:flex-1")}>
          <code>{codeOf(saved).trim()}</code>
          {tile && tags && <span className="text-muted-foreground-soft"> · {tags}</span>}
        </p>
      </div>
      {actions}
    </div>
  );
}
