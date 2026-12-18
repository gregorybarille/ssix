import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import type { Connection } from "@/types";
import { invoke } from "@/lib/tauri";
import { isOpen, refreshOpenElsewhere } from "@/services/disconnect";
import { openInNewWindow } from "@/services/windowMove";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

vi.mock("@/services/windowMove", async (original) => ({
  ...(await original<typeof import("@/services/windowMove")>()),
  openInNewWindow: vi.fn().mockResolvedValue(undefined),
}));

const web: Connection = { id: "c1", name: "web", host: "example.com", port: 22, type: "direct" };
const db: Connection = { id: "c2", name: "db", host: "db.example", port: 22, type: "direct" };
const jump: Connection = {
  id: "c3",
  name: "inner",
  host: "10.0.0.5",
  port: 22,
  type: "jump_shell",
  gateway_host: "gw.example",
  gateway_port: 22,
} as Connection;

const list = () =>
  render(
    <ConnectionList
      connections={[web, db, jump]}
      credentials={[]}
      onEdit={vi.fn()}
      onClone={vi.fn()}
      onDelete={vi.fn()}
      onConnect={vi.fn()}
    />,
  );

const openTerminalOf = (conn: Connection, ended = false) =>
  useTerminalsStore.setState({
    tabs: [
      { id: "t0", panes: [{ sessionId: "s0", connection: db, ended: true }] },
      { id: "t1", panes: [{ sessionId: "s1", connection: conn, ended }] },
    ] as never,
    activeTabId: "t0",
  });

afterEach(async () => {
  const { useConnectionsStore } = await import("@/store/useConnectionsStore");
  useConnectionsStore.setState({ connections: [] });
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
  useDialogsStore.getState().setConfirmTagAction(null);
});

describe("a connection with a terminal open", () => {
  it("marks its row, in its name too, and not the others", () => {
    openTerminalOf(web);
    list();
    expect(screen.getByTestId("connection-open-c1")).toBeInTheDocument();
    expect(screen.getByTestId("connection-row-c1")).toHaveAccessibleName("web, open in a terminal");
    // An ended shell is not open.
    expect(screen.queryByTestId("connection-open-c2")).toBeNull();
  });

  it("colors its row while a long command that ended in it has not been seen", () => {
    openTerminalOf(web);
    list();
    const row = screen.getByTestId("connection-row-c1");
    expect(row.style.backgroundColor).toBe("");
    act(() => useTerminalsStore.getState().noteCommandFinished("s1"));
    expect(row).toHaveAccessibleName("web, open in a terminal, command finished");
    expect(row.style.backgroundColor).toContain("--oc-green");
    expect(screen.getByTestId("connection-command-finished-c1")).toBeInTheDocument();
    // Picked, it shows that instead: the check stays.
    fireEvent.click(row, { ctrlKey: true });
    expect(row).toHaveAttribute("data-selected");
    expect(row.style.backgroundColor).toBe("");
    expect(screen.getByTestId("connection-command-finished-c1")).toBeInTheDocument();
    fireEvent.click(row, { ctrlKey: true });
    act(() => useTerminalsStore.getState().clearCommandFinished("t1"));
    expect(row.style.backgroundColor).toBe("");
  });

  it("goes to its terminal from the row menu", () => {
    const selectTabByIndex = vi.fn();
    const original = useTerminalsStore.getState().selectTabByIndex;
    openTerminalOf(web);
    useTerminalsStore.setState({ selectTabByIndex });
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Go to its terminal" }));
    return Promise.resolve().then(() => {
      expect(selectTabByIndex).toHaveBeenCalledWith(1);
      useTerminalsStore.setState({ selectTabByIndex: original });
    });
  });

  it("asks before disconnecting it, naming it", () => {
    openTerminalOf(web);
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect…" }));
    return Promise.resolve().then(() => {
      expect(useDialogsStore.getState().confirmTagAction).toMatchObject({
        kind: "disconnect",
        label: "web",
        connections: [web],
        row: true,
      });
    });
  });

  it("leaves both out with nothing open", () => {
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Go to its terminal" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Disconnect…" })).toBeNull();
  });

  it("can still be disconnected when its terminal is in another window", async () => {
    invokeMock.mockResolvedValueOnce(["c1"]);
    await refreshOpenElsewhere();
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    expect(screen.getByRole("menuitem", { name: "Disconnect…" })).toBeEnabled();
    // Its terminal is not here to go to.
    expect(screen.queryByRole("menuitem", { name: "Go to its terminal" })).toBeNull();
    // Closed there: known as this window takes the focus back.
    invokeMock.mockResolvedValueOnce([]);
    await refreshOpenElsewhere();
    expect(isOpen("c1")).toBe(false);
  });
});

describe("a row", () => {
  it("says its kind with its icon, not in words, and ends with its buttons", () => {
    list();
    const row = screen.getByTestId("connection-row-c3");
    expect(row.querySelector("[data-item-icon] svg.lucide-route")).not.toBeNull();
    expect(row).not.toHaveTextContent(/jump/i);
    // Its only chevron is the details' triangle, first, not a mark at its end.
    expect(row.querySelectorAll("svg.lucide-chevron-right")).toHaveLength(1);
    expect(row.firstElementChild).toHaveAttribute("aria-expanded", "false");
  });

  it("names its kind for a screen reader", () => {
    list();
    expect(screen.getByTestId("connection-row-c3")).toHaveAccessibleName(/^inner, jump host/);
  });
});

