import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useViewStore } from "@/store/useViewStore";
import { EDIT_CONNECTION_EVENT } from "@/services/windowMove";

// Never settles: the stores stay on their defaults.
vi.mock("@/lib/tauri", () => ({ invoke: () => new Promise(() => {}) }));

/** What the main window listens to, by event: a detached window's Edit comes this way. */
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
    setFocus: async () => {},
  }),
}));

// As the hook reads it: on macOS the mod key is Meta, elsewhere Ctrl.
const MOD = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || "") ? "metaKey" : "ctrlKey";

describe("App", () => {
  it("mod+n opens no New Connection form when the user keeps editing", () => {
    useDialogsStore.setState({ connFormOpen: false });
    useViewStore.setState({ view: "credentials" });
    render(<App />);
    let leave: (() => void) | null = null;
    // "Discard changes?" left unanswered, then "Keep editing": `leave` never runs.
    act(() => useViewStore.setState({ leaveGuards: [(proceed) => { leave = proceed; }] }));

    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", [MOD]: true, bubbles: true })); });
    expect(leave).not.toBeNull();
    expect(useDialogsStore.getState().connFormOpen).toBe(false);

    act(() => leave!());
    expect(useViewStore.getState().view).toBe("connections");
    expect(useDialogsStore.getState().connFormOpen).toBe(true);
    useViewStore.setState({ leaveGuards: [] });
    useDialogsStore.setState({ connFormOpen: false });
  });

  it("opens a detached pane's Edit only once the main window's unsaved changes are left", async () => {
    useDialogsStore.setState({ connFormOpen: false });
    useViewStore.setState({ view: "credentials" });
    render(<App />);
    await vi.waitFor(() => expect(listeners.has(EDIT_CONNECTION_EVENT)).toBe(true));
    let leave: (() => void) | null = null;
    act(() => useViewStore.setState({ leaveGuards: [(proceed) => { leave = proceed; }] }));

    const connection = { id: "c1", name: "web", host: "web", port: 22, type: "direct", credential_id: "k" };
    act(() => listeners.get(EDIT_CONNECTION_EVENT)!({ payload: { connection } }));
    expect(leave).not.toBeNull();
    expect(useDialogsStore.getState().connFormOpen).toBe(false);

    act(() => leave!());
    expect(useViewStore.getState().view).toBe("connections");
    expect(useDialogsStore.getState()).toMatchObject({ connFormOpen: true, editingConn: { id: "c1" } });
    useViewStore.setState({ leaveGuards: [] });
    useDialogsStore.setState({ connFormOpen: false, editingConn: null });
  });
});
