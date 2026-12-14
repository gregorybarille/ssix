import React from "react";
import { Ellipsis } from "lucide-react";
import { ContextMenu, isContextMenuKey, useContextMenu, type ContextMenuItem } from "./ContextMenu";
import { Button } from "./ui/button";

/**
 * The menu of a saved item's row (a credential, a forward, a script, a
 * snippet), as a connection row has one: right-click or Shift+F10 on the row,
 * or its ⋯ button, open the same list. `itemsFor` builds it when it opens.
 *
 * Render `menu` once beside the rows; give each row `rowProps(item)` and a
 * `moreButton(item)`.
 */
export function useItemMenu<T extends { name: string }>(
  itemsFor: (item: T) => ContextMenuItem[],
  {
    keyOf,
    moreTestId,
    buttonClassName = "h-7 w-7",
    buttonTabIndex,
  }: {
    /** What tells the items apart (their id): new copies of the list keep the menu theirs. */
    keyOf: (item: T) => string;
    /** The ⋯ button's test id, for an item. */
    moreTestId: (item: T) => string;
    /** The ⋯ button's size, as the row's other buttons. */
    buttonClassName?: string;
    /** -1 in a list that is one tab stop: Shift+F10 on the row opens the same menu. */
    buttonTabIndex?: number;
  },
) {
  const ctx = useContextMenu();
  const [target, setTarget] = React.useState<T | null>(null);
  // The ⋯ the open menu hangs from, if it was opened from one: focus goes back there.
  const [button, setButton] = React.useState<HTMLElement | null>(null);
  // A press on the ⋯ of the open menu closes it (an outside press): its click must not reopen it.
  const pressedOpen = React.useRef(false);

  const rowProps = (item: T) => ({
    onContextMenu: (e: React.MouseEvent) => {
      setTarget(item);
      setButton(null);
      ctx.open(e);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (!isContextMenuKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(item);
      setButton(null);
      ctx.openAt(e.currentTarget);
    },
  });

  const moreButton = (item: T) => {
    const open = !!ctx.state && target !== null && keyOf(target) === keyOf(item) && button !== null;
    return (
      <Button
        variant="ghost"
        size="icon"
        className={`${buttonClassName} shrink-0`}
        tabIndex={buttonTabIndex}
        onMouseDown={() => {
          pressedOpen.current = open;
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (pressedOpen.current && e.detail > 0) {
            pressedOpen.current = false;
            return;
          }
          setTarget(item);
          setButton(e.currentTarget);
          ctx.openAt(e.currentTarget);
        }}
        // Shift+F10 on the button opens its menu under it, not at the row.
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setTarget(item);
          setButton(e.currentTarget);
          ctx.openAt(e.currentTarget);
        }}
        aria-label={`More actions for ${item.name}`}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={moreTestId(item)}
      >
        <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    );
  };

  const menu =
    ctx.state && target ? (
      <ContextMenu
        key={keyOf(target)}
        position={ctx.state}
        onClose={() => {
          ctx.close();
          setTarget(null);
          setButton(null);
        }}
        ariaLabel={`Actions for ${target.name}`}
        restoreFocusTo={button}
        items={itemsFor(target)}
      />
    ) : null;

  return { rowProps, moreButton, menu };
}
