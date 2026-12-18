import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { overlayHost } from "@/lib/overlayHost";
import { cn } from "@/lib/utils";

/**
 * A single item rendered inside a {@link ContextMenu}.
 *
 * Items are either selectable rows (with a `label` and `onClick`) or visual
 * separators (`{ separator: true }`). Selectable items may be marked as
 * `destructive` to render in the destructive color, or `disabled` when they
 * cannot be used now: a menu opens without them (see `withoutUnavailable`).
 */
export type ContextMenuItem =
  | {
      separator: true;
    }
  | {
      separator?: false;
      label: string;
      /** Optional leading icon node (rendered with `aria-hidden`). */
      icon?: React.ReactNode;
      onClick: () => void;
      disabled?: boolean;
      destructive?: boolean;
      /** A setting it turns on or off, as its toolbar button's pressed state: given, the item says whether it is on. */
      checked?: boolean;
      testId?: string;
    };

interface ContextMenuProps {
  /** Viewport-relative coordinates where the menu should anchor. */
  position: { x: number; y: number };
  items: ContextMenuItem[];
  onClose: () => void;
  /** Optional accessible label for the menu (defaults to "Context menu"). */
  ariaLabel?: string;
  /** Where focus goes on close; defaults to what had focus when it opened. */
  restoreFocusTo?: HTMLElement | null;
  /** The menu of a button with a word (Actions), which grays what cannot be done instead of leaving it out. */
  grayUnavailable?: boolean;
}

const SEP = (item: ContextMenuItem): item is { separator: true } =>
  "separator" in item && item.separator === true;

/**
 * A context menu shows what can be done here and now, so what cannot is left out
 * rather than greyed (Apple's and Microsoft's guidelines agree; a menu bar, a
 * toolbar or the Actions menu greys it instead). Separators with nothing between
 * them go too.
 */
function withoutUnavailable(items: ContextMenuItem[], hidden: ReadonlySet<string>): ContextMenuItem[] {
  const left = items.filter((item) => SEP(item) || !hidden.has(item.label));
  const first = left.findIndex((item) => !SEP(item));
  return left.filter((item, i) => !SEP(item) || (i > first && i < left.length - 1 && !SEP(left[i + 1])));
}

/**
 * Floating, keyboard-navigable context menu.
 *
 * - Items that are `disabled` as it opens are not shown. One that becomes so
 *   while it is open turns grey instead: nothing moves under the pointer.
 *
 * - Roving focus: ArrowDown / ArrowUp move between enabled items, with
 *   Home / End jumping to ends. Disabled items and separators are skipped.
 * - Enter / Space activates the focused item.
 * - Escape, Tab, click-outside, or any window blur closes the menu; Escape
 *   goes no further, so a side panel beside it stays open.
 * - Opening focuses the first enabled item; closing returns focus to whatever
 *   had it before (callers don't need to manage this). Focus is not trapped.
 * - The menu position is clamped inside the viewport so it never opens off-
 *   screen at the right or bottom edge.
 *
 * Rendered via a portal into the overlay host so it escapes overflow clips
 * and stacking contexts of the trigger.
 */
