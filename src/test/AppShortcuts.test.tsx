import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useViewStore } from "@/store/useViewStore";

// Never settles: the stores stay on their defaults.
vi.mock("@/lib/tauri", () => ({ invoke: () => new Promise(() => {}) }));

// As the hook reads it: on macOS the mod key is Meta, elsewhere Ctrl.
const MOD = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || "") ? "metaKey" : "ctrlKey";

describe("App", () => {
  it("mod+n opens no New Connection form when the user keeps editing", () => {
    useDialogsStore.setState({ connFormOpen: false });
    useViewStore.setState({ view: "credentials" });
    render(<App />);
    let leave: (() => void) | null = null;
    // "Discard changes?" left unanswered, then "Keep editing": `leave` never runs.
    act(() => useViewStore.setState({ leaveGuard: (proceed) => { leave = proceed; } }));

    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", [MOD]: true, bubbles: true })); });
    expect(leave).not.toBeNull();
    expect(useDialogsStore.getState().connFormOpen).toBe(false);

    act(() => leave!());
    expect(useViewStore.getState().view).toBe("connections");
    expect(useDialogsStore.getState().connFormOpen).toBe(true);
    useViewStore.setState({ leaveGuard: null });
    useDialogsStore.setState({ connFormOpen: false });
  });
});
