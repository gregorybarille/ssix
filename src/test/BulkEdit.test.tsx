import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BulkEditDialog, SelectionBar, useBulkEditStore } from "@/components/connections/BulkEditDialog";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import type { Connection } from "@/types";
import { chooseSelectValue } from "./radixSelect";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const conn = (id: string, name: string): Connection =>
  ({ id, name, host: `${name}.example`, port: 22, type: "direct", credential_id: "c1", tags: [] }) as Connection;
const conns = [conn("a", "web"), conn("b", "db"), conn("c", "cache")];

beforeEach(() => {
  useConnectionSelectionStore.getState().clear();
  useBulkEditStore.getState().close();
  useConnectionsStore.setState({ connections: conns, error: null, isLoading: false });
  useCredentialsStore.setState({
    credentials: [
      { id: "c1", name: "one", username: "root", type: "password", password: "" },
      { id: "c2", name: "two", username: "deploy", type: "password", password: "" },
    ] as never,
  });
});

describe("picking connections in the list", () => {
  const renderList = (onConnect = vi.fn()) => {
    render(
      <ConnectionList connections={conns} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} onConnect={onConnect} />,
    );
    return onConnect;
  };
  const row = (id: string) => screen.getByTestId(`connection-row-${id}`);

  it("a click picks one row alone, a double-click connects, and not from a row's button", () => {
    const onConnect = renderList();
    fireEvent.click(row("a"));
    fireEvent.click(row("b"));
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["b"]);
    expect(onConnect).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByTestId("connection-more-b"));
    fireEvent.doubleClick(row("b"), { ctrlKey: true });
    expect(onConnect).not.toHaveBeenCalled();
    fireEvent.doubleClick(row("b"));
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(conns[1]);
  });

  it("Ctrl or Cmd adds a row, or takes it out", () => {
    const onConnect = renderList();
    fireEvent.click(row("a"), { ctrlKey: true, detail: 1 });
    fireEvent.click(row("c"), { metaKey: true, detail: 1 });
    expect(onConnect).not.toHaveBeenCalled();
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["a", "c"]);
    expect(row("a")).toHaveAttribute("data-selected", "true");
    expect(row("a")).toHaveAccessibleName(/selected/);
    fireEvent.click(row("a"), { ctrlKey: true, detail: 1 });
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["c"]);
  });

  it("Shift picks the range from the last row picked, and Escape lets go", () => {
    renderList();
    fireEvent.click(row("a"), { ctrlKey: true, detail: 1 });
    fireEvent.click(row("c"), { shiftKey: true, detail: 1 });
    expect(useConnectionSelectionStore.getState().selected).toEqual(new Set(["a", "b", "c"]));
    // From the same row again: the range shrinks.
    fireEvent.click(row("b"), { shiftKey: true, detail: 1 });
    expect(useConnectionSelectionStore.getState().selected).toEqual(new Set(["a", "b"]));
    fireEvent.keyDown(row("b"), { key: "Escape" });
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
  });

  it("one Actions menu offers everything for the rows picked", async () => {
    render(<SelectionBar />);
    act(() => useConnectionSelectionStore.getState().set(["a"]));
    // One alone has its row's buttons.
    expect(screen.queryByRole("button")).toBeNull();
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Actions", "Clear"]);
    fireEvent.click(screen.getByTestId("selection-actions"));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Connect…",
      "Open as a broadcast group…",
      "Transfer files…",
      "Run a command…",
      "Run a snippet…",
      "Disconnect…",
      "Copy SSH commands",
      "Edit connections…",
      "Delete connections…",
    ]);
    fireEvent.click(screen.getByTestId("selection-menu-delete"));
    await waitFor(() =>
      expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "delete", connections: conns.slice(0, 2) }),
    );
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
  });

  it("the bar counts the rows picked, and Clear lets go of them", () => {
    render(
      <>
        <SelectionBar />
      </>,
    );
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    expect(screen.getByTestId("connection-selection-bar")).toHaveTextContent("2 selected");
    fireEvent.click(screen.getByTestId("selection-clear"));
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
  });
});

describe("BulkEditDialog", () => {
  it("saves only the fields ticked", async () => {
    const updateConnections = vi.fn().mockResolvedValue(undefined);
    useConnectionsStore.setState({ updateConnections });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a", "b"]));
    expect(screen.getByTestId("bulk-edit-save")).toBeDisabled();

    fireEvent.click(screen.getByTestId("bulk-change-credential"));
    chooseSelectValue(screen.getByTestId("bulk-credential"), "c2");
    fireEvent.click(screen.getByTestId("bulk-change-port"));
    fireEvent.change(screen.getByTestId("bulk-port"), { target: { value: "2222" } });
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    await waitFor(() => expect(updateConnections).toHaveBeenCalledTimes(1));
    expect(updateConnections).toHaveBeenCalledWith(["a", "b"], { credential_id: "c2", port: 2222 });
    await waitFor(() => expect(useBulkEditStore.getState().ids).toBeNull());
  });

  it("refuses a port that is not one, and shows a refused save", async () => {
    const updateConnections = vi.fn().mockRejectedValue("db: Host is required");
    useConnectionsStore.setState({ updateConnections });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a"]));
    fireEvent.click(screen.getByTestId("bulk-change-port"));
    fireEvent.change(screen.getByTestId("bulk-port"), { target: { value: "99999" } });
    expect(screen.getByTestId("bulk-edit-save")).toBeDisabled();
    expect(screen.getByTestId("bulk-edit-problem")).toHaveTextContent(/65535/);
    fireEvent.change(screen.getByTestId("bulk-port"), { target: { value: "2200" } });
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(await screen.findByTestId("bulk-edit-error")).toHaveTextContent("db: Host is required");
    expect(useBulkEditStore.getState().ids).toEqual(["a"]);
  });
});
