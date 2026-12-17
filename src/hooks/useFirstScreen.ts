import { startTransition, useEffect, useMemo, useState } from "react";

/** More than a tall window shows, in rows or in tiles. */
const FIRST_SCREEN = 60;
/** Then this many at a time, so that no step holds up a key or a click. */
const STEP = 200;

/**
 * The rows of a long list to draw now: the first screen of them, then the rest
 * step by step. A view opens as fast with 1000 connections as with 60.
 */
export function useFirstScreen<T>(rows: T[], need = 0): T[] {
  const [count, setCount] = useState(FIRST_SCREEN);
  // A list that a search shortened grows again the same way.
  const kept = Math.max(FIRST_SCREEN, rows.length);
  if (count > kept + STEP) setCount(kept);
  useEffect(() => {
    if (count < rows.length) startTransition(() => setCount(count + STEP));
  }, [count, rows.length]);
  const upTo = Math.max(count, need);
  return useMemo(() => (upTo < rows.length ? rows.slice(0, upTo) : rows), [rows, upTo]);
}
