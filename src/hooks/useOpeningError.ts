import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * The error of a form's last submit, or null when that submit belongs to an
 * earlier opening of the form or to another item: a form stays mounted while
 * closed, Edit on another row swaps the item in an open form, and
 * `useActionState` keeps its last state. Each submit returns a new state, so
 * the one held when `opening` (what is open, `null` while closed) last
 * changed is the one to hide. A save still running at that moment is the job
 * of `useOpeningCheck`.
 */
export function useOpeningError(
  opening: string | null,
  state: { error: string | null },
): string | null {
  const [seen, setSeen] = useState(opening);
  const [atOpening, setAtOpening] = useState<typeof state | null>(null);
  if (opening !== seen) {
    setSeen(opening);
    if (opening !== null) setAtOpening(state);
  }
  return state === atOpening ? null : state.error;
}

/**
 * For a submit that awaits: call the returned `begin` when it starts, and the
 * function `begin` returns says, once the await is over, whether the same
 * opening is still showing. A save that ends after another item was opened,
 * or after the form was closed and opened again, must not close that form or
 * show its error there.
 */
export function useOpeningCheck(opening: string | null): () => () => boolean {
  const generation = useRef(0);
  const seen = useRef(opening);
  useLayoutEffect(() => {
    if (seen.current === opening) return;
    seen.current = opening;
    generation.current += 1;
  }, [opening]);
  return useCallback(() => {
    const at = generation.current;
    return () => generation.current === at;
  }, []);
}
