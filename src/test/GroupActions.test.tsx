import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { GROUP_ACTIONS, groupMenuItems, runGroupAction } from "@/services/groupActions";
import { connectionsInFolder } from "@/lib/folders";
import { useBulkEditStore } from "@/store/useBulkEditStore";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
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
  useConnectionSelectionStore.getState().clear();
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

  it("greys out what needs a shell when the group holds only port forwards, but they can connect", () => {
    const state = () =>
      Object.fromEntries(
        groupMenuItems([forward], vi.fn(), { testPrefix: "x" }).flatMap((item) =>
          "label" in item ? [[item.label, !!item.disabled]] : [],
        ),
      );
    expect(state()["Connect…"]).toBe(false);
    expect(state()["Transfer files…"]).toBe(true);
    expect(state()["Disconnect…"]).toBe(true);
    expect(state()["Delete connections…"]).toBe(false);
    // Running already: nothing to connect.
    usePortForwardsStore.setState({ sessions: [{ sessionId: "s", connectionName: "fwd", connection: forward }] as never });
    expect(state()["Connect…"]).toBe(true);
    expect(state()["Disconnect…"]).toBe(false);
    usePortForwardsStore.setState({ sessions: [] });
  });

  it("offers Disconnect only while one of them is open, and a broadcast only to two hosts", () => {
    const disabled = (label: string, group = conns) => {
      const item = groupMenuItems(group, vi.fn(), { testPrefix: "x" }).find((i) => "label" in i && i.label === label);
      return !!(item && "disabled" in item && item.disabled);
    };
    expect(disabled("Disconnect…")).toBe(true);
    usePortForwardsStore.setState({ sessions: [{ sessionId: "s", connectionName: "fwd", connection: forward }] as never });
    expect(disabled("Disconnect…")).toBe(true);
    expect(disabled("Disconnect…", [...conns, forward])).toBe(false);
    usePortForwardsStore.setState({ sessions: [] });
    expect(disabled("Open as a broadcast group…")).toBe(false);
    expect(disabled("Open as a broadcast group…", [conns[0], forward])).toBe(true);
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

describe("the rows picked", () => {
  const picked = () => [...useConnectionSelectionStore.getState().selected];
  const row = (id: string) => screen.getByTestId(`connection-row-${id}`);
  const show = () =>
    render(<ConnectionList connections={conns} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);

  it("have one menu when a right-click lands on one of them", async () => {
    show();
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    fireEvent.contextMenu(row("b"));
    expect(screen.getByRole("menu", { name: "Actions for the selected connections" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("selection-menu-delete"));
    await waitFor(() =>
      expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "delete", connections: conns.slice(0, 2) }),
    );
  });

  it("become the row right-clicked when it is not one of them, with that row's menu", () => {
    show();
    act(() => useConnectionSelectionStore.getState().set(["a", "b"]));
    fireEvent.contextMenu(row("c"));
    expect(picked()).toEqual(["c"]);
    expect(screen.getByRole("menu", { name: "Actions for host-c" })).toBeInTheDocument();
  });

  it("are all connected, after asking, by play or Enter on one of them, and not by another row's", () => {
    const onConnect = vi.fn();
    useConnectionsStore.setState({ connections: [...conns, forward] });
    render(
      <ConnectionList connections={[...conns, forward]} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} onConnect={onConnect} />,
    );
    const asked = () => useDialogsStore.getState().confirmTagAction;
    act(() => useConnectionSelectionStore.getState().set(["a", "b", "f"]));
    const all = { kind: "connect", selection: true, connections: [conns[0], conns[1], forward] };

    const play = screen.getByTestId("connect-button-a");
    expect(play).toHaveAccessibleName("Connect to the selected connections…");
    fireEvent.click(play);
    expect(asked()).toMatchObject(all);
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    fireEvent.keyDown(row("b"), { key: "Enter" });
    expect(asked()).toMatchObject(all);
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    expect(onConnect).not.toHaveBeenCalled();

    // A port forward picked with them connects them all too.
    fireEvent.click(screen.getByTestId("connect-button-f"));
    expect(asked()).toMatchObject(all);
    act(() => useDialogsStore.getState().setConfirmTagAction(null));

    // A row outside the selection opens alone.
    fireEvent.click(screen.getByTestId("connect-button-c"));
    expect(onConnect.mock.calls.map(([c]) => c.id)).toEqual(["c"]);
    expect(asked()).toBeNull();
  });

  it("are all of them with Ctrl or Cmd+A on a row", () => {
    show();
    fireEvent.keyDown(row("b"), { key: "a", metaKey: true });
    expect(picked()).toEqual(["a", "b", "c"]);
  });
});
