import React from "react";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "./ContextMenu";

/**
 * The one menu of a list's rows, whatever the list: opened at the pointer by a
 * right-click, under the row by Shift+F10, or under the row's ⋯ button. Built
 * once, here, for connection rows (`useConnectionRowMenu`) and every other
 * row (`useItemMenu`). Every function it returns keeps its identity, so
 * memoized rows can take them.
 */
export function useAnchoredMenu<T>({
  itemsFor,
  keyOf,
  labelFor,
  focusBackTo = (button) => button,
}: {
  itemsFor: (item: T) => ContextMenuItem[];
  /** What tells the items apart (their id): new copies of a list keep the menu theirs. */
  keyOf: (item: T) => string;
  /** The menu's accessible name. */
  labelFor: (item: T) => string;
  /** Where focus goes back when it closes, from the ⋯ it hung from (null when opened from the row). */
  focusBackTo?: (button: HTMLElement | null) => HTMLElement | null;
}) {
  const ctx = useContextMenu();
  const [target, setTarget] = React.useState<T | null>(null);
  // The ⋯ the open menu hangs from, if it was opened from one.
  const [button, setButton] = React.useState<HTMLElement | null>(null);
  // Whether the press that leads to this click found that button's menu open:
  // the press itself closes the menu (outside press), and the click must not
  // reopen it. Only good for the click of that same press.
  const pressedOpen = React.useRef(false);

  /** A right-click on the row: at the pointer. */
  const openAtPointer = useLatestCallback((item: T, e: React.MouseEvent) => {
    setTarget(item);
    setButton(null);
    ctx.open(e);
  });
  /** Shift+F10 on the row (no ⋯), or on its ⋯: under the element. */
  const openUnder = useLatestCallback((item: T, element: HTMLElement, fromButton: boolean) => {
    setTarget(item);
    setButton(fromButton ? element : null);
    ctx.openAt(element);
  });
  /** A press on a ⋯: notes whether its menu was open, for the click that follows. */
  const pressButton = useLatestCallback((element: HTMLElement) => {
    pressedOpen.current = !!ctx.state && button === element;
    if (pressedOpen.current) {
      // A click comes right after its mouseup, in the same task; a press
      // released elsewhere has none, so forget it once that task is over.
      window.addEventListener("mouseup", () => setTimeout(() => (pressedOpen.current = false)), {
        once: true,
      });
    }
  });
  /** A click on a ⋯ (`byKey`: Enter or Space, with no press before it): opens, unless the press just closed it. */
  const clickButton = useLatestCallback((item: T, element: HTMLElement, byKey: boolean) => {
    const wasOpen = pressedOpen.current && !byKey;
    pressedOpen.current = false;
    if (wasOpen) return;
    openUnder(item, element, true);
  });

  const menu =
    ctx.state && target ? (
      <ContextMenu
        // A menu for another row starts afresh: focus, highlight and focus restore.
        key={keyOf(target)}
        position={ctx.state}
        onClose={() => {
          ctx.close();
          setTarget(null);
          setButton(null);
        }}
        ariaLabel={labelFor(target)}
        restoreFocusTo={focusBackTo(button)}
        items={itemsFor(target)}
      />
    ) : null;

  /** The item whose ⋯ has its menu open, for `aria-expanded`. */
  const openFor = ctx.state && button && target ? keyOf(target) : null;
  return { openAtPointer, openUnder, pressButton, clickButton, openFor, menu };
}
