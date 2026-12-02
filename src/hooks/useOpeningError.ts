import { useState } from "react";

/**
 * The error of a form's last submit, or null when that submit belongs to an
 * earlier opening of the form or to another item: a form stays mounted while
 * closed, Edit on another row swaps the item in an open form, and
 * `useActionState` keeps its last state. Each submit returns a new state, so
 * the one held when `opening` (what is open, `null` while closed) last
 * changed is the one to hide. A save still running at that moment is not
 * covered: its late error shows on what is open then (docs/backlog.md 49).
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
