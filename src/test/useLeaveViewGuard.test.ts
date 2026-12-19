import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { useViewStore } from "@/store/useViewStore";

describe("useLeaveViewGuard", () => {
  beforeEach(() => useViewStore.setState({ view: "connections", leaveGuards: [] }));

  it("keeps a second editor's guard when the first one closes", () => {
    // Bulk edit and the connection form open together; the form is cancelled.
    const askBulk = vi.fn();
    const bulk = renderHook(() => useLeaveViewGuard(true, askBulk, () => {}));
    const form = renderHook(() => useLeaveViewGuard(true, (close) => close(), () => {}));
    form.unmount();

    act(() => useViewStore.getState().setView("settings"));
    expect(askBulk).toHaveBeenCalledTimes(1);
    expect(useViewStore.getState().view).toBe("connections");
    bulk.unmount();
  });

  it("asks every guard in turn, and any Keep stops the switch", () => {
    let keepSecond = true;
    const first = vi.fn((close: () => void) => close());
    const second = vi.fn((close: () => void) => {
      if (!keepSecond) close();
    });
    renderHook(() => useLeaveViewGuard(true, first, () => {}));
    renderHook(() => useLeaveViewGuard(true, second, () => {}));

    act(() => useViewStore.getState().setView("settings"));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(useViewStore.getState().view).toBe("connections");

    keepSecond = false;
    act(() => useViewStore.getState().setView("settings"));
    expect(useViewStore.getState().view).toBe("settings");
  });

  it("closes no editor when a later one keeps its changes", () => {
    const closeFirst = vi.fn();
    // The first is let go (Discard); the second keeps editing.
    renderHook(() => useLeaveViewGuard(true, (close) => close(), closeFirst));
    renderHook(() => useLeaveViewGuard(true, () => {}, () => {}));
    act(() => useViewStore.getState().setView("settings"));
    expect(closeFirst).not.toHaveBeenCalled();
    expect(useViewStore.getState().view).toBe("connections");
  });
});
