import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionList } from "@/components/ConnectionList";
import { FolderTree } from "@/components/FolderTree";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { ScriptsView } from "@/components/views/ScriptsView";
import { invoke } from "@/lib/tauri";
import { runScriptOn, useScriptsStore } from "@/store/useScriptsStore";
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
  fireEvent.contextMenu(screen.getByRole("listitem", { name }));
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
  useScriptsStore.setState({ scripts, run: null, running: false, hostAsked: null });
  useSnippetsStore.setState({ paletteOpen: false });
  useConnectionsStore.setState({ connections: [web, db, tunnel] });
});

describe("a connection's menu", () => {
  it("offers a script and a snippet on a server, and neither on a port forward", async () => {
    const onRunScript = vi.fn();
    const onPasteSnippet = vi.fn();
    render(
      <ConnectionList
        connections={[web, tunnel]}
        credentials={[]}
        {...rowActions}
        onRunScript={onRunScript}
        onPasteSnippet={onPasteSnippet}
      />,
    );
    menuOf("web");
    await choose("Run a script…");
    expect(onRunScript).toHaveBeenCalledExactlyOnceWith(web);
    menuOf("web");
    await choose("Paste a snippet…");
    expect(onPasteSnippet).toHaveBeenCalledExactlyOnceWith(web);

    menuOf("tunnel");
    expect(item("Edit")).not.toBeNull();
    expect(item("Run a script…")).toBeNull();
    expect(item("Paste a snippet…")).toBeNull();
  });

  it("offers both in the folder tree too", () => {
    render(
      <FolderTree
        connections={[web]}
        credentials={[]}
        query=""
        {...rowActions}
        onRunScript={vi.fn()}
        onPasteSnippet={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /web/ }));
    expect(item("Run a script…")).not.toBeNull();
    expect(item("Paste a snippet…")).not.toBeNull();
  });
});

describe("Run a script… on a connection", () => {
  it("shows the Scripts view with that connection picked, whichever script is then chosen", async () => {
    act(() => runScriptOn(db));
    expect(useViewStore.getState().view).toBe("scripts");
    // StrictMode, as the app in development: its extra unmount must not forget the host.
    const view = render(
      <StrictMode>
        <ScriptsView />
      </StrictMode>,
    );
    const picked = () =>
      screen
        .getAllByTestId("script-host")
        .filter((host) => host.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") === "true")
        .map((host) => host.dataset.name);
    expect(picked()).toEqual(["db"]);
    expect(screen.getByTestId("script-run")).toHaveTextContent("Run on 1 host");

    // Looking through the scripts keeps the host.
    fireEvent.click(screen.getAllByTestId("script-row-select")[1]);
    expect(screen.getByRole("heading", { name: "disk" })).toBeInTheDocument();
    expect(picked()).toEqual(["db"]);

    // Another view forgets it: the next visit starts from the last run again.
    view.unmount();
    act(() => useViewStore.getState().setView("connections"));
    expect(useScriptsStore.getState().hostAsked).toBeNull();
    act(() => useViewStore.getState().setView("scripts"));
    render(<ScriptsView />);
    expect(picked()).toEqual([]);
  });

  it("waits for a form with unsaved changes before it changes the view", () => {
    const guard = vi.fn();
    useViewStore.setState({ leaveGuard: guard });
    act(() => runScriptOn(db));
    expect(useViewStore.getState().view).toBe("connections");
    expect(useScriptsStore.getState().hostAsked).toBeNull();
    act(() => guard.mock.calls[0][0]());
    expect(useViewStore.getState().view).toBe("scripts");
    expect(useScriptsStore.getState().hostAsked).toBe("b");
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
        onSubmit={noop}
        onCloneSubmit={noop}
        onCreateCredential={noop}
        onDiscardCredential={noop}
        onDelete={noop}
        onConnect={onConnect}
        onConnectAllInTag={noop}
        onScpAllInTag={noop}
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
    await choose("Run a script…");
    await waitFor(() => expect(useViewStore.getState().view).toBe("scripts"));
    expect(useViewStore.getState().view).toBe("scripts");
    expect(useScriptsStore.getState().hostAsked).toBe("a");
  });
});
