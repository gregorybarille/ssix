import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { connectionDetails } from "@/lib/connectionDetails";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useNoBrowserMenu } from "@/hooks/useNoBrowserMenu";
import type { Connection, Credential } from "@/types";

const credentials = [
  { id: "root", name: "Root login", username: "root" },
  { id: "jump", name: "Bastion", username: "hop" },
] as Credential[];
const web = { id: "web", name: "web", type: "direct", host: "10.0.0.1", port: 22, credential_id: "root", tags: ["prod"] } as Connection;
const db = {
  ...web, id: "db", name: "db", type: "jump_shell", tags: [],
  gateway_host: "bastion", gateway_port: 2222, gateway_credential_id: "jump", destination_host: "db.lan", destination_port: 2022,
} as Connection;
const socks = {
  id: "socks", name: "socks", type: "dynamic_forward", host: "", port: 22,
  gateway_host: "bastion", gateway_port: 22, gateway_credential_id: "jump", local_port: 1080,
} as Connection;

const showAddresses = (show_addresses: boolean) =>
  act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, show_addresses } })));
const list = (layout: "list" | "tile" = "list") =>
  render(<ConnectionList connections={[web, db, socks]} credentials={credentials} layout={layout} onConnect={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);
const row = (id: string) => screen.getByTestId(`connection-row-${id}`);
const tooltip = () => screen.queryByTestId("connection-tooltip");
const wait = (ms = 500) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  showAddresses(true);
});
afterEach(() => vi.useRealTimers());

describe("a connection's line", () => {
  it("says the port only when it is not 22, and leaves the credential to the tooltip", () => {
    list();
    expect(screen.getByTestId("connection-details-web").textContent).toBe("10.0.0.1");
    expect(screen.getByTestId("connection-details-db").textContent).toBe("db.lan:2022 via bastion");
    expect(screen.getByTestId("connection-details-socks")).toHaveTextContent(/1080 \(SOCKS\) via bastion$/);
  });

  it("goes away with the addresses, a tile keeping its tags", () => {
    showAddresses(false);
    const { unmount } = list();
    expect(screen.queryAllByTestId(/^connection-details-/)).toEqual([]);
    expect(row("web")).toHaveTextContent("prod");
    unmount();
    list("tile");
    expect(screen.getAllByTestId(/^connection-details-/).map((p) => p.textContent)).toEqual(["prod"]);
  });
});

describe("a tile's tooltip", () => {
  it("says everything after a rest on the row, with the addresses off too", () => {
    showAddresses(false);
    list("tile");
    fireEvent.pointerOver(row("db"));
    wait(499);
    expect(tooltip()).toBeNull();
    wait(1);
    expect(tooltip()).toHaveTextContent(
      "dbTypeJump hostAddressdb.lan:2022UserrootCredentialRoot loginJump hostbastion:2222Jump host credentialBastion (hop)",
    );
    fireEvent.pointerLeave(row("db").closest(".contents")!);
    expect(tooltip()).toBeNull();
  });

  it("stays away from the row's buttons, and goes with a press, a scroll or a key", () => {
    list("tile");
    fireEvent.pointerOver(screen.getByTestId("connect-button-web"));
    wait();
    expect(tooltip()).toBeNull();
    for (const leave of [
      () => fireEvent.pointerDown(row("web")),
      () => fireEvent.scroll(window),
      () => fireEvent.keyDown(row("web"), { key: "Escape" }),
    ]) {
      fireEvent.pointerOver(screen.getByTestId("connect-button-web"));
      fireEvent.pointerOver(row("web"));
      wait();
      expect(tooltip()).not.toBeNull();
      leave();
      expect(tooltip()).toBeNull();
    }
  });

  it("follows the keyboard, and is said to a screen reader", async () => {
    list("tile");
    act(() => row("web").focus());
    // The list moves the focus just after the key.
    await act(async () => void fireEvent.keyDown(row("web"), { key: "ArrowDown" }));
    wait();
    expect(tooltip()).toHaveTextContent(/^db/);
    expect(row("web")).toHaveAttribute("aria-description", "Type: Direct, Address: 10.0.0.1:22, User: root, Credential: Root login, Tags: prod");
  });

  it("names a forward's ends and its SSH server", () => {
    expect(connectionDetails(socks, credentials)).toEqual([
      ["Type", "Dynamic forward"],
      ["Forward", "127.0.0.1:1080 (SOCKS)"],
      ["SSH server", "bastion:22"],
      ["SSH server credential", "Bastion (hop)"],
    ]);
  });
});

