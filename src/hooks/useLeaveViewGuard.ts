import { useEffect, useRef } from "react";
import { useViewStore, type LeaveGuard } from "@/store/useViewStore";

/**
 * While `active`, switching to another view first goes through
 * `requestClose` (from `useUnsavedChangesGuard`): a clean editor closes
 * and the view changes at once, a dirty one asks before discarding, and
 * "keep editing" stays on the view.
 */
export function useLeaveViewGuard(
  active: boolean,
  requestClose: (close: () => void) => void,
  close: () => void,
) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!active) return;
    // Closed only once every open editor agreed to the switch.
    const guard: LeaveGuard = (proceed) => requestClose(() => proceed(() => closeRef.current()));
    const { addLeaveGuard, removeLeaveGuard } = useViewStore.getState();
    addLeaveGuard(guard);
    return () => removeLeaveGuard(guard);
  }, [active, requestClose]);
}
