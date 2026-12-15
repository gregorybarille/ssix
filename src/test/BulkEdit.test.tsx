import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BulkEditDialog, SelectionBar, useBulkEditStore } from "@/components/connections/BulkEditDialog";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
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

  it("Ctrl or Cmd picks a row instead of connecting, and a plain click still connects", () => {
    const onConnect = renderList();
    fireEvent.click(row("a"), { ctrlKey: true, detail: 1 });
    fireEvent.click(row("c"), { metaKey: true, detail: 1 });
    expect(onConnect).not.toHaveBeenCalled();
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["a", "c"]);
    expect(row("a")).toHaveAttribute("data-selected", "true");
    expect(row("a")).toHaveAccessibleName(/selected/);
    fireEvent.click(row("b"), { detail: 1 });
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("Shift picks the range from the last row picked, and Escape lets go", () => {
    renderList();
    fireEvent.click(row("a"), { ctrlKey: true, detail: 1 });
    fireEvent.click(row("c"), { shiftKey: true, detail: 1 });
    expect(useConnectionSelectionStore.getState().selected).toEqual(new Set(["a", "b", "c"]));
    fireEvent.keyDown(row("b"), { key: "Escape" });
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
  });

  it("the bar offers Connect, Disconnect and Delete for the rows picked", () => {
    const onAction = vi.fn();
    render(<SelectionBar onAction={onAction} />);
    act(() => useConnectionSelectionStore.getState().set(["a"]));
    for (const action of ["connect", "disconnect", "delete"]) {
      fireEvent.click(screen.getByTestId(`selection-${action}`));
    }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(["connect", "disconnect", "delete"]);
  });

  it("the bar counts the rows picked and opens the edit panel for them", () => {
    render(
      <>
        <SelectionBar onAction={vi.fn()} />
        <BulkEditDialog />
      </>,
    );
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    expect(screen.getByTestId("connection-selection-bar")).toHaveTextContent("2 selected");
    fireEvent.click(screen.getByTestId("selection-edit"));
    expect(screen.getByTestId("bulk-edit-dialog")).toHaveTextContent("Edit 2 connections");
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
