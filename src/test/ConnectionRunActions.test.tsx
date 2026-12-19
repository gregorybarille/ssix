import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { FolderTree } from "@/components/connections/FolderTree";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { invoke } from "@/lib/tauri";
import { runOn, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useViewStore } from "@/store/useViewStore";
import type { AppSettings, Connection, Script } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const web: Connection = { id: "a", name: "web", host: "web", port: 22, type: "direct", credential_id: "c" };
const db: Connection = { id: "b", name: "db", host: "db", port: 22, type: "direct", credential_id: "c" };
const tunnel: Connection = {
  id: "f",
  name: "tunnel",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "c",
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
};
const scripts: Script[] = [
  { id: "s1", name: "uptime", body: "uptime\n", platform: "posix", interpreter: "sh -s" },
  { id: "s2", name: "disk", body: "df -h\n", platform: "posix", interpreter: "sh -s" },
];
const rowActions = { onEdit: vi.fn(), onDelete: vi.fn(), onClone: vi.fn(), onConnect: vi.fn() };

const menuOf = (name: string) => {
  // The row's name goes on with its kind ("tunnel, port forward").
  fireEvent.contextMenu(screen.getByRole("listitem", { name: (n) => n === name || n.startsWith(`${name}, `) }));
  return screen.getByRole("menu");
};
const item = (name: string) => screen.queryByRole("menuitem", { name });
/** A menu closes first and runs its item in a microtask. */
const choose = async (name: string) => {
  fireEvent.click(item(name)!);
  await act(() => Promise.resolve());
};

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "get_scripts" ? scripts : []));
  useViewStore.setState({ view: "connections", leaveGuards: [] });
  useScriptsStore.setState({
    scripts,
    run: null,
    running: false,
    panel: null,
    command: { body: "", platform: "posix" },
  });
  useConnectionsStore.setState({ connections: [web, db, tunnel] });
});

describe("a connection's menu", () => {
  it("offers one Run on a server, and none on a port forward", async () => {
    const onRun = vi.fn();
    render(
      <ConnectionList
        connections={[web, tunnel]}
        credentials={[]}
        {...rowActions}
        onRun={onRun}
      />,
    );
    const labels = within(menuOf("web"))
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);
    expect(labels.filter((label) => /run|paste/i.test(label ?? ""))).toEqual(["Run…"]);
    expect(item("Run…")).toHaveAttribute("data-testid", "run-command-a");
    await choose("Run…");
    expect(onRun).toHaveBeenCalledExactlyOnceWith(web);

    menuOf("tunnel");
    expect(item("Edit…")).not.toBeNull();
    expect(item("Run…")).toBeNull();
  });

  it("offers it in the folder tree too", async () => {
    const onRun = vi.fn();
    render(
      <FolderTree
        connections={[web]}
        credentials={[]}
        query=""
        {...rowActions}
        onRun={onRun}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /web/ }));
    await choose("Run…");
    expect(onRun).toHaveBeenCalledExactlyOnceWith(web);
  });
});

describe("the Run panel", () => {
  it("opens on the hosts asked for, without leaving the view", () => {
    const guard = vi.fn();
    useViewStore.setState({ leaveGuards: [guard] });
    act(() => runOn(db));
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["b"] });
    // Asked again on the same host: a new opening, so the last one's choices are not kept.
    const first = useScriptsStore.getState().panel!.opening;
    act(() => runOn(db));
    expect(useScriptsStore.getState().panel!.opening).not.toBe(first);
    act(() => runOn([web, db]));
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a", "b"] });
    expect(useViewStore.getState().view).toBe("connections");
    // A form with unsaved changes is beside it, not replaced by another view.
    expect(guard).not.toHaveBeenCalled();
  });
});

describe("the Connections view", () => {
  it("opens the Run panel on the row's connection, and stays", async () => {
    const noop = vi.fn();
    render(
      <ConnectionsView
        connections={[web, db]}
        credentials={[]}
        settings={{ connection_layout: "list" } as AppSettings}
        onLayoutChange={noop}
        onItemSizeChange={vi.fn()}
        onShowAddressesChange={vi.fn()}
        onSubmit={noop}
        onCloneSubmit={noop}
        onCreateCredential={noop}
        onDiscardCredential={noop}
        onDelete={noop}
        onConnect={noop}
      />,
    );
    menuOf("db");
    await choose("Run…");
    await waitFor(() => expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["b"] }));
    expect(useViewStore.getState().view).toBe("connections");
  });
});
