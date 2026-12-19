import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { chooseFromItemMenu } from "./itemMenu";
import { renderInPanel } from "./panel";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import userEvent from "@testing-library/user-event";
import { PortForwardsView, ForwardSession } from "@/components/views/PortForwardsView";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { Connection, Credential } from "@/types";
import { invoke } from "@/lib/tauri";
import { hostKeyMismatch, otherError } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const portForwardConn: Connection = {
  id: "pf-1",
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
};

const remoteForwardConn: ForwardSession["connection"] = {
  id: "rf-1",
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

const dynamicForwardConn: ForwardSession["connection"] = {
  id: "df-1",
  name: "socks",
  host: "gateway.dev",
  port: 22,
  type: "dynamic_forward",
  gateway_host: "gateway.dev",
  gateway_port: 22,
  gateway_credential_id: "gw-cred",
  local_port: 1080,
};

const directConn: Connection = {
  id: "direct-1",
  name: "prod-server",
  host: "10.0.0.1",
  port: 22,
  type: "direct",
};

const mockConnections: Connection[] = [portForwardConn, directConn];
const mockCredentials: Credential[] = [];

const defaultProps = {
  connections: mockConnections,
  credentials: mockCredentials,
  onCloseSession: vi.fn(),
  onConnect: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onClone: vi.fn(),
};

describe("PortForwardsView", () => {
  beforeEach(() => usePortForwardsStore.setState({ sessions: [] }));

  it("renders the Port forwards heading", () => {
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByText("Port forwards")).toBeInTheDocument();
  });

  it("renders every local forward as a status row", () => {
    render(<PortForwardsView {...defaultProps} />);
    const row = screen.getByTestId("forward-row-pf-1");
    expect(row).toHaveAttribute("data-status", "disconnected");
    expect(screen.getByTestId("forward-status-pf-1")).toHaveAccessibleName(
      "api-tunnel: Not connected",
    );
  });

  it("marks a forward open to the network, and only that one", () => {
    const open = { ...portForwardConn, id: "pf-open", name: "open-tunnel", bind_address: "0.0.0.0" } as Connection;
    render(<PortForwardsView {...defaultProps} connections={[portForwardConn, open]} />);
    expect(within(screen.getByTestId("forward-row-pf-open")).getByTestId("open-forward-badge")).toBeVisible();
    expect(within(screen.getByTestId("forward-row-pf-1")).queryByTestId("open-forward-badge")).toBeNull();
  });

  it("keeps the warning and the status beside the name, so a row has two lines in every state", () => {
    const open = { ...portForwardConn, id: "pf-open", name: "open-tunnel", bind_address: "0.0.0.0" };
    const view = render(<PortForwardsView {...defaultProps} connections={[open]} />);
    const title = () => screen.getByTestId("forward-title-pf-open");
    // A name, and under it the address: nothing else takes a line.
    const lines = () => title().parentElement!.children.length;
    expect(lines()).toBe(2);
    // The triangle alone: its words are its name, and show on hover.
    const mark = within(title()).getByTestId("open-forward-badge");
    expect(mark).toHaveTextContent("");
    expect(mark).toHaveAccessibleName("Open to the network");

    act(() =>
      usePortForwardsStore.setState({
        sessions: [{ sessionId: "s", connectionName: "open-tunnel", connection: open, retrying: true }],
      }),
    );
    expect(within(title()).getByTestId("forward-connecting-pf-open")).toHaveTextContent("Connecting…");
    expect(lines()).toBe(2);

    act(() =>
      usePortForwardsStore.setState({
        sessions: [{ sessionId: "s", connectionName: "open-tunnel", connection: open }],
      }),
    );
    expect(within(title()).getByTestId("forward-speed-pf-open")).toBeInTheDocument();
    expect(lines()).toBe(2);
    view.unmount();
  });

  it("renders active session names", () => {
    const sessions: ForwardSession[] = [
      {
        sessionId: "s-1",
        connectionName: "api-tunnel",
        connection: portForwardConn,
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(<PortForwardsView {...defaultProps} />);
    // The header of the session card shows the connection name
    expect(screen.getAllByText("api-tunnel").length).toBeGreaterThan(0);
  });

  it("opens a confirm dialog before stopping and only calls onCloseSession after confirmation", async () => {
    const user = userEvent.setup();
    const onCloseSession = vi.fn();
    const sessions: ForwardSession[] = [
      {
        sessionId: "s-42",
        connectionName: "api-tunnel",
        connection: portForwardConn,
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(
      <PortForwardsView {...defaultProps} onCloseSession={onCloseSession} />,
    );

    // The icon-only button must expose an aria-label that
    // identifies which tunnel it disconnects (title alone is unreliable
    // across AT and not announced on touch).
    const closeBtn = screen.getByRole("button", {
      name: "Disconnect api-tunnel…",
    });
    await user.click(closeBtn);

    // The session must NOT be torn down on the first click — a
    // ConfirmDialog gates the destructive action.
    expect(onCloseSession).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: /disconnect forward\?/i }),
    ).toBeInTheDocument();

    // Confirm the action.
    await user.click(screen.getByTestId("confirm-stop-forward-confirm"));
    expect(onCloseSession).toHaveBeenCalledWith("s-42");
  });

  it("shows a connecting forward as such, and cancels it without asking", async () => {
    const user = userEvent.setup();
    const onCloseSession = vi.fn();
    usePortForwardsStore.setState({
      sessions: [
        {
          sessionId: "s-starting",
          connectionName: "api-tunnel",
          connection: portForwardConn,
          retrying: true,
        },
      ],
    });
    render(<PortForwardsView {...defaultProps} onCloseSession={onCloseSession} />);

    expect(screen.getByRole("img", { name: "api-tunnel: Connecting" }).querySelector(".animate-spin")).not.toBeNull();
    expect(screen.getByText("Connecting…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect api-tunnel…" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel connecting api-tunnel" }));
    expect(onCloseSession).toHaveBeenCalledWith("s-starting");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not stop when the user cancels the confirm dialog", async () => {
    const user = userEvent.setup();
    const onCloseSession = vi.fn();
    const sessions: ForwardSession[] = [
      {
        sessionId: "s-99",
        connectionName: "api-tunnel",
        connection: portForwardConn,
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(
      <PortForwardsView {...defaultProps} onCloseSession={onCloseSession} />,
    );
    await user.click(
      screen.getByRole("button", { name: "Disconnect api-tunnel…" }),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCloseSession).not.toHaveBeenCalled();
  });

  it("shows red error status for failed forwards", () => {
    const sessions: ForwardSession[] = [
      {
        sessionId: "failed",
        connectionName: "api-tunnel",
        connection: portForwardConn,
        error: otherError("Connection refused"),
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByTestId("forward-row-pf-1")).toHaveAttribute(
      "data-status",
      "error",
    );
    expect(screen.getByTestId("forward-status-pf-1")).toHaveAccessibleName(
      "api-tunnel: Error connecting",
    );
  });

  describe("when the SSH server's host key has changed", () => {
    const refused: ForwardSession = {
      sessionId: "failed",
      connectionName: "api-tunnel",
      connection: portForwardConn,
      error:
        hostKeyMismatch("gateway.dev", 22, "SHA256:new", "The key gateway.dev:22 sent is not the one on record."),
    };
    beforeEach(() => {
      invokeMock.mockReset();
      usePortForwardsStore.setState({ sessions: [refused] });
    });

    it("trusts the new key and starts the forward again", async () => {
      const user = userEvent.setup();
      const onConnect = vi.fn();
      invokeMock.mockResolvedValue(undefined);
      render(<PortForwardsView {...defaultProps} onConnect={onConnect} />);
      const row = screen.getByTestId("forward-row-pf-1");
      expect(row).not.toHaveTextContent("HOST_KEY_MISMATCH");
      expect(row).toHaveTextContent("The key gateway.dev:22 sent is not the one on record.");
      expect(within(row).getByText("SHA256:new")).toBeInTheDocument();

      await user.click(within(row).getByRole("button", { name: "Trust new host key" }));
      expect(invokeMock).toHaveBeenCalledWith("ssh_trust_host_key", {
        host: "gateway.dev",
        port: 22,
        fingerprint: "SHA256:new",
      });
      expect(onConnect).toHaveBeenCalledWith(portForwardConn);
    });

    it("leaves the forward stopped and says why when the key cannot be trusted", async () => {
      const user = userEvent.setup();
      const onConnect = vi.fn();
      invokeMock.mockRejectedValue("known_hosts is read-only");
      render(<PortForwardsView {...defaultProps} onConnect={onConnect} />);
      const row = screen.getByTestId("forward-row-pf-1");
      await user.click(within(row).getByRole("button", { name: "Trust new host key" }));
      expect(await within(row).findByText("known_hosts is read-only")).toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
    });

    it("offers no such thing for any other error", () => {
      usePortForwardsStore.setState({ sessions: [{ ...refused, error: otherError("Connection refused") }] });
      render(<PortForwardsView {...defaultProps} />);
      const row = screen.getByTestId("forward-row-pf-1");
      expect(row).toHaveTextContent("Connection refused");
      expect(within(row).queryByRole("button", { name: "Trust new host key" })).toBeNull();
    });
  });

  it("says everything on the row, with nothing to expand", () => {
    const { container } = render(
      <PortForwardsView
        {...defaultProps}
        connections={[portForwardConn, remoteForwardConn, dynamicForwardConn]}
        credentials={[{ id: "gw-cred", name: "ops key", username: "ops", type: "password", password: "" }]}
      />,
    );
    expect(container.querySelector("[aria-expanded][aria-controls]")).toBeNull();
    expect(screen.getByTestId("forward-address-pf-1")).toHaveTextContent(
      "127.0.0.1:9000 → api.internal:80 via gateway.dev:22 · ops key",
    );
    expect(screen.getByTestId("forward-address-rf-1")).toHaveTextContent(
      "remote port 8080 → 127.0.0.1:3000 via gateway.dev:22 · ops key",
    );
    expect(screen.getByTestId("forward-address-df-1")).toHaveTextContent(
      "127.0.0.1:1080 (SOCKS) via gateway.dev:22 · ops key",
    );
    expect(screen.getAllByTestId("forward-kind").map((kind) => kind.textContent)).toEqual([
      "Local forward",
      "Remote forward",
      "Dynamic forward",
    ]);
    // An icon each: all three had one.
    const icons = [...container.querySelectorAll("[data-item-icon] > svg")].map((svg) => svg.innerHTML);
    expect(new Set(icons).size).toBe(3);
    expect(screen.queryByTestId("forward-error-pf-1")).toBeNull();
  });

  it("shows the same as tiles, three lines in every state", () => {
    const onLayoutChange = vi.fn();
    const props = { ...defaultProps, onLayoutChange };
    const { rerender } = render(<PortForwardsView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Tile view" }));
    expect(onLayoutChange).toHaveBeenCalledWith("tile");

    rerender(<PortForwardsView {...props} layout="tile" />);
    const lines = () => screen.getByTestId("forward-title-pf-1").parentElement!.children.length;
    expect(lines()).toBe(3);
    expect(screen.getByTestId("forward-row-pf-1")).toHaveTextContent("via gateway.dev:22 · Unknown credential");
    const session = { sessionId: "s", connectionName: "api-tunnel", connection: portForwardConn };
    for (const [more, shown] of [[{ retrying: true }, "forward-connecting-pf-1"], [{}, "forward-speed-pf-1"]] as const) {
      act(() => usePortForwardsStore.setState({ sessions: [{ ...session, ...more }] }));
      expect(screen.getByTestId(shown)).toBeInTheDocument();
      expect(lines()).toBe(3);
    }
  });

  it("lists only port_forward connections", () => {
    render(<PortForwardsView {...defaultProps} />);
    // api-tunnel (port_forward) should appear in definitions section
    expect(screen.getByText("api-tunnel")).toBeInTheDocument();
    // prod-server (direct) should NOT appear
    expect(screen.queryByText("prod-server")).not.toBeInTheDocument();
  });

  it("names all three forward flags in the heading", () => {
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByText("ssh -L -R -D")).toBeInTheDocument();
  });

  it("does not call the empty list local forwards, and leaves adding to the header's button", () => {
    const onNew = vi.fn();
    render(<PortForwardsView {...defaultProps} connections={[]} onNew={onNew} />);
    expect(screen.getByRole("status")).toHaveTextContent("No port forwards yet");
    fireEvent.click(screen.getByRole("button", { name: "New port forward…" }));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it("opens the connection form beside its list when given the form's handlers", () => {
    const handlers = {
      onSubmit: vi.fn(),
      onCloneSubmit: vi.fn(),
      onCreateCredential: vi.fn(),
      onDiscardCredential: vi.fn(),
    };
    useDialogsStore.getState().openEditConnection(portForwardConn);
    try {
      renderInPanel(<PortForwardsView {...defaultProps} form={handlers} />);
      expect(screen.getByTestId("forward-row-pf-1")).toBeInTheDocument();
      expect(screen.getByTestId("connection-form-cancel")).toBeInTheDocument();
    } finally {
      act(() => useDialogsStore.getState().setConnFormOpen(false));
    }
  });

  it("lists remote and dynamic forwards as rows", () => {
    render(
      <PortForwardsView
        {...defaultProps}
        connections={[remoteForwardConn, dynamicForwardConn]}
      />,
    );
    expect(screen.getByTestId("forward-row-rf-1")).toHaveAttribute("data-name", "webhook");
    expect(screen.getByTestId("forward-row-df-1")).toHaveAttribute("data-name", "socks");
    expect(screen.getByText("2 configured")).toBeInTheDocument();
  });

  it("says the connection was lost when a running forward ended, and offers a restart", () => {
    const sessions: ForwardSession[] = [
      {
        sessionId: "s-lost",
        connectionName: "api-tunnel",
        connection: portForwardConn,
        error: otherError("Lost the connection to the SSH server gateway.dev:22"),
        lost: true,
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByTestId("forward-row-pf-1")).toHaveAttribute("data-status", "error");
    expect(screen.getByTestId("forward-status-pf-1")).toHaveAccessibleName(
      "api-tunnel: Connection lost",
    );
    expect(screen.getByTestId("connect-button-pf-1")).toBeInTheDocument();
    expect(screen.queryByTestId("forward-stop-pf-1")).not.toBeInTheDocument();
  });

  it("shows the speed, the clients and the totals on a running forward's row", () => {
    const busy: ForwardSession = {
      sessionId: "s-busy",
      connectionName: "api-tunnel",
      connection: portForwardConn,
      activeClients: 1,
      bytesSent: 2048,
      bytesReceived: 3 * 1024 * 1024,
      sentPerSecond: 512,
      receivedPerSecond: 1536,
    };
    usePortForwardsStore.setState({ sessions: [busy] });
    render(<PortForwardsView {...defaultProps} />);
    const row = screen.getByTestId("forward-row-pf-1");
    expect(row).toHaveAttribute("data-bytes-sent", "2048");
    expect(row).toHaveAttribute("data-bytes-received", String(3 * 1024 * 1024));
    const speed = screen.getByTestId("forward-speed-pf-1");
    expect(speed).toHaveTextContent("Up 512 B/s, down 1.5 KB/s · 1 client");
    expect(screen.getByTestId("forward-totals-pf-1")).toHaveTextContent(
      "Since it started: 2.0 KB up, 3.0 MB down",
    );
    act(() => usePortForwardsStore.setState({ sessions: [{ ...busy, activeClients: 3 }] }));
    expect(speed).toHaveTextContent("3 clients");
  });

  it("shows no speed on a forward that is not running, and zero before any traffic", () => {
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.queryByTestId("forward-speed-pf-1")).not.toBeInTheDocument();
    act(() =>
      usePortForwardsStore.setState({
        sessions: [{ sessionId: "s", connectionName: "api-tunnel", connection: portForwardConn }],
      }),
    );
    expect(screen.getByTestId("forward-speed-pf-1")).toHaveTextContent("Up 0 B/s, down 0 B/s · 0 clients");
  });

  it("shows where a forward listens", () => {
    const onLan = { ...dynamicForwardConn, bind_address: "10.0.0.5" } as ForwardSession["connection"];
    render(<PortForwardsView {...defaultProps} connections={[onLan]} />);
    expect(screen.getByTestId("forward-row-df-1")).toHaveTextContent("10.0.0.5:1080 (SOCKS)");
  });

  it("says why a running forward's last client failed, and keeps it running", () => {
    const sessions: ForwardSession[] = [
      {
        sessionId: "s-busy",
        connectionName: "socks",
        connection: dynamicForwardConn,
        activeClients: 3,
        clientError: "to db:5432: connect failed",
      },
    ];
    usePortForwardsStore.setState({ sessions });
    render(
      <PortForwardsView {...defaultProps} connections={[dynamicForwardConn]} />,
    );
    const row = screen.getByTestId("forward-row-df-1");
    expect(row).toHaveAttribute("data-clients", "3");
    expect(row).toHaveAttribute("data-status", "connected");
    expect(screen.getByTestId("forward-error-df-1")).toHaveTextContent(
      "Last client error: to db:5432: connect failed",
    );
    // Its text keeps the app's menu for a selection, which hears it on the document; the rest of the row opens the row's.
    const heard = vi.fn();
    document.addEventListener("contextmenu", heard);
    onTestFinished(() => document.removeEventListener("contextmenu", heard));
    fireEvent.contextMenu(screen.getByTestId("forward-error-df-1"));
    expect(heard).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(row);
    expect(screen.getByRole("menu", { name: "Actions for socks" })).toBeInTheDocument();
  });

  it.each([
    { conn: portForwardConn as ForwardSession["connection"], consequence: "closes its local port" },
    { conn: remoteForwardConn, consequence: "closes its port on the SSH server" },
    { conn: dynamicForwardConn, consequence: "closes its SOCKS port" },
  ])("says stopping $consequence", async ({ conn, consequence }) => {
    const user = userEvent.setup();
    const sessions: ForwardSession[] = [
      { sessionId: "s-stop", connectionName: conn.name, connection: conn },
    ];
    usePortForwardsStore.setState({ sessions });
    render(<PortForwardsView {...defaultProps} connections={[conn]} />);
    await user.click(screen.getByTestId(`forward-stop-${conn.id}`));
    expect(screen.getByTestId("confirm-stop-forward")).toHaveTextContent(consequence);
    expect(screen.getByTestId("confirm-stop-forward")).toHaveTextContent(conn.name);
  });

  // A connecting forward is cancelled without a dialog; a running one can
  // reconnect, end or fail while its dialog is open.
  describe("confirming a disconnect after the forward changed", () => {
    const running: ForwardSession = {
      sessionId: "session-old",
      connectionName: "api-tunnel",
      connection: portForwardConn as ForwardSession["connection"],
    };

    const openStop = async () => {
      const onCloseSession = vi.fn();
      const props = { ...defaultProps, onCloseSession };
      const user = userEvent.setup();
      usePortForwardsStore.setState({ sessions: [running] });
      render(<PortForwardsView {...props} />);
      await user.click(screen.getByTestId("forward-stop-pf-1"));
      return {
        onCloseSession,
        becomes: (sessions: ForwardSession[]) =>
          act(() => usePortForwardsStore.setState({ sessions })),
        confirm: () => user.click(screen.getByTestId("confirm-stop-forward-confirm")),
      };
    };

    it("stops the session it has connected as since", async () => {
      const { onCloseSession, becomes, confirm } = await openStop();
      becomes([{ ...running, sessionId: "session-real" }]);
      await confirm();
      expect(onCloseSession).toHaveBeenCalledTimes(1);
      expect(onCloseSession).toHaveBeenCalledWith("session-real");
    });

    it("stops nothing if it has ended since", async () => {
      const { onCloseSession, becomes, confirm } = await openStop();
      becomes([]);
      await confirm();
      expect(onCloseSession).not.toHaveBeenCalled();
    });

    it("stops nothing if it has failed since", async () => {
      const { onCloseSession, becomes, confirm } = await openStop();
      becomes([{ ...running, error: otherError("refused") }]);
      await confirm();
      expect(onCloseSession).not.toHaveBeenCalled();
    });
  });

  it("shows the configured forward count", () => {
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByText(/1 configured/i)).toBeInTheDocument();
  });

  it("offers Connect, Copy SSH command, Edit…, Clone… and Delete… in a row's menu, from its ⋯ or a right-click", async () => {
    const onEdit = vi.fn();
    const onClone = vi.fn();
    render(<PortForwardsView {...defaultProps} onEdit={onEdit} onClone={onClone} />);
    await chooseFromItemMenu(screen.getByTestId("forward-more-pf-1"), "forward-edit-pf-1");
    expect(onEdit).toHaveBeenCalledWith(portForwardConn);
    fireEvent.contextMenu(screen.getByTestId("forward-main-pf-1"));
    // Not running: Disconnect… is left out.
    // As the same forward's menu in Connections, which has Move to folder… besides.
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Connect",
      "Copy SSH command",
      "Edit…",
      "Clone…",
      "Delete…",
    ]);
    fireEvent.click(screen.getByTestId("forward-clone-pf-1"));
    await act(() => Promise.resolve());
    expect(onClone).toHaveBeenCalledWith(portForwardConn);
  });

  it("connects from the row's menu, and once running offers Disconnect… instead, which asks", async () => {
    const onConnect = vi.fn();
    const { rerender } = render(<PortForwardsView {...defaultProps} onConnect={onConnect} />);
    fireEvent.contextMenu(screen.getByTestId("forward-main-pf-1"));
    fireEvent.click(screen.getByTestId("forward-connect-pf-1"));
    await act(() => Promise.resolve());
    expect(onConnect).toHaveBeenCalledWith(portForwardConn);

    act(() =>
      usePortForwardsStore.setState({ sessions: [{ sessionId: "s1", connectionName: "api-tunnel", connection: portForwardConn }] as never }),
    );
    rerender(<PortForwardsView {...defaultProps} onConnect={onConnect} />);
    fireEvent.contextMenu(screen.getByTestId("forward-main-pf-1"));
    expect(screen.queryByTestId("forward-connect-pf-1")).toBeNull();
    expect(screen.getByTestId("forward-disconnect-pf-1")).toHaveTextContent("Disconnect…");
    fireEvent.click(screen.getByTestId("forward-disconnect-pf-1"));
    await act(() => Promise.resolve());
    expect(await screen.findByTestId("confirm-stop-forward")).toBeInTheDocument();
  });

  it("picks every forward with Ctrl+A from a button in the list", () => {
    const all = [portForwardConn, dynamicForwardConn as Connection];
    useConnectionsStore.setState({ connections: all });
    render(<PortForwardsView {...defaultProps} connections={all} />);
    const button = screen.getByTestId("connect-button-pf-1");
    button.focus();
    fireEvent.keyDown(button, { key: "a", ctrlKey: true });
    expect([...useConnectionSelectionStore.getState().selected].sort()).toEqual(["df-1", "pf-1"]);
    act(() => useConnectionSelectionStore.getState().clear());
  });

  it("cancels a forward still connecting from its menu, without asking", async () => {
    const onCloseSession = vi.fn();
    usePortForwardsStore.setState({
      sessions: [{ sessionId: "s1", connectionName: "api-tunnel", connection: portForwardConn, retrying: true }] as never,
    });
    render(<PortForwardsView {...defaultProps} onCloseSession={onCloseSession} />);
    fireEvent.contextMenu(screen.getByTestId("forward-main-pf-1"));
    expect(screen.getByTestId("forward-disconnect-pf-1")).toHaveTextContent("Cancel");
    fireEvent.click(screen.getByTestId("forward-disconnect-pf-1"));
    await act(() => Promise.resolve());
    expect(onCloseSession).toHaveBeenCalledWith("s1");
    expect(screen.queryByTestId("confirm-stop-forward")).toBeNull();
  });

  it("picks forwards as Connections does, and the Actions bar connects them", async () => {
    const all = [portForwardConn, dynamicForwardConn as Connection, directConn];
    useConnectionsStore.setState({ connections: all });
    const onConnect = vi.fn();
    const view = render(<PortForwardsView {...defaultProps} connections={all} onConnect={onConnect} />);
    fireEvent.click(screen.getByTestId("forward-main-pf-1"));
    expect(screen.queryByTestId("connection-selection-bar")).toBeNull();
    fireEvent.click(screen.getByTestId("forward-main-df-1"), { ctrlKey: true });
    expect(screen.getByTestId("forward-row-df-1")).toHaveAttribute("data-selected", "true");
    expect(screen.getByTestId("connection-selection-bar")).toHaveTextContent("2 selected");
    fireEvent.click(screen.getByTestId("selection-actions"));
    fireEvent.click(screen.getByTestId("selection-menu-connect"));
    await act(() => Promise.resolve());
    expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "connect", selection: true });
    expect(useDialogsStore.getState().confirmTagAction?.connections.map((c) => c.id)).toEqual(["pf-1", "df-1"]);
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    // The play button of one of them connects them all, after asking, as in Connections.
    expect(screen.getByTestId("connect-button-pf-1")).toHaveAccessibleName("Connect to the selected connections…");
    // Its tooltip says what the selection's menu says.
    fireEvent.pointerMove(screen.getByTestId("connect-button-pf-1"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Connect…$/);
    fireEvent.pointerLeave(screen.getByTestId("connect-button-pf-1"));
    fireEvent.click(screen.getByTestId("connect-button-pf-1"));
    expect(useDialogsStore.getState().confirmTagAction?.connections.map((c) => c.id)).toEqual(["pf-1", "df-1"]);
    expect(onConnect).not.toHaveBeenCalled();
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    // Shift-click from the last picked: the range, here one row.
    fireEvent.click(screen.getByTestId("forward-main-df-1"), { shiftKey: true });
    expect([...useConnectionSelectionStore.getState().selected]).toEqual(["df-1"]);
    // Leaving the view lets go of them.
    view.unmount();
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
  });

  it("names its play and stop buttons as its menu and Connections do", async () => {
    render(<PortForwardsView {...defaultProps} />);
    expect(screen.getByTestId("connect-button-pf-1")).toHaveAccessibleName("Connect to api-tunnel");
    act(() =>
      usePortForwardsStore.setState({ sessions: [{ sessionId: "s1", connectionName: "api-tunnel", connection: portForwardConn }] as never }),
    );
    const stop = screen.getByTestId("forward-stop-pf-1");
    expect(stop).toHaveAccessibleName("Disconnect api-tunnel…");
    // It asks first, as the menu's Disconnect… does.
    fireEvent.pointerMove(stop);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Disconnect…$/);
  });

  describe("right-click and keys, as in Connections", () => {
    const all = [portForwardConn, dynamicForwardConn as Connection];
    const row = (id: string) => screen.getByTestId(`forward-row-${id}`);
    beforeEach(() => {
      useConnectionsStore.setState({ connections: all });
      useConnectionSelectionStore.getState().clear();
    });
    afterEach(() => {
      act(() => useConnectionSelectionStore.getState().clear());
      act(() => useDialogsStore.getState().setConfirmTagAction(null));
    });

    it("opens the group's menu on one of several picked, and picks another alone before its own", () => {
      render(<PortForwardsView {...defaultProps} connections={all} />);
      act(() => useConnectionSelectionStore.getState().set(["pf-1", "df-1"]));
      fireEvent.contextMenu(screen.getByTestId("forward-main-df-1"));
      expect(screen.getByRole("menu", { name: "Actions for the selected connections" })).toBeInTheDocument();
      expect(screen.getByTestId("selection-menu-connect")).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });

      act(() => useConnectionSelectionStore.getState().set(["pf-1"]));
      fireEvent.contextMenu(screen.getByTestId("forward-main-df-1"));
      expect([...useConnectionSelectionStore.getState().selected]).toEqual(["df-1"]);
      expect(screen.getByRole("menu", { name: "Actions for socks" })).toBeInTheDocument();
    });

    it("has one row in the tab order: arrows move, Enter connects, Space picks, Delete asks, Shift+F10 opens the menu", async () => {
      const onConnect = vi.fn();
      const onDelete = vi.fn();
      render(<PortForwardsView {...defaultProps} connections={all} onConnect={onConnect} onDelete={onDelete} />);
      expect(row("pf-1")).toHaveAttribute("tabindex", "0");
      expect(row("df-1")).toHaveAttribute("tabindex", "-1");
      act(() => row("pf-1").focus());
      fireEvent.keyDown(row("pf-1"), { key: "ArrowDown" });
      await act(() => Promise.resolve());
      expect(row("df-1")).toHaveFocus();

      fireEvent.keyDown(row("df-1"), { key: "Enter" });
      expect(onConnect).toHaveBeenCalledExactlyOnceWith(dynamicForwardConn);

      fireEvent.keyDown(row("df-1"), { key: " " });
      expect([...useConnectionSelectionStore.getState().selected]).toEqual(["df-1"]);

      fireEvent.keyDown(row("df-1"), { key: "Delete" });
      expect(onDelete).toHaveBeenCalledExactlyOnceWith("df-1");

      fireEvent.keyDown(row("df-1"), { key: "F10", shiftKey: true });
      expect(screen.getByRole("menu", { name: "Actions for socks" })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });

      // On one of several picked, for all of them.
      act(() => useConnectionSelectionStore.getState().set(["pf-1", "df-1"]));
      fireEvent.keyDown(row("df-1"), { key: "ContextMenu" });
      expect(screen.getByRole("menu", { name: "Actions for the selected connections" })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.keyDown(row("df-1"), { key: "Delete" });
      expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "delete", selection: true });
      act(() => useDialogsStore.getState().setConfirmTagAction(null));
      fireEvent.keyDown(row("df-1"), { key: "Enter" });
      expect(useDialogsStore.getState().confirmTagAction).toMatchObject({ kind: "connect", selection: true });
      expect(onDelete).toHaveBeenCalledTimes(1);
      expect(onConnect).toHaveBeenCalledTimes(1);
    });
  });

  it("adds a forward from its header, only when it can", async () => {
    const { unmount } = render(<PortForwardsView {...defaultProps} />);
    expect(screen.queryByTestId("add-forward-button")).toBeNull();
    unmount();
    const onNew = vi.fn();
    render(<PortForwardsView {...defaultProps} onNew={onNew} />);
    expect(screen.getByTestId("add-forward-button")).toHaveTextContent("Forward");
    fireEvent.click(screen.getByTestId("add-forward-button"));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it("starts a forward on a double-click, in the list and the tiles, as Connections does", () => {
    for (const layout of ["list", "tile"] as const) {
      const onConnect = vi.fn();
      const { unmount } = render(<PortForwardsView {...defaultProps} layout={layout} onConnect={onConnect} />);
      fireEvent.doubleClick(screen.getByText("api-tunnel"));
      expect(onConnect).toHaveBeenCalledExactlyOnceWith(portForwardConn);
      // The buttons keep their own clicks.
      fireEvent.doubleClick(screen.getByTestId("connect-button-pf-1"));
      expect(onConnect).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("does not cancel with the second click of a double-click on the play button", () => {
    const onCloseSession = vi.fn();
    act(() =>
      usePortForwardsStore.setState({
        sessions: [{ sessionId: "s", connectionName: "api-tunnel", connection: portForwardConn, retrying: true } as ForwardSession],
      }),
    );
    render(<PortForwardsView {...defaultProps} onCloseSession={onCloseSession} />);
    // The ✕ took the play button's place under the pointer.
    fireEvent.click(screen.getByTestId("forward-stop-pf-1"), { detail: 2 });
    expect(onCloseSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("forward-stop-pf-1"), { detail: 1 });
    expect(onCloseSession).toHaveBeenCalledWith("s");
  });
});
