import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionBar } from "@/components/connections/BulkEditDialog";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { TagGroupGrid } from "@/components/connections/TagGroupGrid";
import { GROUP_ACTIONS, groupMenuItems, runGroupAction } from "@/services/groupActions";
import { connectionsInFolder } from "@/lib/folders";
import { useBulkEditStore } from "@/store/useBulkEditStore";
import { escapeSelection, selectionClick, useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const shell = (id: string, tags: string[] = [], folder?: string) =>
  ({ id, name: `host-${id}`, host: `${id}.example`, port: 22, type: "direct", tags, folder }) as Connection;
const forward = {
  id: "f",
  name: "fwd",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
} as Connection;
const conns = [shell("a", ["prod"], "eu"), shell("b", ["prod"], "eu/paris"), shell("c", [], "us")];

beforeEach(() => {
  useConnectionsStore.setState({ connections: conns, error: null, isLoading: false });
});
afterEach(() => {
  useConnectionSelectionStore.getState().setSelecting(false);
  useDialogsStore.getState().setConfirmTagAction(null);
  useBulkEditStore.getState().close();
});

describe("the one list of group actions", () => {
  it("names every action once, in one order, for the tag, folder and selection menus", () => {
    const items = groupMenuItems(conns, vi.fn(), { testPrefix: "x", color: { enabled: true } });
    const labels = items.flatMap((item) => ("label" in item ? [item.label] : []));
    expect(labels).toEqual(GROUP_ACTIONS.map((def) => def.label));
    // Without color, a folder's or a selection's menu has no Color….
    const plain = groupMenuItems(conns, vi.fn(), { testPrefix: "x" });
    expect(plain.some((item) => "label" in item && item.label === "Color…")).toBe(false);
  });

  it("greys out what needs a shell when the group holds only port forwards", () => {
    const items = groupMenuItems([forward], vi.fn(), { testPrefix: "x" });
    const state = Object.fromEntries(
      items.flatMap((item) => ("label" in item ? [[item.label, !!item.disabled]] : [])),
    );
    expect(state["Connect…"]).toBe(true);
    expect(state["Disconnect…"]).toBe(false);
    expect(state["Delete connections…"]).toBe(false);
  });

  it("asks before acting on hosts, saying which group, and edits without asking", () => {
    runGroupAction("connect", { label: "eu", connections: conns.slice(0, 2), folder: true });
    expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "connect", label: "eu", folder: true });
    runGroupAction("edit", { label: "", connections: conns.slice(0, 2), selection: true });
    expect(useBulkEditStore.getState().ids).toEqual(["a", "b"]);
  });

  it("finds a folder's connections, subfolders included, and those in no folder", () => {
    expect(connectionsInFolder(conns, "eu").map((c) => c.id)).toEqual(["a", "b"]);
    expect(connectionsInFolder([...conns, shell("d")], "").map((c) => c.id)).toEqual(["d"]);
  });
});

