import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectionList } from "@/components/ConnectionList";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";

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

afterEach(() => {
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

  it("offers neither with nothing open", () => {
    list();
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Go to its terminal" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Disconnect…" })).toBeNull();
  });
});

describe("a row", () => {
  it("draws a kind unlike a tag, and ends with its buttons", () => {
    list();
    const row = screen.getByTestId("connection-row-c3");
    const kind = within(row).getByTestId("connection-kind");
    expect(kind).toHaveTextContent(/jump/i);
    expect(kind.className).not.toMatch(/border/);
    expect(row.lastElementChild?.querySelector("svg.lucide-chevron-right")).toBeNull();
  });
});
