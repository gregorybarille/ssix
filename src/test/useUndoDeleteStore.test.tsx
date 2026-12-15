import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@/lib/tauri";
import { pendingDeleteIds } from "@/lib/pendingDeletes";
import { UndoDeleteToast } from "@/components/app/UndoDeleteToast";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { UNDO_DELETE_MS, useUndoDeleteStore } from "@/store/useUndoDeleteStore";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const conn = (id: string) => ({ id, name: `host-${id}`, host: "h", port: 22, type: "direct" }) as Connection;
const all = [conn("a"), conn("b"), conn("c")];
const shown = () => useConnectionsStore.getState().connections.map((c) => c.id);

beforeEach(() => {
  vi.useFakeTimers();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => (command === "get_connections" ? all : undefined));
  usePortForwardsStore.setState({ stopForwardsOf: vi.fn().mockResolvedValue(undefined) });
  useConnectionsStore.setState({ connections: all });
});

afterEach(async () => {
  await act(() => useUndoDeleteStore.getState().flush());
  pendingDeleteIds.clear();
  useUndoDeleteStore.setState({ toast: null });
  vi.useRealTimers();
});

describe("deleting with Undo", () => {
  it("takes them off the lists at once, stops their forwards, and deletes them later", async () => {
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0], all[1]]));
    expect(shown()).toEqual(["c"]);
    expect(usePortForwardsStore.getState().stopForwardsOf).toHaveBeenCalledWith("a");
    expect(useUndoDeleteStore.getState().toast).toEqual({ message: "Deleted 2 connections.", undo: true });
    expect(invokeMock).not.toHaveBeenCalledWith("delete_connection", expect.anything());
    // A reload meanwhile leaves them out.
    await act(() => useConnectionsStore.getState().fetchConnections());
    expect(shown()).toEqual(["c"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_DELETE_MS);
    });
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "a" });
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "b" });
    expect(useUndoDeleteStore.getState().toast).toBeNull();
  });

  it("brings them back on Undo, deleting nothing", async () => {
    render(<UndoDeleteToast />);
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    expect(screen.getByTestId("undo-delete-toast")).toHaveTextContent("Deleted host-a.");
    await act(async () => {
      fireEvent.click(screen.getByTestId("undo-delete"));
    });
    expect(shown()).toEqual(["a", "b", "c"]);
    expect(screen.queryByTestId("undo-delete-toast")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_DELETE_MS);
    });
    expect(invokeMock).not.toHaveBeenCalledWith("delete_connection", expect.anything());
  });

  it("deletes the first at once when a second delete comes, and on flush", async () => {
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[1]]));
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "a" });
    expect(invokeMock).not.toHaveBeenCalledWith("delete_connection", { id: "b" });
    await act(() => useUndoDeleteStore.getState().flush());
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "b" });
  });

  it("puts back and names what could not be deleted", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "delete_connection") throw new Error("disk full");
      return all;
    });
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    await act(() => useUndoDeleteStore.getState().flush());
    expect(useUndoDeleteStore.getState().toast).toEqual({
      message: "Could not delete host-a (disk full).",
      undo: false,
    });
    expect(shown()).toEqual(["a", "b", "c"]);
  });

  it("keeps the time while the toast is held, and lets go of the picks", async () => {
    const { useConnectionSelectionStore } = await import("@/store/useConnectionSelectionStore");
    useConnectionSelectionStore.getState().set(["a", "c"]);
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
    act(() => useUndoDeleteStore.getState().hold(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_DELETE_MS * 2);
    });
    expect(invokeMock).not.toHaveBeenCalledWith("delete_connection", expect.anything());
    act(() => useUndoDeleteStore.getState().hold(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_DELETE_MS);
    });
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "a" });
  });

  it("lets a failure of the first delete leave the second one's Undo on screen", async () => {
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "delete_connection" && args?.id === "a") throw new Error("disk full");
      return command === "get_connections" ? all : undefined;
    });
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[1]]));
    expect(useUndoDeleteStore.getState().toast).toEqual({
      message: "Could not delete host-a (disk full). Deleted host-b.",
      undo: true,
    });
  });

  it("waits for a delete under way when flushed, so a closing window loses none", async () => {
    let finish!: () => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "delete_connection") await new Promise<void>((resolve) => (finish = resolve));
      return command === "get_connections" ? all : undefined;
    });
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    act(() => void vi.advanceTimersByTime(UNDO_DELETE_MS));
    let flushed = false;
    const flushing = useUndoDeleteStore.getState().flush().then(() => (flushed = true));
    await act(() => Promise.resolve());
    expect(flushed).toBe(false);
    finish();
    await act(() => flushing);
    expect(flushed).toBe(true);
  });

  it("takes the Undo away as the delete starts, so a late Undo cannot seem to work", async () => {
    let finish!: () => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "delete_connection") await new Promise<void>((resolve) => (finish = resolve));
      return command === "get_connections" ? all : undefined;
    });
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    act(() => void useUndoDeleteStore.getState().dismiss());
    expect(useUndoDeleteStore.getState().toast).toBeNull();
    invokeMock.mockClear();
    await act(() => useUndoDeleteStore.getState().undo());
    expect(invokeMock).not.toHaveBeenCalledWith("get_connections");
    finish();
    await act(() => useUndoDeleteStore.getState().flush());
  });
});