export function ContextMenu({
  position,
  items: allItems,
  onClose,
  ariaLabel = "Context menu",
  restoreFocusTo,
  grayUnavailable = false,
}: ContextMenuProps) {
  // Decided as it opens: `position` is a new object each time, and the same one until it closes.
  const hidden = useMemo(
    () => new Set(grayUnavailable ? [] : allItems.flatMap((item) => (!SEP(item) && item.disabled ? [item.label] : []))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [position],
  );
  const items = withoutUnavailable(allItems, hidden);
  const empty = items.length === 0;
  // Nothing can be done here: no empty box.
  useEffect(() => {
    if (empty) onClose();
  }, [empty, onClose]);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // Snapshot the element that had focus when the menu opened so we can
  // restore focus there on close (Shift+F10/ContextMenu-key opens
  // typically come FROM the trigger row — we want focus to return to
  // it, not vanish into <body>).
  const restoreTargetRef = useRef<HTMLElement | null>(restoreFocusTo ?? null);
  if (restoreTargetRef.current === null && typeof document !== "undefined") {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      restoreTargetRef.current = active;
    }
  }

  // Indices of items that can receive focus (skip separators + disabled).
  const focusableIndices = items
    .map((item, idx) =>
      SEP(item) || item.disabled ? -1 : idx,
    )
    .filter((idx) => idx >= 0);

  const [focusedIndex, setFocusedIndex] = useState<number>(
    focusableIndices[0] ?? -1,
  );

  // Focus the first enabled item on mount so the menu is keyboard-usable
  // immediately after opening. Restore focus to whatever opened the
  // menu when it unmounts.
  useEffect(() => {
    const first = focusableIndices[0];
    if (first === undefined) return;
    setFocusedIndex(first);
    // Defer focus so the portal is mounted before we move focus into it.
    queueMicrotask(() => {
      itemRefs.current[first]?.focus();
    });
    const restoreTarget = restoreTargetRef.current;
    return () => {
      if (restoreTarget && restoreTarget.isConnected) {
        // Use a microtask so we run after React has detached the portal
        // (otherwise focus can briefly land on <body>).
        queueMicrotask(() => restoreTarget.focus());
      }
    };
    // We intentionally only run this on mount; subsequent item changes are
    // rare and recomputing focus would steal it from the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close on click outside.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // Close on Escape, even before the menu has focus. On the window while it is
  // on its way down, and stopped there: Radix hears it on the document, and
  // would close a side panel open beside the menu as well.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [onClose]);

  // Close when the window loses focus (e.g. user alt-tabs away).
  useEffect(() => {
    const handler = () => onClose();
    window.addEventListener("blur", handler);
    return () => window.removeEventListener("blur", handler);
  }, [onClose]);

  const moveFocus = (direction: 1 | -1) => {
    if (focusableIndices.length === 0) return;
    const currentPos = focusableIndices.indexOf(focusedIndex);
    const nextPos =
      currentPos === -1
        ? direction === 1
          ? 0
          : focusableIndices.length - 1
        : (currentPos + direction + focusableIndices.length) %
          focusableIndices.length;
    const nextIdx = focusableIndices[nextPos];
    setFocusedIndex(nextIdx);
    itemRefs.current[nextIdx]?.focus();
  };

  const focusEnd = (which: "first" | "last") => {
    if (focusableIndices.length === 0) return;
    const idx =
      which === "first"
        ? focusableIndices[0]
        : focusableIndices[focusableIndices.length - 1];
    setFocusedIndex(idx);
    itemRefs.current[idx]?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusEnd("first");
    } else if (e.key === "End") {
      e.preventDefault();
      focusEnd("last");
    } else if (e.key === "Tab") {
      // Focus leaving would leave the menu open, swallowing the next Escape.
      e.preventDefault();
      onClose();
    }
  };

  const activate = (item: ContextMenuItem) => {
    if (SEP(item) || item.disabled) return;
    onClose();
    // Defer the click handler until after onClose has settled, so any
    // dialog/menu the handler opens isn't immediately closed by the
    // outside-click handler that's about to run as part of unmount.
    queueMicrotask(() => item.onClick());
  };

  // Clamp position inside the viewport, from the menu's real size, measured
  // before it paints. An estimate left in place would only give way at the next
  // render, which the first hover causes: the menu would jump, and another item
  // would be under the pointer as it presses.
  const [size, setSize] = useState({ width: 200, height: items.length * 32 + 8 });
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (element) setSize({ width: element.offsetWidth, height: element.offsetHeight });
  }, [items.length]);
  const x = Math.max(4, Math.min(position.x, window.innerWidth - size.width - 8));
  const y = Math.max(4, Math.min(position.y, window.innerHeight - size.height - 8));

  if (empty) return null;

  const menu = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className="fixed z-[9999] min-w-[180px] rounded-md border bg-popover shadow-md py-1 text-sm text-popover-foreground"
      style={{ left: x, top: y }}
    >
      {items.map((item, idx) => {
        if (SEP(item)) {
          return (
            <div
              key={`sep-${idx}`}
              role="separator"
              aria-orientation="horizontal"
              className="my-1 h-px bg-border"
            />
          );
        }
        const isFocused = focusedIndex === idx;
        return (
          <button
            key={`item-${idx}`}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            data-testid={item.testId}
            tabIndex={isFocused ? 0 : -1}
            disabled={item.disabled}
            onClick={() => activate(item)}
            onMouseEnter={() => {
              if (!item.disabled) setFocusedIndex(idx);
            }}
            className={cn(
              "w-full text-left px-3 py-1.5 flex items-center gap-2 cursor-default",
              "focus:outline-none focus:bg-accent focus:text-accent-foreground",
              "hover:bg-accent hover:text-accent-foreground",
              item.destructive &&
                "text-destructive focus:text-destructive hover:text-destructive",
              item.disabled && "opacity-50 cursor-not-allowed pointer-events-none",
            )}
          >
            {item.icon && (
              <span className="shrink-0 inline-flex" aria-hidden="true">
                {item.icon}
              </span>
            )}
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </div>
  );

  return createPortal(menu, overlayHost());
}

export function isContextMenuKey(e: Pick<KeyboardEvent, "shiftKey" | "key">): boolean {
  // Shift+F10 is the WCAG/AAA keyboard shortcut for opening a context
  // menu and works across all desktop platforms. The ContextMenu key
  // (key === "ContextMenu") is the dedicated physical key on most
  // full-size keyboards. We treat both identically.
  return (e.shiftKey && e.key === "F10") || e.key === "ContextMenu";
}

/**
 * Ergonomic hook for callers that just need to track open/position state
 * for a {@link ContextMenu}. Wire `onContextMenu={open}` on any element and
 * conditionally render the menu when `state` is non-null.
 *
 * For full keyboard accessibility, also wire `onKeyDown={onKeyDown}` on
 * the same element. This opens the menu when the user presses the
 * platform-standard context-menu shortcuts:
 *   - Shift+F10  (works on every desktop OS — WCAG 2.1.1 keyboard)
 *   - ContextMenu key  (the dedicated key on most full-size keyboards)
 *
 * The keyboard-opened menu is anchored to the bottom-left of the
 * triggering element rather than the mouse cursor, so the menu still
 * appears in a sensible place when there is no pointer event.
 *
 * ```tsx
 * const ctx = useContextMenu();
 * return (
 *   <>
 *     <div
 *       onContextMenu={ctx.open}
 *       onKeyDown={ctx.onKeyDown}
 *       tabIndex={0}
 *     >
 *       right-click or Shift+F10 me
 *     </div>
 *     {ctx.state && (
 *       <ContextMenu position={ctx.state} onClose={ctx.close} items={...} />
 *     )}
 *   </>
 * );
 * ```
 */
export function useContextMenu() {
  const [state, setState] = useState<{ x: number; y: number } | null>(null);
  const open = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY });
  };
  const openAt = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    // Anchor at bottom-left of the element with a small inset so the
    // menu never overlaps the trigger.
    setState({ x: rect.left + 4, y: rect.bottom + 2 });
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!isContextMenuKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    openAt(e.currentTarget);
  };
  const close = () => setState(null);
  return { state, open, openAt, onKeyDown, close };
}
