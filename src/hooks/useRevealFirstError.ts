import { useEffect, type RefObject } from "react";

/**
 * After a refused save, bring the first field marked invalid into view and
 * focus it: in a long form it can be far above the Save button. Runs once per
 * submit result, so typing afterwards is left alone.
 */
export function useRevealFirstError(
  container: RefObject<HTMLElement | null>,
  submitState: { error: string | null },
): void {
  useEffect(() => {
    if (!submitState.error) return;
    const field = container.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!field) return;
    // jsdom has no scrollIntoView.
    field.scrollIntoView?.({ block: "center" });
    field.focus({ preventScroll: true });
  }, [submitState, container]);
}
