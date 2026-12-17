import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { DRAG_THRESHOLD, preventSelection, swallowTrailingClick } from "@/hooks/usePointerDrag";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { rowHeight } from "./useRowWindow";

/**
 * Picking rows by dragging a rectangle over them, from anywhere in a pane's
 * list but a name or its icon, which drag the file itself.
 *
 * The rectangle is `band`, a child of the list, placed by hand in the list's
 * own coordinates: it scrolls with the rows, and a move that touches no other
 * row redraws nothing. The list follows a pointer taken past its top or bottom.
 *
 * `onPick` gets the first and last row touched (their `data-roving-index`), or
 * null when the rectangle is over none; `started` on the first call of a drag,
 * and `additive` when Shift, Ctrl or Cmd was held as it began.
 */
export function useBandSelect(
  listRef: RefObject<HTMLElement | null>,
  bandRef: RefObject<HTMLElement | null>,
  onPick: (range: [number, number] | null, additive: boolean, started: boolean) => void,
) {
  const pick = useLatestCallback(onPick);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return useCallback(
    (event: ReactPointerEvent) => {
      const list = listRef.current;
      const band = bandRef.current;
      if (event.button !== 0 || !list || !band) return;
      // A press on the scrollbar drags the scrollbar.
      const box = list.getBoundingClientRect();
      if (event.clientX >= box.left + list.clientLeft + list.clientWidth) return;
      stop.current?.();

      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      /** A point of the window, in the list's scrolled content. */
      const inList = (x: number, y: number) => {
        const { left, top } = list.getBoundingClientRect();
        return { x: x - left + list.scrollLeft, y: y - top + list.scrollTop };
      };
      const from = inList(event.clientX, event.clientY);
      // What the list holds, measured before the rectangle shows: the rectangle stops
      // there, or it would make the list longer and wider, and the list follow it.
      const extent = { x: list.clientWidth + list.scrollLeft, y: list.scrollHeight };
      let pointer = { x: event.clientX, y: event.clientY };
      let drawn = false;
      let picked = "";
      const allowSelection = preventSelection();

      const draw = () => {
        const at = inList(pointer.x, pointer.y);
        const to = {
          x: Math.min(Math.max(at.x, 0), extent.x),
          y: Math.min(Math.max(at.y, 0), extent.y),
        };
        const top = Math.min(from.y, to.y);
        const bottom = Math.max(from.y, to.y);
        Object.assign(band.style, {
          left: `${Math.min(from.x, to.x)}px`,
          top: `${top}px`,
          width: `${Math.abs(to.x - from.x)}px`,
          height: `${bottom - top}px`,
        });
        band.hidden = false;
        // Rows are as wide as the list, so only how high the rectangle reaches counts.
        let first = -1;
        let last = -1;
        for (const row of list.querySelectorAll<HTMLElement>("[data-roving-index], [data-gap-from]")) {
          const end = row.offsetTop + row.offsetHeight;
          if (end <= top) continue;
          if (row.offsetTop >= bottom) break;
          // A gap stands for the rows of a long list that are not in the page.
          const gap = row.dataset.gapFrom;
          const at = (y: number) => Number(gap) + Math.floor((y - row.offsetTop) / rowHeight());
          if (first < 0) first = gap ? at(Math.max(top, row.offsetTop)) : Number(row.dataset.rovingIndex);
          last = gap ? at(Math.min(bottom, end) - 1) : Number(row.dataset.rovingIndex);
        }
        const range = `${first}:${last}`;
        if (!drawn || range !== picked) pick(first < 0 ? null : [first, last], additive, !drawn);
        picked = range;
        drawn = true;
      };

      const onMove = (e: PointerEvent) => {
        // No button down: the release was lost (outside the window, say).
        if ((e.buttons & 1) === 0) {
          end();
          return;
        }
        pointer = { x: e.clientX, y: e.clientY };
        const moved = Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY);
        if (!drawn && moved < DRAG_THRESHOLD) return;
        const edges = list.getBoundingClientRect();
        if (e.clientY < edges.top) list.scrollTop -= edges.top - e.clientY;
        else if (e.clientY > edges.bottom) list.scrollTop += e.clientY - edges.bottom;
        draw();
      };
      // The wheel, or the list following the pointer: the rectangle reaches further.
      const onScroll = () => {
        if (drawn) draw();
      };
      const onUp = () => {
        // The release is also a click on the row under it, which would pick that row alone.
        if (drawn) swallowTrailingClick();
        end();
      };
      const end = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", end);
        list.removeEventListener("scroll", onScroll);
        band.hidden = true;
        allowSelection();
        stop.current = null;
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", end);
      list.addEventListener("scroll", onScroll);
      stop.current = end;
    },
    [listRef, bandRef, pick],
  );
}
