import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** A row of the Files list, in rem: `min-h-6`, and its line and padding are as high. */
export const ROW_REM = 1.5;
/** The same in pixels, which the font size in Settings changes. */
export const rowHeight = () => ROW_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);

/** A folder with more rows than this has only those near the view in the page. */
const WINDOWED_FROM = 500;
/** Rows kept above and below the view, for a scroll to have something to show. */
const AROUND = 50;
/** The window moves by this many rows, so most scroll events redraw nothing. */
const STEP = 25;

/**
 * Which of a long list's rows to draw, as [first, after the last]: 10,000 rows
 * take about a second to put in the page, on every sort, filter and return to
 * the view. A list of ordinary length is drawn whole.
 */
export function useRowWindow(listRef: RefObject<HTMLElement | null>, count: number): [number, number] {
  const windowed = count > WINDOWED_FROM;
  const [first, setFirst] = useState(0);
  const [rows, setRows] = useState(2 * STEP);
  useEffect(() => {
    const list = listRef.current;
    if (!windowed || !list) return;
    const look = () => {
      const height = rowHeight();
      setFirst(Math.floor(list.scrollTop / height / STEP) * STEP);
      setRows((Math.ceil(list.clientHeight / height / STEP) + 1) * STEP);
    };
    look();
    const resized = new ResizeObserver(look);
    resized.observe(list);
    // Drawn before the frame that shows it: the scrollbar can jump to rows not in the page.
    const scrolled = () => flushSync(look);
    list.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      resized.disconnect();
      list.removeEventListener("scroll", scrolled);
    };
  }, [listRef, windowed]);
  if (!windowed) return [0, count];
  // A list that got shorter is drawn before its scroll event comes.
  const from = Math.max(0, Math.min(first, count - rows) - AROUND);
  return [from, Math.min(count, from + rows + 2 * AROUND)];
}