describe("settling a waiting delete before the backend is asked", () => {
  it("deletes for good before a write that must agree with the screen, not before a read", async () => {
    const { settlePendingDeletesBefore } = await import("@/lib/pendingDeletes");
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    await act(() => settlePendingDeletesBefore("git_sync_status"));
    expect(invokeMock).not.toHaveBeenCalledWith("delete_connection", expect.anything());
    await act(() => settlePendingDeletesBefore("add_connection"));
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "a" });
  });
});

describe("what a waiting delete does to what is open", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => (command === "get_connections" ? all : undefined));
    useConnectionsStore.setState({ connections: all });
  });

  it("starts again on Undo the forwards it stopped, and not those it did not", async () => {
    const startForward = vi.fn().mockResolvedValue(undefined);
    usePortForwardsStore.setState({
      stopForwardsOf: vi.fn().mockResolvedValue(undefined),
      startForward,
      sessions: [{ sessionId: "s", connection: all[0], connectionName: "host-a" }] as never,
    });
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0], all[1]]));
    await act(() => useUndoDeleteStore.getState().undo());
    expect(startForward).toHaveBeenCalledTimes(1);
    expect(startForward).toHaveBeenCalledWith(all[0]);
    usePortForwardsStore.setState({ sessions: [] });
  });

  it("closes a form open on one of them, and stops its terminals' reconnects", async () => {
    const { useDialogsStore } = await import("@/store/useDialogsStore");
    const { useTerminalsStore } = await import("@/store/useTerminalsStore");
    const cancelReconnect = vi.fn().mockResolvedValue(undefined);
    useTerminalsStore.setState({
      cancelReconnect,
      tabs: [{ id: "t", panes: [{ sessionId: "p", connection: all[0], reconnect: { attempt: 1 } }] }] as never,
    });
    usePortForwardsStore.setState({ stopForwardsOf: vi.fn().mockResolvedValue(undefined), sessions: [] });
    useDialogsStore.getState().openEditConnection(all[0]);
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    expect(useDialogsStore.getState().connFormOpen).toBe(false);
    expect(cancelReconnect).toHaveBeenCalledWith("p");
    useTerminalsStore.setState({ tabs: [] });
  });

  it("undoes on Mod+Z outside a text field, and deletes at once on ×", async () => {
    usePortForwardsStore.setState({ stopForwardsOf: vi.fn().mockResolvedValue(undefined), sessions: [] });
    render(<UndoDeleteToast />);
    const mod = /Mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[0]]));
    const input = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(input, { key: "z", ...mod });
    expect(useUndoDeleteStore.getState().toast?.undo).toBe(true);
    // Nor with a dialog open: the delete behind it is not what it is about.
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    fireEvent.keyDown(window, { key: "z", ...mod });
    expect(useUndoDeleteStore.getState().toast?.undo).toBe(true);
    dialog.remove();
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", ...mod });
    });
    expect(useUndoDeleteStore.getState().toast).toBeNull();
    expect(shown()).toEqual(["a", "b", "c"]);
    input.remove();

    await act(() => useUndoDeleteStore.getState().deleteWithUndo([all[1]]));
    await act(async () => {
      fireEvent.click(screen.getByTestId("undo-delete-dismiss"));
    });
    expect(invokeMock).toHaveBeenCalledWith("delete_connection", { id: "b" });
  });
});

