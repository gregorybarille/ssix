import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { chooseRowAction, openRowMenu } from "./rowMenu";
import { Connection, Credential } from "@/types";

const mockConnections: Connection[] = [
  { id: "1", name: "prod-server", host: "192.168.1.1", port: 22, type: "direct" },
  {
    id: "2",
    name: "jump-dev",
    host: "internal.dev",
    port: 22,
    type: "jump_shell",
    gateway_host: "gateway.dev",
    gateway_port: 22,
    gateway_credential_id: "gw-cred",
    destination_host: "internal.dev",
    destination_port: 22,
  },
  {
    id: "3",
    name: "api-tunnel",
    host: "api.internal",
    port: 80,
    type: "port_forward",
    gateway_host: "gateway.dev",
    gateway_port: 22,
    gateway_credential_id: "gw-cred",
    local_port: 9000,
    destination_host: "api.internal",
    destination_port: 80,
  },
];

const mockCredentials: Credential[] = [];

describe("ConnectionList", () => {
  it("renders empty state when no connections", () => {
    render(
      <ConnectionList
        connections={[]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
      />
    );
    expect(screen.getByText("No connections yet")).toBeInTheDocument();
  });

  it("renders connections", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
      />
    );
    expect(screen.getByText("prod-server")).toBeInTheDocument();
    expect(screen.getByText("jump-dev")).toBeInTheDocument();
    expect(screen.getByText("api-tunnel")).toBeInTheDocument();
  });

  it("marks a forward open to the network, in a list and in tiles", () => {
    const open = { ...mockConnections[2], id: "4", name: "open-tunnel", bind_address: "0.0.0.0" } as Connection;
    for (const layout of ["list", "tile"] as const) {
      const view = render(
        <ConnectionList
          connections={[...mockConnections, open]}
          credentials={mockCredentials}
          layout={layout}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onClone={vi.fn()}
        />,
      );
      const badges = screen.getAllByTestId("open-forward-badge");
      expect(badges).toHaveLength(1);
      expect(badges[0]).toHaveAccessibleName("Open to the network");
      // The row's own name stands in for its content, so it has to say it too.
      expect(screen.getByTestId("connection-row-4")).toHaveAccessibleName(/open to the network/);
      expect(screen.getByTestId("connection-row-3")).not.toHaveAccessibleName(/open to the network/);
      view.unmount();
    }
  });

  it("says the two-hop kinds with their icons, not in words", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
      />
    );
    expect(document.querySelectorAll("[data-item-icon] svg.lucide-arrow-right-from-line")).toHaveLength(1);
    expect(document.querySelectorAll("[data-item-icon] svg.lucide-route")).toHaveLength(1);
    expect(screen.queryByText(/local forward|jump host/i)).toBeNull();
  });

  it("offers no file transfer on any forward kind", () => {
    const remoteForward: Connection = {
      id: "4",
      name: "webhook",
      host: "gateway.dev",
      port: 22,
      type: "remote_forward",
      gateway_host: "gateway.dev",
      gateway_port: 22,
      gateway_credential_id: "gw-cred",
      remote_port: 8080,
      destination_host: "127.0.0.1",
      destination_port: 3000,
    };
    const dynamicForward: Connection = {
      id: "5",
      name: "socks",
      host: "gateway.dev",
      port: 22,
      type: "dynamic_forward",
      gateway_host: "gateway.dev",
      gateway_port: 22,
      gateway_credential_id: "gw-cred",
      local_port: 1080,
    };
    render(
      <ConnectionList
        connections={[remoteForward, dynamicForward]}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onScp={vi.fn()}
      />
    );
    for (const name of ["webhook", "socks"]) {
      const menu = openRowMenu(name);
      expect(within(menu).queryByRole("menuitem", { name: "Transfer files…" })).toBeNull();
      fireEvent.keyDown(menu, { key: "Escape" });
    }
  });

  it("renders connect buttons for every connection kind when onConnect is provided", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={vi.fn()}
      />
    );
    const connectButtons = screen.getAllByRole("button", { name: /^Connect to / });
    expect(connectButtons).toHaveLength(mockConnections.length);
  });

  it("offers file transfer only for shell-capable connections", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onScp={vi.fn()}
      />
    );
    const offered = mockConnections.filter((conn) => {
      const menu = openRowMenu(conn.name);
      const found = within(menu).queryByRole("menuitem", { name: "Transfer files…" }) !== null;
      fireEvent.keyDown(menu, { key: "Escape" });
      return found;
    });
    expect(offered.map((conn) => conn.name)).toEqual(["prod-server", "jump-dev"]);
  });

  it("calls onConnect with the correct connection", () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={onConnect}
      />
    );
    const connectButtons = screen.getAllByRole("button", { name: /^Connect to / });
    fireEvent.click(connectButtons[0]);
    expect(onConnect).toHaveBeenCalledWith(mockConnections[0]);
  });

  it("does not render connect buttons when onConnect is not provided", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: /^Connect to/ })).not.toBeInTheDocument();
  });

  // ─── Tile layout ──────────────────────────────────────────────────────────

  it("renders a grid container in tile layout", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByTestId("connection-grid")).toBeInTheDocument();
  });

  it("renders connection names in tile layout", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByText("prod-server")).toBeInTheDocument();
    expect(screen.getByText("jump-dev")).toBeInTheDocument();
    expect(screen.getByText("api-tunnel")).toBeInTheDocument();
  });

  it("renders tags for tagged connections in tile layout", () => {
    const taggedConn: Connection = {
      id: "tagged",
      name: "tagged-server",
      host: "10.0.0.1",
      port: 22,
      type: "direct",
      tags: ["production", "k8s"],
    };
    render(
      <ConnectionList
        connections={[taggedConn]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByTestId("connection-details-tagged")).toHaveTextContent("10.0.0.1 · production, k8s");
  });

  it.each(["list", "tile"] as const)("lines up the buttons of every %s item, a port forward's too", (layout) => {
    const shell = { id: "s", name: "s", host: "h", port: 22, type: "direct" } as Connection;
    const forward = { id: "f", name: "f", type: "dynamic_forward", gateway_host: "g", gateway_port: 22, local_port: 1080 } as Connection;
    render(<ConnectionList connections={[shell, forward]} credentials={[]} layout={layout} onConnect={vi.fn()} onBrowse={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);
    const buttons = (id: string) =>
      [...screen.getByTestId(`connection-more-${id}`).parentElement!.children].map((b) => (b as HTMLElement).dataset.testid);
    expect(buttons("s")).toEqual(["connect-button-s", "connection-browse-s", "connection-more-s"]);
    expect(buttons("f")).toEqual(["connect-button-f", undefined, "connection-more-f"]);
  });

  it("keeps a tile's address and tags on one line cut at its buttons", () => {
    const tagged = { ...mockConnections[0], tags: ["web", "production", "europe-west", "critical"] };
    render(
      <ConnectionList connections={[tagged]} credentials={mockCredentials} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} layout="tile" />,
    );
    // Wrapping made a tile, and its whole row, higher than the others.
    expect(screen.getByTestId(/^connection-details-/)).toHaveClass("truncate");
  });

  it("connects once when Connect is clicked in tile layout, not again for the row", () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={onConnect}
        layout="tile"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Connect to / }));
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(mockConnections[0]);
  });

  it("calls onClone from the row menu in tile layout without connecting", async () => {
    const onClone = vi.fn();
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={onClone}
        onConnect={onConnect}
        layout="tile"
      />
    );
    await chooseRowAction("prod-server", "Clone…");
    expect(onClone).toHaveBeenCalledWith(mockConnections[0]);
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("calls onEdit from the row menu in tile layout without connecting", async () => {
    const onEdit = vi.fn();
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={onConnect}
        layout="tile"
      />
    );
    await chooseRowAction("prod-server", "Edit…");
    expect(onEdit).toHaveBeenCalledWith(mockConnections[0]);
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("calls onDelete from the row menu in tile layout without connecting", async () => {
    const onDelete = vi.fn();
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={onDelete}
        onClone={vi.fn()}
        onConnect={onConnect}
        layout="tile"
      />
    );
    await chooseRowAction("prod-server", "Delete…");
    expect(onDelete).toHaveBeenCalledWith(mockConnections[0].id);
    expect(onConnect).not.toHaveBeenCalled();
  });

  // ─── One visible action ───────────────────────────────────────────────────
  // A row shows Connect, what it is for; everything else is in its menu,
  // opened by "More actions", by a right click or by Shift+F10.

  it.each([undefined, "tile"] as const)("shows Connect, Browse files and the menu button only, and a row its details' triangle (%s)", (layout) => {
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={vi.fn()}
        onScp={vi.fn()}
        onBrowse={vi.fn()}
        layout={layout}
      />
    );
    const row = screen.getByTestId("connection-row-1");
    expect(within(row).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      ...(layout === "tile" ? [] : ["Details of prod-server"]),
      "Connect to prod-server",
      "Browse files on prod-server",
      "More actions for prod-server",
    ]);
  });

  it("browses a connection's files from its row without connecting, and offers none on a forward", () => {
    const onConnect = vi.fn();
    const onBrowse = vi.fn();
    const forward = { ...mockConnections[0], id: "fwd", name: "fwd", type: "port_forward" } as Connection;
    render(
      <ConnectionList
        connections={[mockConnections[0], forward]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={onConnect}
        onBrowse={onBrowse}
      />
    );
    fireEvent.click(screen.getByTestId("connection-browse-1"));
    expect(onBrowse).toHaveBeenCalledWith(mockConnections[0]);
    expect(onConnect).not.toHaveBeenCalled();
    expect(screen.queryByTestId("connection-browse-fwd")).toBeNull();
  });

  it("opens the menu under its button without connecting", () => {
    const onConnect = vi.fn();
    render(
      <ConnectionList
        connections={[mockConnections[0]]}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={onConnect}
        onScp={vi.fn()}
        onBrowse={vi.fn()}
      />
    );
    const menu = openRowMenu("prod-server");
    // The row's buttons first, in their order: Connect, Browse files.
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Connect",
      "Browse files",
      "Open in new window",
      "Transfer files…",
      "Copy SSH command",
      "Edit…",
      "Clone…",
      "Delete…",
    ]);
    expect(onConnect).not.toHaveBeenCalled();

    // A second press on the button shuts the menu again.
    const button = screen.getByRole("button", { name: "More actions for prod-server" });
    fireEvent.mouseDown(button);
    fireEvent.click(button, { detail: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("starts afresh when ⋯ is pressed on another row with a menu open", async () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={vi.fn()}
        onScp={vi.fn()}
        onBrowse={vi.fn()}
      />
    );
    const first = screen.getByRole("button", { name: "More actions for prod-server" });
    fireEvent.mouseDown(first);
    fireEvent.click(first, { detail: 1 });
    const firstMenu = screen.getByRole("menu", { name: "Actions for prod-server" });
    await act(() => Promise.resolve());
    for (let i = 0; i < 4; i++) fireEvent.keyDown(firstMenu, { key: "ArrowDown" });

    const other = screen.getByRole("button", { name: "More actions for api-tunnel" });
    act(() => other.focus());
    fireEvent.mouseDown(other);
    fireEvent.click(other, { detail: 1 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    const menu = screen.getByRole("menu", { name: "Actions for api-tunnel" });
    expect(menu).not.toBe(firstMenu);
    await act(() => Promise.resolve());
    // A tunnel has nothing to do on a host: its menu starts at Connect, which starts it.
    expect(document.activeElement).toHaveTextContent("Connect");

    fireEvent.keyDown(menu, { key: "Escape" });
    await act(() => Promise.resolve());
    expect(document.activeElement).toBe(other);
  });

  it("opens from the keyboard after a press on ⋯ that never became a click", () => {
    render(
      <ConnectionList
        connections={mockConnections}
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onConnect={vi.fn()}
      />
    );
    const first = screen.getByRole("button", { name: "More actions for prod-server" });
    fireEvent.mouseDown(first);
    fireEvent.click(first, { detail: 1 });
    // Pressed again, then released elsewhere: the press closes the menu, no click follows.
    fireEvent.mouseDown(first);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions for jump-dev" }), { detail: 0 });
    expect(screen.getByRole("menu", { name: "Actions for jump-dev" })).toBeInTheDocument();
  });

  describe("after the review of the ⋯ menu", () => {
    function renderAll(onConnect = vi.fn()) {
      render(
        <ConnectionList
          connections={mockConnections}
          credentials={[]}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onClone={vi.fn()}
          onConnect={onConnect}
        />
      );
      return onConnect;
    }
    const more = (name: string) => screen.getByRole("button", { name: `More actions for ${name}` });
    const press = (button: HTMLElement) => {
      fireEvent.mouseDown(button);
      fireEvent.mouseUp(button);
      fireEvent.click(button, { detail: 1 });
    };

    it("opens one session for a double-click on Connect", () => {
      const onConnect = renderAll();
      const connect = screen.getByRole("button", { name: "Connect to prod-server" });
      fireEvent.click(connect, { detail: 1 });
      fireEvent.click(connect, { detail: 2 });
      expect(onConnect).toHaveBeenCalledTimes(1);
    });

    it("forgets a press released off ⋯, so a later pointer click opens", async () => {
      renderAll();
      press(more("prod-server"));
      fireEvent.mouseDown(more("prod-server"));
      fireEvent.mouseUp(document.body);
      expect(screen.queryByRole("menu")).toBeNull();
      await act(() => new Promise((resolve) => setTimeout(resolve)));
      fireEvent.click(more("prod-server"), { detail: 1 });
      expect(screen.getByRole("menu", { name: "Actions for prod-server" })).toBeInTheDocument();
    });

    it("opens under ⋯ at the first press when the row's menu came from a right click", () => {
      renderAll();
      fireEvent.contextMenu(screen.getByTestId("connection-row-1"));
      press(more("prod-server"));
      expect(screen.getByRole("menu", { name: "Actions for prod-server" })).toBeInTheDocument();
    });

    it("gives focus back to the ⋯ it was opened from, though a click did not focus it", async () => {
      renderAll();
      press(more("jump-dev"));
      await act(() => Promise.resolve());
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await act(() => Promise.resolve());
      expect(document.activeElement).toBe(more("jump-dev"));
    });

    it("says whether its menu is open", () => {
      renderAll();
      expect(more("prod-server")).toHaveAttribute("aria-expanded", "false");
      press(more("prod-server"));
      expect(more("prod-server")).toHaveAttribute("aria-expanded", "true");
      expect(more("jump-dev")).toHaveAttribute("aria-expanded", "false");
      press(more("prod-server"));
      expect(more("prod-server")).toHaveAttribute("aria-expanded", "false");
      // A right click's menu is not the button's.
      fireEvent.contextMenu(screen.getByTestId("connection-row-1"));
      expect(more("prod-server")).toHaveAttribute("aria-expanded", "false");
    });
  });
});
