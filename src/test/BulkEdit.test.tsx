import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BulkEditDialog, SelectionBar, useBulkEditStore } from "@/components/connections/BulkEditDialog";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useViewStore } from "@/store/useViewStore";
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
      "Transfer files…",
      "Open as a broadcast group…",
      "Run…",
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
    // Save stays enabled: with nothing ticked it says why, and sends nothing.
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(screen.getByTestId("bulk-edit-problem")).toHaveTextContent("Tick a field to change.");
    expect(updateConnections).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("bulk-change-credential"));
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(screen.getByTestId("bulk-credential-error")).toHaveTextContent("Pick the credential.");
    expect(updateConnections).not.toHaveBeenCalled();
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
    // Under the port, tied to it; Save stays enabled and refuses.
    expect(screen.getByTestId("bulk-port-error")).toHaveTextContent(/65535/);
    expect(screen.getByTestId("bulk-port")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("bulk-port")).toHaveAttribute("aria-describedby", "bulk-port-error");
    expect(screen.queryByTestId("bulk-edit-problem")).toBeNull();
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(updateConnections).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("bulk-port"), { target: { value: "2200" } });
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(await screen.findByTestId("bulk-edit-error")).toHaveTextContent("db: Host is required");
    expect(useBulkEditStore.getState().ids).toEqual(["a"]);
  });

  it("shows a folder refused under the folder field, and sends nothing", () => {
    const updateConnections = vi.fn();
    useConnectionsStore.setState({ updateConnections });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a"]));
    fireEvent.click(screen.getByTestId("bulk-change-folder"));
    fireEvent.change(screen.getByTestId("connection-form-folder"), { target: { value: "a/../b" } });
    expect(screen.getByTestId("connection-form-folder-error")).toHaveTextContent("A folder cannot be named . or ..");
    expect(screen.queryByTestId("bulk-edit-problem")).toBeNull();
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(updateConnections).not.toHaveBeenCalled();
  });

  const addTag = (tag: string) => {
    const input = screen.getByTestId("bulk-field-addTags").querySelector("input:not([type])")!;
    fireEvent.change(input, { target: { value: tag } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("refuses a tag too long under the field, before anything is sent", () => {
    const updateConnections = vi.fn();
    useConnectionsStore.setState({ updateConnections });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a", "b"]));
    fireEvent.click(screen.getByTestId("bulk-change-addTags"));
    addTag("x".repeat(70));
    expect(screen.getByTestId("bulk-edit-save")).toBeEnabled();
    expect(screen.getByTestId("bulk-field-addTags")).toHaveTextContent(/64 characters or fewer/);
    fireEvent.click(screen.getByTestId("bulk-edit-save"));
    expect(updateConnections).not.toHaveBeenCalled();
  });

  it("names a connection the added tags would take past 64, and counts what is removed", () => {
    const tags = Array.from({ length: 63 }, (_, i) => `t${i}`);
    useConnectionsStore.setState({ connections: [{ ...conns[0], tags }, conns[1]] });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a", "b"]));
    fireEvent.click(screen.getByTestId("bulk-change-addTags"));
    addTag("new1");
    expect(screen.queryByTestId("bulk-tags-error")).toBeNull();
    addTag("new2");
    expect(screen.getByTestId("bulk-field-addTags")).toHaveTextContent("web: A connection can have at most 64 tags");
    // One it already has, in other case, adds nothing.
    fireEvent.click(screen.getByTestId("bulk-change-removeTags"));
    const remove = screen.getByTestId("bulk-field-removeTags").querySelector("input:not([type])")!;
    fireEvent.change(remove, { target: { value: "T0" } });
    fireEvent.keyDown(remove, { key: "Enter" });
    expect(screen.queryByTestId("bulk-tags-error")).toBeNull();
  });

  it("asks before Cancel or Escape drops what was ticked, and not when nothing was", async () => {
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a", "b"]));
    fireEvent.keyDown(screen.getByTestId("bulk-edit-dialog"), { key: "Escape" });
    expect(useBulkEditStore.getState().ids).toBeNull();

    act(() => useBulkEditStore.getState().open(["a", "b"]));
    fireEvent.click(screen.getByTestId("bulk-change-port"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("bulk-edit-discard");
    expect(useBulkEditStore.getState().ids).toEqual(["a", "b"]);
    fireEvent.click(screen.getByTestId("bulk-edit-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("bulk-edit-discard")).toBeNull());
    expect(useBulkEditStore.getState().ids).toEqual(["a", "b"]);

    fireEvent.keyDown(screen.getByTestId("bulk-edit-dialog"), { key: "Escape" });
    fireEvent.click(await screen.findByTestId("bulk-edit-discard-confirm"));
    await waitFor(() => expect(useBulkEditStore.getState().ids).toBeNull());
  });

  it("asks before a change of view drops what was ticked", async () => {
    useViewStore.setState({ view: "connections", leaveGuards: [] });
    render(<BulkEditDialog />);
    act(() => useBulkEditStore.getState().open(["a", "b"]));
    fireEvent.click(screen.getByTestId("bulk-change-port"));
    act(() => useViewStore.getState().setView("credentials"));
    expect(useViewStore.getState().view).toBe("connections");
    fireEvent.click(await screen.findByTestId("bulk-edit-discard-confirm"));
    await waitFor(() => expect(useViewStore.getState().view).toBe("credentials"));
    expect(useBulkEditStore.getState().ids).toBeNull();
  });
});