describe("a row's details", () => {
  const full = {
    ...web, id: "full", name: "full", folder: "eu/prod", remote_path: "/srv/app", login_command: "sudo -i",
    env: [{ name: "LANG", value: "C" }, { name: "TOKEN", value: "secret" }], agent_forwarding: true,
    proxy_command: "nc %h %p", keepalive_interval: 0, auto_reconnect: false, log_session: true,
  } as Connection;
  const listOf = (conns: Connection[], onConnect = vi.fn()) =>
    render(<ConnectionList connections={conns} credentials={credentials} onConnect={onConnect} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);
  const shown = (id: string) => screen.queryByTestId(`connection-info-${id}`);

  it("opens and closes from its triangle, with everything set, and no tooltip on a row", () => {
    listOf([full]);
    const triangle = screen.getByTestId("connection-expand-full");
    expect(triangle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(triangle);
    expect(triangle).toHaveAttribute("aria-expanded", "true");
    // The triangle does not pick the row.
    expect(row("full")).not.toHaveAttribute("data-selected");
    expect(shown("full")!.textContent).toBe(
      "TypeDirectAddress10.0.0.1:22UserrootCredentialRoot loginTagsprodFoldereu/prodRemote folder/srv/app" +
        "Login commandsudo -iEnvironment variablesLANG, TOKENAgent forwardingOn" +
        "KeepaliveOffAuto-reconnectOffSession logOnProxy commandnc %h %p",
    );
    // A value is never shown: it may be a secret.
    expect(shown("full")).not.toHaveTextContent("secret");
    fireEvent.pointerOver(row("full"));
    wait();
    expect(tooltip()).toBeNull();
    fireEvent.click(triangle);
    expect(shown("full")).toBeNull();
  });

  it("opens with Right and closes with Left on the row", () => {
    listOf([web, db]);
    act(() => row("web").focus());
    fireEvent.keyDown(row("web"), { key: "ArrowRight" });
    expect(shown("web")).not.toBeNull();
    expect(shown("db")).toBeNull();
    fireEvent.keyDown(row("web"), { key: "ArrowLeft" });
    expect(shown("web")).toBeNull();
  });

  it("does not connect on a double-click in its details, which selects a word", () => {
    const onConnect = vi.fn();
    listOf([web], onConnect);
    fireEvent.click(screen.getByTestId("connection-expand-web"));
    fireEvent.doubleClick(within(shown("web")!).getByText("10.0.0.1:22"));
    expect(onConnect).not.toHaveBeenCalled();
    fireEvent.doubleClick(row("web"));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("leaves a right-click on its text to the app's Copy, and the selection of rows as it was", () => {
    function NoBrowserMenu() {
      return useNoBrowserMenu();
    }
    render(<NoBrowserMenu />);
    listOf([web]);
    fireEvent.click(screen.getByTestId("connection-expand-web"));
    const value = within(shown("web")!).getByText("10.0.0.1:22");
    window.getSelection()!.selectAllChildren(value);
    value.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
    act(() => void value.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    expect(screen.getByTestId("selection-menu-copy")).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy"]);
    expect(row("web")).not.toHaveAttribute("data-selected");
    // With nothing selected, a right-click there is the row's, as anywhere in it.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    window.getSelection()!.removeAllRanges();
    fireEvent.contextMenu(value);
    expect(screen.queryByTestId("selection-menu-copy")).toBeNull();
    expect(screen.getByRole("menu", { name: "Actions for web" })).toBeInTheDocument();
  });

  it("has no triangle in a tile, where Right moves to the next tile", async () => {
    list("tile");
    expect(screen.queryByTestId("connection-expand-web")).toBeNull();
    act(() => row("web").focus());
    await act(async () => void fireEvent.keyDown(row("web"), { key: "ArrowRight" }));
    expect(document.activeElement).toBe(row("db"));
  });

  it("leaves Right with a modifier to others", () => {
    listOf([web]);
    fireEvent.keyDown(row("web"), { key: "ArrowRight", metaKey: true });
    expect(shown("web")).toBeNull();
  });

  it("says a session log or auto-reconnect turned off, and nothing a port forward does not use", () => {
    expect(connectionDetails({ ...web, log_session: false, auto_reconnect: true }, credentials)).toEqual(
      expect.arrayContaining([["Session log", "Off"], ["Auto-reconnect", "On"]]),
    );
    const labels = connectionDetails({ ...socks, folder: "x", keepalive_interval: 5, log_session: true, extra_args: "-v" } as Connection, credentials).map(([l]) => l);
    expect(labels).toEqual(["Type", "Forward", "SSH server", "SSH server credential"]);
  });
});
