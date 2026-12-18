import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { ConnectionList } from "@/components/connections/ConnectionList";
import type { Connection, Credential } from "@/types";

const cred: Credential = {
  id: "p1",
  name: "Prod",
  username: "alice",
  type: "password",
  password: "x",
};

const direct: Connection = {
  id: "c1",
  name: "web",
  host: "example.com",
  port: 22,
  type: "direct",
  credential_id: cred.id,
};

const tunnel: Connection = {
  id: "c2",
  name: "fwd",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw.example",
  gateway_port: 22,
  gateway_credential_id: cred.id,
  local_port: 5432,
  destination_host: "db.internal",
  destination_port: 5432,
};

describe("ConnectionList right-click context menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom doesn't ship a clipboard implementation by default.
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("opens a menu with Connect / Edit / Clone / Copy / Delete on right-click", () => {
    const onConnect = vi.fn();
    const onEdit = vi.fn();
    const onClone = vi.fn();
    const onDelete = vi.fn();
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onConnect={onConnect}
        onEdit={onEdit}
        onClone={onClone}
        onDelete={onDelete}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    // As its play button, first.
    expect(screen.getAllByRole("menuitem")[0]).toHaveTextContent(/^Connect$/);
    expect(screen.getByRole("menuitem", { name: /edit/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /clone/i })).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /copy ssh command/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /delete/i })).toBeInTheDocument();
  });

  it("connects from its menu's Connect, as from its play button", async () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList connections={[direct]} credentials={[cred]} onConnect={onConnect} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    fireEvent.click(screen.getByTestId("row-menu-connect-c1"));
    await waitFor(() => expect(onConnect).toHaveBeenCalledExactlyOnceWith(direct));
  });

  it("connects only its row from ⋯ on one of several picked, as the rest of that menu", async () => {
    const onConnect = vi.fn();
    const other = { ...direct, id: "c3", name: "api" };
    render(
      <ConnectionList connections={[direct, other]} credentials={[cred]} onConnect={onConnect} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} />,
    );
    act(() => useConnectionSelectionStore.getState().set(["c1", "c3"]));
    fireEvent.click(screen.getByRole("button", { name: "More actions for web" }), { detail: 0 });
    fireEvent.click(screen.getByTestId("row-menu-connect-c1"));
    await waitFor(() => expect(onConnect).toHaveBeenCalledExactlyOnceWith(direct));
    expect(useDialogsStore.getState().confirmTagAction).toBeNull();
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["c1"]);
    act(() => useConnectionSelectionStore.getState().clear());
  });

  it("leaves the picks of other rows alone when it connects an unpicked row", async () => {
    const onConnect = vi.fn();
    const api = { ...direct, id: "c3", name: "api" };
    const db = { ...direct, id: "c4", name: "db" };
    render(
      <ConnectionList connections={[direct, api, db]} credentials={[cred]} onConnect={onConnect} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} />,
    );
    act(() => useConnectionSelectionStore.getState().set(["c3", "c4"]));
    fireEvent.click(screen.getByRole("button", { name: "More actions for web" }), { detail: 0 });
    fireEvent.click(screen.getByTestId("row-menu-connect-c1"));
    await waitFor(() => expect(onConnect).toHaveBeenCalledExactlyOnceWith(direct));
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["c3", "c4"]);
    act(() => useConnectionSelectionStore.getState().clear());
  });

  it("leaves Connect out without a way to connect", () => {
    render(<ConnectionList connections={[direct]} credentials={[cred]} onEdit={vi.fn()} onClone={vi.fn()} onDelete={vi.fn()} />);
    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(screen.queryByRole("menuitem", { name: "Connect" })).toBeNull();
  });

  it("hides Transfer files for port_forward connections", () => {
    render(
      <ConnectionList
        connections={[tunnel]}
        credentials={[cred]}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
        onConnect={vi.fn()}
        onScp={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(
      screen.queryByRole("menuitem", { name: /transfer files/i }),
    ).not.toBeInTheDocument();
  });

  it("invokes onClone when Clone is selected", async () => {
    const onClone = vi.fn();
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onEdit={vi.fn()}
        onClone={onClone}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    fireEvent.click(screen.getByRole("menuitem", { name: /clone/i }));
    await waitFor(() => expect(onClone).toHaveBeenCalledWith(direct));
  });

  it("Copy SSH command writes the built command to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    fireEvent.click(screen.getByRole("menuitem", { name: /copy ssh command/i }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("ssh alice@example.com"),
    );
  });

  it("Delete is rendered with the destructive class", () => {
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(screen.getByRole("menuitem", { name: /delete/i })).toHaveClass(
      "text-destructive",
    );
  });

  it("opens via Shift+F10 on a focused row (keyboard a11y, WCAG 2.1.1)", async () => {
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onConnect={vi.fn()}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const row = screen.getByRole("listitem");
    row.focus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Edit…" })).toBeInTheDocument();
  });

  it("opens via the dedicated ContextMenu key on a focused row", async () => {
    render(
      <ConnectionList
        connections={[direct]}
        credentials={[cred]}
        onConnect={vi.fn()}
        onEdit={vi.fn()}
        onClone={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const row = screen.getByRole("listitem");
    row.focus();
    fireEvent.keyDown(row, { key: "ContextMenu" });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });
});
