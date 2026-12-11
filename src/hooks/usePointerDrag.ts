import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

/** How far the pointer moves before a press counts as a drag, not a click. */
export const DRAG_THRESHOLD = 5;

interface PointerDragChip<T> {
  x: number;
  y: number;
  label: string;
  /** What letting go here would drop onto, null over nothing. */
  target: T | null;
  /** Whether there is such a target. */
  overTarget: boolean;
}

/**
 * The release of a drag that started and ended on one element is also a click
 * on it, which on a connection row would open a session. The browser sends that
 * click in the same task as the release, so a timer is late enough to stop
 * listening without eating a later, real click.
 */
export function swallowTrailingClick() {
  const swallow = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
}

/**
 * Keep a press from selecting text until what this returns is called. The rows
 * being dragged are `select-none`, but WebKit can start a selection on a press
 * on one regardless, and as the pointer moves that selection runs across the
 * page to whatever can be selected, lighting up the search box.
 */
export function preventSelection(): () => void {
  const prevent = (event: Event) => event.preventDefault();
  window.addEventListener("selectstart", prevent, true);
  return () => window.removeEventListener("selectstart", prevent, true);
}

/**
 * A drag cancelled with the button still down: its release is still to come,
 * and the click that goes with it must not count either. A cancel or a new
 * press means that release was lost, and nothing may stay behind to eat a
 * later, real click. `onSettled` hears when the wait is over, either way.
 */
function swallowClickOfComingRelease(onSettled: () => void) {
  const onRelease = () => {
    stopWaiting();
    swallowTrailingClick();
  };
  const stopWaiting = () => {
    window.removeEventListener("pointerup", onRelease, true);
    window.removeEventListener("pointercancel", stopWaiting, true);
    window.removeEventListener("pointerdown", stopWaiting, true);
    onSettled();
  };
  window.addEventListener("pointerup", onRelease, true);
  window.addEventListener("pointercancel", stopWaiting, true);
  window.addEventListener("pointerdown", stopWaiting, true);
}

interface PointerDragOptions {
  /**
   * How long the button stays down before moving drags, for something that is
   * mostly clicked. A move sooner gives up on the press, and a hold released
   * without moving is still a click. `held` says when the wait is over.
   */
  holdMs?: number;
}

/**
 * Dragging inside the page. Pointer events rather than HTML5 drag and drop:
 * dropping files from the desktop needs Tauri's `dragDropEnabled`, which on
 * Windows turns HTML5 drag and drop off inside the page.
 *
 * `targetAt` says what a point would drop onto. Escape cancels a drag, and
 * goes no further: Radix hears it on the document on its way down, where it
 * would also close the side panel. A press that has not become a drag leaves
 * Escape alone, unless it was held long enough to be about to.
 */
export function usePointerDrag<T>(
  targetAt: (x: number, y: number) => T | null,
  { holdMs }: PointerDragOptions = {},
) {
  const [chip, setChip] = useState<PointerDragChip<T> | null>(null);
  const [held, setHeld] = useState(false);
  const endDrag = useRef<(() => void) | null>(null);
  const latestTargetAt = useRef(targetAt);
  useEffect(() => {
    latestTargetAt.current = targetAt;
  });

  useEffect(() => () => endDrag.current?.(), []);

  const startPress = useCallback(
    (event: ReactPointerEvent, label: () => string, onDrop: (target: T) => void) => {
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
      endDrag.current?.();
      const { clientX: startX, clientY: startY } = event;
      let dragging = false;
      let ready = holdMs === undefined;
      const allowSelection = preventSelection();

      const onMove = (e: PointerEvent) => {
        // No button down: the release was lost (outside the window, say).
        if ((e.buttons & 1) === 0) {
          end();
          return;
        }
        if (!dragging) {
          if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
          if (!ready) {
            end();
            return;
          }
          dragging = true;
          window.addEventListener("keydown", onKey, true);
        }
        const target = latestTargetAt.current(e.clientX, e.clientY);
        setChip({
          x: e.clientX,
          y: e.clientY,
          label: label(),
          target,
          overTarget: target !== null,
        });
      };
      const onUp = (e: PointerEvent) => {
        const target = dragging ? latestTargetAt.current(e.clientX, e.clientY) : null;
        if (dragging) swallowTrailingClick();
        end();
        if (target !== null) onDrop(target);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        e.preventDefault();
        stopFollowing();
        // The button is still down, so the pointer could yet select something.
        swallowClickOfComingRelease(allowSelection);
      };
      const stopFollowing = () => {
        clearTimeout(holdTimer);
        setHeld(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", end);
        window.removeEventListener("keydown", onKey, true);
        endDrag.current = null;
        setChip(null);
      };
      const end = () => {
        stopFollowing();
        allowSelection();
      };
      const holdTimer =
        holdMs === undefined
          ? undefined
          : setTimeout(() => {
              ready = true;
              setHeld(true);
              window.addEventListener("keydown", onKey, true);
            }, holdMs);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", end);
      endDrag.current = end;
    },
    [holdMs],
  );

  return { chip, held, startPress };
}
