import React from "react";
import { Ellipsis } from "lucide-react";
import { isContextMenuKey, type ContextMenuItem } from "./ContextMenu";
import { useAnchoredMenu } from "./AnchoredMenu";
import { Button } from "@/components/ui/button";

/**
 * The menu of a saved item's row (a credential, a forward, a
 * snippet), as a connection row has one (both are `useAnchoredMenu`):
 * right-click or Shift+F10 on the row, or its ⋯ button, open the same list.
 * `itemsFor` builds it when it opens.
 *
 * Render `menu` once beside the rows; give each row `rowProps(item)` and a
 * `moreButton(item)`. With `onDelete`, Delete (or Cmd+Backspace) on a row in
 * focus does what the menu's Delete… does.
 */
export function useItemMenu<T extends { name: string }>(
  itemsFor: (item: T) => ContextMenuItem[],
  {
    keyOf,
    moreTestId,
    buttonClassName = "h-7 w-7",
    buttonTabIndex,
    onDelete,
  }: {
    /** What tells the items apart (their id): new copies of the list keep the menu theirs. */
    keyOf: (item: T) => string;
    /** The ⋯ button's test id, for an item. */
    moreTestId: (item: T) => string;
    /** The ⋯ button's size, as the row's other buttons. */
    buttonClassName?: string;
    /** -1 in a list that is one tab stop: Shift+F10 on the row opens the same menu. */
    buttonTabIndex?: number;
    /** The menu's Delete…, for the Delete key on a row in focus. */
    onDelete?: (item: T) => void;
  },
) {
  const anchored = useAnchoredMenu<T>({ itemsFor, keyOf, labelFor: (item) => `Actions for ${item.name}` });

  const rowProps = (item: T) => ({
    onContextMenu: (e: React.MouseEvent) => anchored.openAtPointer(item, e),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (isContextMenuKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        anchored.openUnder(item, e.currentTarget, false);
      } else if (onDelete && e.target === e.currentTarget && isDeleteKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        onDelete(item);
      }
    },
  });

  /** `disabled` when its menu would have nothing in it now. */
  const moreButton = (item: T, disabled = false) => (
    <Button
      variant="ghost"
      size="icon"
      className={`${buttonClassName} shrink-0`}
      tabIndex={buttonTabIndex}
      disabled={disabled}
      onMouseDown={(e) => anchored.pressButton(e.currentTarget)}
      onClick={(e) => {
        e.stopPropagation();
        anchored.clickButton(item, e.currentTarget, e.detail === 0);
      }}
      // Shift+F10 on the button opens its menu under it, not at the row.
      onKeyDown={(e) => {
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        e.stopPropagation();
        anchored.openUnder(item, e.currentTarget, true);
      }}
      aria-label={`More actions for ${item.name}`}
      title="More actions"
      aria-haspopup="menu"
      aria-expanded={anchored.openFor === keyOf(item)}
      data-testid={moreTestId(item)}
    >
      <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );

  // `openAtPointer` and `openUnder` for a list that decides first whose menu it is (`useSelectionMenu`).
  return { rowProps, moreButton, menu: anchored.menu, openAtPointer: anchored.openAtPointer, openUnder: anchored.openUnder };
}

/** Delete, or Cmd+Backspace on macOS (a Mac laptop has no Delete key): what deletes the item in focus. */
export function isDeleteKey(e: Pick<KeyboardEvent, "key" | "metaKey">): boolean {
  return e.key === "Delete" || (e.metaKey && e.key === "Backspace");
}
