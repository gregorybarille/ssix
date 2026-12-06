import { useEffect, type RefObject } from "react";

/**
 * After a refused save, bring the first field marked invalid into view and
 * focus it: in a long form it can be far above the Save button. Runs once per
 * submit result, so typing afterwards is left alone. A field in a closed
 * `FormFold` opens it first.
 */
export function useRevealFirstError(
  container: RefObject<HTMLElement | null>,
  submitState: { error: string | null },
): void {
  useEffect(() => {
    if (!submitState.error) return;
    const field = container.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!field) return;
    const reveal = () => {
      // jsdom has no scrollIntoView.
      field.scrollIntoView?.({ block: "center" });
      field.focus({ preventScroll: true });
    };
    // A closed fold (`FormFold`) hides the field: open it, then reveal once it shows.
    const fold = field.closest<HTMLElement>("[data-fold-content][hidden]");
    if (!fold) return reveal();
    document.getElementById(fold.id.replace(/-content$/, "-toggle"))?.click();
    requestAnimationFrame(reveal);
  }, [submitState, container]);
}