describe("Select mode", () => {
  it("makes a plain click pick, shows tick boxes, and Escape leaves it", () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList connections={conns} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} onConnect={onConnect} />,
    );
    expect(screen.queryByTestId("connection-select-a")).toBeNull();
    act(() => useConnectionSelectionStore.getState().setSelecting(true));
    expect(screen.getByTestId("connection-select-a")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("connection-row-a"), { detail: 1 });
    expect(onConnect).not.toHaveBeenCalled();
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["a"]);
    // The first Escape lets go of the picks, the second ends the mode.
    act(() => void escapeSelection());
    expect(useConnectionSelectionStore.getState()).toMatchObject({ selecting: true });
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
    act(() => void escapeSelection());
    expect(useConnectionSelectionStore.getState().selecting).toBe(false);
    expect(selectionClick({ ctrlKey: false, metaKey: false, shiftKey: false }, "a", ["a"])).toBe(false);
  });

  it("shows the bar with nothing picked yet, its actions greyed out, and Done", () => {
    render(<SelectionBar onAction={vi.fn()} />);
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
    act(() => useConnectionSelectionStore.getState().setSelecting(true));
    expect(screen.getByTestId("connection-selection-bar")).toHaveTextContent("Click connections to select them");
    expect(screen.getByTestId("selection-connect")).toBeDisabled();
    fireEvent.click(screen.getByTestId("selection-done"));
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
  });

  it("picks with Enter in Select mode, rather than connecting", () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList connections={conns} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} onConnect={onConnect} />,
    );
    act(() => useConnectionSelectionStore.getState().setSelecting(true));
    const row = screen.getByTestId("connection-row-b");
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onConnect).not.toHaveBeenCalled();
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["b"]);
  });

  it("offers the rest of the actions under the bar's More…", async () => {
    const onAction = vi.fn();
    render(<SelectionBar onAction={onAction} />);
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    fireEvent.click(screen.getByTestId("selection-more"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open as a broadcast group…",
      "Transfer files…",
      "Run a command…",
      "Run a script…",
      "Copy SSH commands",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Run a command…" }));
    await act(() => Promise.resolve());
    expect(onAction).toHaveBeenCalledWith("command");
  });
});

describe("picking tags", () => {
  it("picks a tag's connections with Ctrl-click on its tile, and lets go of them again", () => {
    render(<TagGroupGrid connections={conns} onConnectAll={vi.fn()} onScpAll={vi.fn()} />);
    const tile = screen.getByTestId("tag-group-prod");
    fireEvent.click(tile);
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
    fireEvent.click(tile, { ctrlKey: true });
    expect([...useConnectionSelectionStore.getState().selected].sort()).toEqual(["a", "b"]);
    expect(tile).toHaveAttribute("data-selected", "true");
    expect(tile).toHaveAccessibleName(/selected/);
    fireEvent.click(tile, { ctrlKey: true });
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
  });

  it("lets go of a tag without letting go of another picked tag that shares its hosts", () => {
    const both = [shell("a", ["prod", "db"]), shell("b", ["prod"]), shell("c", ["db"])];
    render(<TagGroupGrid connections={both} onConnectAll={vi.fn()} onScpAll={vi.fn()} />);
    fireEvent.click(screen.getByTestId("tag-group-prod"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("tag-group-db"), { ctrlKey: true });
    expect([...useConnectionSelectionStore.getState().selected].sort()).toEqual(["a", "b", "c"]);
    fireEvent.click(screen.getByTestId("tag-group-db"), { ctrlKey: true });
    // a stays with prod, which is still picked whole.
    expect([...useConnectionSelectionStore.getState().selected].sort()).toEqual(["a", "b"]);
    expect(screen.getByTestId("tag-group-prod")).toHaveAttribute("data-selected", "true");
    useConnectionSelectionStore.getState().clear();
  });

  it("lets go of a tag whose hosts lie in other tags it picked, or in a tag just like it", () => {
    const hosts = [shell("a", ["all", "db", "same"]), shell("b", ["all", "web", "same"])];
    render(<TagGroupGrid connections={hosts} onConnectAll={vi.fn()} onScpAll={vi.fn()} />);
    const picked = () => [...useConnectionSelectionStore.getState().selected].sort();
    // all{a,b} picks db{a}, web{b} and same{a,b} with it; its tile still un-picks.
    fireEvent.click(screen.getByTestId("tag-group-all"), { ctrlKey: true });
    expect(picked()).toEqual(["a", "b"]);
    fireEvent.click(screen.getByTestId("tag-group-all"), { ctrlKey: true });
    expect(picked()).toEqual([]);
    // Tags picked that would keep all of db{a} do not stop its tile un-picking it.
    fireEvent.click(screen.getByTestId("tag-group-web"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("tag-group-db"), { ctrlKey: true });
    expect(picked()).toEqual(["a", "b"]);
    fireEvent.click(screen.getByTestId("tag-group-db"), { ctrlKey: true });
    expect(picked()).toEqual(["b"]);
    useConnectionSelectionStore.getState().clear();
  });
});
