import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { FolderTree } from "@/components/connections/FolderTree";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { invoke } from "@/lib/tauri";
import { runCommandOn, runScriptOn, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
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
  useViewStore.setState({ view: "connections", leaveGuard: null });
  useScriptsStore.setState({
    scripts,
    run: null,
    running: false,
    panel: null,
    command: { body: "", platform: "posix" },
  });
  useSnippetsStore.setState({ paletteOpen: false });
  useConnectionsStore.setState({ connections: [web, db, tunnel] });
});

describe("a connection's menu", () => {
  it("offers a command, a script and a snippet on a server, and none on a port forward", async () => {
    const onRunCommand = vi.fn();
    const onRunScript = vi.fn();
    const onPasteSnippet = vi.fn();
    render(
      <ConnectionList
        connections={[web, tunnel]}
        credentials={[]}
        {...rowActions}
        onRunCommand={onRunCommand}
        onRunScript={onRunScript}
        onPasteSnippet={onPasteSnippet}
      />,
    );
    const labels = within(menuOf("web"))
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);
    expect(labels.indexOf("Run a command…")).toBe(labels.indexOf("Run a snippet…") - 1);
    expect(item("Run a command…")).toHaveAttribute("data-testid", "run-command-a");
    await choose("Run a command…");
    expect(onRunCommand).toHaveBeenCalledExactlyOnceWith(web);
    expect(onRunScript).not.toHaveBeenCalled();
    menuOf("web");
    await choose("Run a snippet…");
    expect(onRunScript).toHaveBeenCalledExactlyOnceWith(web);
    menuOf("web");
    await choose("Paste a snippet…");
    expect(onPasteSnippet).toHaveBeenCalledExactlyOnceWith(web);

    menuOf("tunnel");
    expect(item("Edit…")).not.toBeNull();
    expect(item("Run a command…")).toBeNull();
    expect(item("Run a snippet…")).toBeNull();
    expect(item("Paste a snippet…")).toBeNull();
  });

  it("offers them in the folder tree too", async () => {
    const onRunCommand = vi.fn();
    render(
      <FolderTree
        connections={[web]}
        credentials={[]}
        query=""
        {...rowActions}
        onRunCommand={onRunCommand}
        onRunScript={vi.fn()}
        onPasteSnippet={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /web/ }));
    expect(item("Run a snippet…")).not.toBeNull();
    expect(item("Paste a snippet…")).not.toBeNull();
    await choose("Run a command…");
    expect(onRunCommand).toHaveBeenCalledExactlyOnceWith(web);
  });
});

describe("the Run panel", () => {
  it("opens on the hosts asked for, without leaving the view", () => {
    const guard = vi.fn();
    useViewStore.setState({ leaveGuard: guard });
    act(() => runCommandOn(db));
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["b"] });
    // Asked again on the same host: a new opening, so the last one's choices are not kept.
    const first = useScriptsStore.getState().panel!.opening;
    act(() => runCommandOn(db));
    expect(useScriptsStore.getState().panel!.opening).not.toBe(first);
    act(() => runScriptOn([web, db]));
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a", "b"], saved: true });
    expect(useViewStore.getState().view).toBe("connections");
    // A form with unsaved changes is beside it, not replaced by another view.
    expect(guard).not.toHaveBeenCalled();
  });
});

describe("the Connections view", () => {
  it("runs a script on the row's connection, and opens a terminal with the snippet list for a paste", async () => {
    const onConnect = vi.fn();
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
        onConnect={onConnect}
      />,
    );
    // A tab of its own, whatever the default way to open: in a split the list
    // would paste into the pane beside the new one.
    const connect = vi.fn().mockResolvedValue(undefined);
    const realConnect = useTerminalsStore.getState().connect;
    useTerminalsStore.setState({ connect });
    menuOf("db");
    await choose("Paste a snippet…");
    useTerminalsStore.setState({ connect: realConnect });
    expect(connect).toHaveBeenCalledExactlyOnceWith(db, { mode: "tab" });
    expect(onConnect).not.toHaveBeenCalled();
    expect(useSnippetsStore.getState().paletteOpen).toBe(true);

    menuOf("web");
    await choose("Run a snippet…");
    await waitFor(() => expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a"], saved: true }));

    menuOf("db");
    await choose("Run a command…");
    await waitFor(() => expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["b"] }));
    expect(useViewStore.getState().view).toBe("connections");
  });
});