describe("where a row opens, this once", () => {
  it("leaves a split out until a terminal is open, and offers a new window always", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const original = useTerminalsStore.getState().connect;
    useTerminalsStore.setState({ connect });
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c2"));
    expect(screen.queryByRole("menuitem", { name: "Open in split" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in new window" }));
    await Promise.resolve();
    expect(openInNewWindow).toHaveBeenCalledWith(db);

    openTerminalOf(web);
    fireEvent.contextMenu(screen.getByTestId("connection-row-c2"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in split" }));
    await Promise.resolve();
    expect(connect).toHaveBeenCalledWith(db, { mode: "split_right" });
    useTerminalsStore.setState({ connect: original });
  });
});

describe("Open with a new login", () => {
  const item = (id: string) => {
    fireEvent.contextMenu(screen.getByTestId(`connection-row-${id}`));
    return screen.queryByRole("menuitem", { name: "Open with a new login" });
  };
  const initial = useSettingsStore.getState().settings;
  afterEach(() => useSettingsStore.setState({ settings: initial }));

  it("is there for a connection with a terminal open, whose login others would share", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const original = useTerminalsStore.getState().connect;
    useTerminalsStore.setState({ connect });
    openTerminalOf(web);
    list();
    expect(item("c2")).toBeNull();
    fireEvent.click(item("c1")!);
    await Promise.resolve();
    expect(connect).toHaveBeenCalledWith(web, { newLogin: true });
    useTerminalsStore.setState({ connect: original });
  });

  it("is not where every terminal has a login of its own", () => {
    const forwarding = { ...web, agent_forwarding: true };
    openTerminalOf(forwarding);
    const { unmount } = render(
      <ConnectionList connections={[forwarding]} credentials={[]} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} onConnect={vi.fn()} />,
    );
    expect(item("c1")).toBeNull();
    unmount();
    useSettingsStore.setState({ settings: { ...initial, share_logins: false } });
    openTerminalOf(web);
    list();
    expect(item("c1")).toBeNull();
  });
});

describe("Delete on a row", () => {
  it("asks to delete the focused row, not when a button of it has the key", () => {
    const onDelete = vi.fn();
    render(
      <ConnectionList connections={[web, db]} credentials={[]} onEdit={vi.fn()} onClone={vi.fn()} onDelete={onDelete} onConnect={vi.fn()} />,
    );
    const row = screen.getByTestId("connection-row-c1");
    fireEvent.keyDown(within(row).getByRole("button", { name: "More actions for web" }), { key: "Delete" });
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: "Delete" });
    expect(onDelete).toHaveBeenCalledWith("c1");
  });

  it("asks once for the rows picked when the focused row is one of them", async () => {
    const { useConnectionSelectionStore } = await import("@/store/useConnectionSelectionStore");
    const { useConnectionsStore } = await import("@/store/useConnectionsStore");
    useConnectionsStore.setState({ connections: [web, db] });
    const onDelete = vi.fn();
    render(
      <ConnectionList connections={[web, db]} credentials={[]} onEdit={vi.fn()} onClone={vi.fn()} onDelete={onDelete} onConnect={vi.fn()} />,
    );
    useConnectionSelectionStore.getState().set(["c1", "c2"]);
    fireEvent.keyDown(screen.getByTestId("connection-row-c2"), { key: "Delete" });
    expect(onDelete).not.toHaveBeenCalled();
    expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "delete", selection: true });
    expect(useDialogsStore.getState().confirmTagAction?.connections).toHaveLength(2);
    useConnectionSelectionStore.getState().clear();
  });
});

describe("a connection's color", () => {
  it("tints the row's icon, not its border", () => {
    render(
      <ConnectionList
        connections={[{ ...web, color: "red" }, db]}
        credentials={[]}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
        onConnect={vi.fn()}
      />,
    );
    const colored = screen.getByTestId("connection-row-c1");
    expect(colored).toHaveAttribute("data-color", "red");
    expect(colored.style.borderLeft).toBe("");
    const icon = (id: string) => screen.getByTestId(`connection-row-${id}`).querySelector<HTMLElement>("[data-item-icon]")!;
    expect(icon("c1").style.color).toContain("--oc-red");
    expect(icon("c2").style.color).toBe("");
  });

  it("leaves Connect neutral, as the row's other buttons are", () => {
    list();
    const connect = within(screen.getByTestId("connection-row-c1")).getByRole("button", { name: /^Connect/ });
    expect(connect.className).not.toMatch(/green/);
  });
});

describe("a port forward's row menu", () => {
  const tunnel = {
    id: "t1",
    name: "tunnel",
    host: "",
    port: 22,
    type: "port_forward",
    gateway_host: "gw",
    gateway_port: 22,
    local_port: 8080,
    destination_host: "x",
    destination_port: 80,
  } as Connection;

  it("connects it, and leaves Connect out while it runs", async () => {
    const onConnect = vi.fn();
    render(<ConnectionList connections={[tunnel]} credentials={[]} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} onConnect={onConnect} />);
    fireEvent.contextMenu(screen.getByTestId("connection-row-t1"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    await act(() => Promise.resolve());
    expect(onConnect).toHaveBeenCalledWith(tunnel);

    act(() => usePortForwardsStore.setState({ sessions: [{ sessionId: "s", connectionName: "tunnel", connection: tunnel }] as never }));
    fireEvent.contextMenu(screen.getByTestId("connection-row-t1"));
    expect(screen.queryByRole("menuitem", { name: "Connect" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Disconnect…" })).toBeEnabled();
    act(() => usePortForwardsStore.setState({ sessions: [] }));
  });
});
