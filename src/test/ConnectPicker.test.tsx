import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { ConnectPicker } from "@/components/connections/ConnectPicker";
import { Connection, Credential } from "@/types";
import { useSettingsStore } from "@/store/useSettingsStore";
import { noteRecentConnection, recentConnectionIds } from "@/lib/recentConnections";

const conns: Connection[] = [
  { id: "1", name: "prod-api", host: "api.prod", port: 22, type: "direct", tags: ["production"] },
  { id: "2", name: "staging-api", host: "api.staging", port: 22, type: "direct", tags: ["staging"], credential_id: "cred1" },
  { id: "3", name: "db-bastion", host: "10.0.0.5", port: 22, type: "direct", tags: ["production", "db"] },
];

const creds: Credential[] = [
  { id: "cred1", name: "staging-key", username: "deploy", type: "password", password: "secret" },
];

describe("ConnectPicker (command palette)", () => {
  let onConnect: ReturnType<typeof vi.fn<(connection: Connection) => void>>;
  let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;

  beforeEach(() => {
    localStorage.clear();
    onConnect = vi.fn<(connection: Connection) => void>();
    onOpenChange = vi.fn<(open: boolean) => void>();
  });

  function open() {
    render(
      <ConnectPicker
        open
        onOpenChange={onOpenChange}
        connections={conns}
        credentials={creds}
        onConnect={onConnect}
      />,
    );
  }

  it("renders all connections by default", () => {
    open();
    expect(screen.getByText("prod-api")).toBeInTheDocument();
    expect(screen.getByText("staging-api")).toBeInTheDocument();
    expect(screen.getByText("db-bastion")).toBeInTheDocument();
  });

  const names = () => screen.getAllByRole("option").map((row) => row.getAttribute("data-name"));

  it("lists the connections opened last first, until a search", () => {
    for (const id of ["1", "deleted", "3"]) noteRecentConnection(id);
    open();
    expect(names()).toEqual(["db-bastion", "prod-api", "staging-api"]);
    expect(screen.getByRole("group", { name: "Recent" }).querySelectorAll('[role="option"]')).toHaveLength(2);
    const input = screen.getByRole("combobox", { name: /search connections/i });
    fireEvent.change(input, { target: { value: "production" } });
    expect(names()).toEqual(["prod-api", "db-bastion"]);
    expect(screen.queryByRole("group", { name: "Recent" })).toBeNull();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(conns[2]);
  });

  it("keeps the last five opened, each once, and survives a storage it cannot read", () => {
    for (const id of ["1", "2", "3", "4", "5", "6", "4"]) noteRecentConnection(id);
    expect(recentConnectionIds()).toEqual(["4", "6", "5", "3", "2"]);
    localStorage.setItem("ssix.connections.recent", "{nonsense");
    expect(recentConnectionIds()).toEqual([]);
  });

  it("shows the credential name for connections that reference one", () => {
    open();
    expect(screen.getByText(/staging-key/)).toBeInTheDocument();
  });

  it("leaves the addresses out when Show addresses is off, and still finds a connection by one", () => {
    const set = (show_addresses: boolean) =>
      act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, show_addresses } })));
    set(false);
    try {
      open();
      expect(screen.queryByText(/api\.prod|10\.0\.0\.5|staging-key/)).toBeNull();
      fireEvent.change(screen.getByRole("combobox", { name: /search connections/i }), { target: { value: "10.0.0.5" } });
      expect(names()).toEqual(["db-bastion"]);
      set(true);
      expect(screen.getByText("10.0.0.5")).toBeInTheDocument();
    } finally {
      set(true);
    }
  });

  it("renders an empty state when no connections are configured", () => {
    render(
      <ConnectPicker
        open
        onOpenChange={onOpenChange}
        connections={[]}
        credentials={[]}
        onConnect={onConnect}
      />,
    );
    expect(screen.getByText(/No connections configured yet/)).toBeInTheDocument();
  });

  it("does not render the search input when closed", () => {
    render(
      <ConnectPicker
        open={false}
        onOpenChange={onOpenChange}
        connections={conns}
        credentials={creds}
        onConnect={onConnect}
      />,
    );
    expect(screen.queryByRole("combobox", { name: /search connections/i })).toBeNull();
  });

  it("autofocuses the search input", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    expect(document.activeElement).toBe(input);
  });

  it("renders the search input with the focus-visible ring class", () => {
    /*
     * Pins the switch from a bare <input>
     * to the shared <Input> primitive. Without this, a future
     * drive-by edit could revert the search field and silently
     * drop the focus-visible ring (it has no border to fall back
     * on — the ring is the only focus indicator inside the
     * picker shell).
     */
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    expect(input.className).toMatch(/focus-visible:ring-2/);
  });

  it("suppresses browser history on the search input", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("autocorrect", "off");
    expect(input).toHaveAttribute("autocapitalize", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
  });

  it("filters by name, host, and tag tokens (AND semantics)", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    fireEvent.change(input, { target: { value: "production db" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("db-bastion");
  });

  it("ArrowDown / ArrowUp wrap and update aria-selected", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    let active = screen
      .getAllByRole("option")
      .find((o) => o.getAttribute("aria-selected") === "true");
    expect(active).toHaveTextContent("prod-api");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    active = screen
      .getAllByRole("option")
      .find((o) => o.getAttribute("aria-selected") === "true");
    expect(active).toHaveTextContent("staging-api");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    active = screen
      .getAllByRole("option")
      .find((o) => o.getAttribute("aria-selected") === "true");
    expect(active).toHaveTextContent("prod-api");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    active = screen
      .getAllByRole("option")
      .find((o) => o.getAttribute("aria-selected") === "true");
    expect(active).toHaveTextContent("db-bastion");
  });

  it("Enter calls onConnect with the active row and closes", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect).toHaveBeenCalledWith(conns[1]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Enter that confirms an IME composition chooses nothing", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    // WebKit fires the confirming keydown after compositionend, with keyCode 229.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onConnect).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("clicking a row connects to that row", () => {
    open();
    fireEvent.click(screen.getByText("prod-api"));
    expect(onConnect).toHaveBeenCalledWith(conns[0]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("aria-activedescendant points at the active row", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    expect(input.getAttribute("aria-activedescendant")).toBe("connect-picker-row-0");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe("connect-picker-row-1");
  });

  it("shows a no-matches message when query has no hits", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    fireEvent.change(input, { target: { value: "zzznomatch" } });
    expect(screen.getByText(/No matches for/)).toBeInTheDocument();
  });

  /*
   * P2-A8: WAI-ARIA 1.2 combobox pattern. The input must expose
   * role=combobox + aria-expanded reflecting whether the listbox is
   * actually rendered + aria-autocomplete=list. Without these AT
   * announces a plain textbox and never tells the user there's a
   * listbox of suggestions to navigate.
   */
  it("exposes the combobox role with aria-expanded reflecting listbox visibility", () => {
    open();
    const input = screen.getByRole("combobox", { name: /search connections/i });
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-controls", "connect-picker-list");
    fireEvent.change(input, { target: { value: "zzznomatch" } });
    // No matches => no listbox is rendered, so aria-expanded must flip.
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-controls");
  });

  /*
   * Hover/keyboard race regression.
   *
   * The previous implementation used `onMouseEnter` to update the
   * active row. Whenever ArrowUp/Down ran scrollIntoView on the
   * newly-active row, the rows under a stationary cursor moved,
   * which fires synthetic `mouseenter` events for whichever row
   * passed under the cursor — clobbering the keyboard's selection.
   *
   * The fix uses `pointermove` to track real pointer motion and
   * gates `pointerenter` on it. We assert here that synthesizing a
   * pointerenter WITHOUT a preceding pointermove does NOT change
   * the keyboard-driven selection.
   */
  it("hover does not clobber keyboard selection without pointer movement", () => {
    open();
    const input = screen.getByRole("combobox");
    // ArrowDown twice → row index 2 (db-bastion).
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      "connect-picker-row-2",
    );

    // Simulate the bug: the scroll moves a different row under the
    // (stationary) cursor, firing pointerenter on row 0 WITHOUT a
    // preceding pointermove. Selection must NOT change.
    const row0 = document.querySelector('[data-index="0"]')!;
    fireEvent.pointerEnter(row0);
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      "connect-picker-row-2",
    );

    // After a real pointermove, hover IS allowed to take over.
    const list = document.getElementById("connect-picker-list")!;
    fireEvent.pointerMove(list);
    fireEvent.pointerEnter(row0);
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      "connect-picker-row-0",
    );
  });
});

describe("ConnectPicker picking a broadcast group", () => {
  const forward = { id: "4", name: "tunnel", host: "gw", port: 22, type: "port_forward" } as Connection;

  function open() {
    const onConnect = vi.fn();
    const onConnectGroup = vi.fn<(connections: Connection[]) => void>();
    const onOpenChange = vi.fn();
    render(
      <ConnectPicker
        open
        onOpenChange={onOpenChange}
        connections={[...conns, forward]}
        credentials={creds}
        onConnect={onConnect}
        onConnectGroup={onConnectGroup}
      />,
    );
    return { onConnect, onConnectGroup, onOpenChange };
  }
  const row = (name: string) => screen.getByText(name).closest('[role="option"]')!;
  const button = () => screen.getByTestId("connect-picker-open-group");
  const picked = () => screen.getByTestId("connect-picker-picked");

  it("needs one tick only when the connections join a group that is there", () => {
    const onConnectGroup = vi.fn<(connections: Connection[]) => void>();
    render(
      <ConnectPicker
        open
        onOpenChange={vi.fn()}
        connections={conns}
        credentials={creds}
        onConnect={vi.fn()}
        onConnectGroup={onConnectGroup}
        joinsGroup
      />,
    );
    expect(screen.getByRole("dialog", { name: "Add to the Broadcast Group" })).toBeInTheDocument();
    expect(picked()).toHaveTextContent("Tick 1 or more");
    fireEvent.click(row("db-bastion"));
    expect(picked()).toHaveTextContent("1 ticked");
    expect(button()).toHaveTextContent(/^Add$/);
    fireEvent.click(button());
    expect(onConnectGroup).toHaveBeenCalledExactlyOnceWith([conns[2]]);
  });

  it("ticks rows instead of opening them, and leaves port forwards out", () => {
    const { onConnect, onOpenChange } = open();
    expect(screen.queryByText("tunnel")).toBeNull();
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-multiselectable", "true");
    expect(button()).toBeDisabled();
    expect(picked()).toHaveTextContent("Tick 2 or more");

    fireEvent.click(row("db-bastion"));
    // Enter ticks the highlighted row: the first one.
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(row("db-bastion")).toHaveAttribute("aria-selected", "true");
    expect(row("prod-api")).toHaveAttribute("aria-selected", "true");
    expect(row("staging-api")).toHaveAttribute("aria-selected", "false");
    expect(onConnect).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    // A second click takes the tick away again.
    fireEvent.click(row("db-bastion"));
    expect(row("db-bastion")).toHaveAttribute("aria-selected", "false");
    expect(button()).toBeDisabled();
  });

  it("leaves the keyboard in the search box when a row is ticked with the pointer", () => {
    open();
    // Prevented, so the press moves no focus: typing goes on filtering.
    expect(fireEvent.mouseDown(row("db-bastion"))).toBe(false);
  });

  it("opens the ticked ones together, in the list's order, keeping a tick whose row a search hid", () => {
    const { onConnectGroup, onOpenChange, onConnect } = open();
    fireEvent.click(row("db-bastion"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "staging" } });
    expect(screen.queryByText("db-bastion")).toBeNull();
    fireEvent.click(row("staging-api"));
    expect(picked()).toHaveTextContent("2 ticked");
    expect(button()).toHaveTextContent(/^Broadcast$/);

    fireEvent.click(button());
    expect(onConnectGroup).toHaveBeenCalledExactlyOnceWith([conns[1], conns[2]]);
    expect(onConnect).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("opens a new group of 8 at most, side by side; more is refused before anything opens", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, name: `many-${i}`, host: `m${i}`, port: 22, type: "direct" }) as Connection);
    const onConnectGroup = vi.fn<(connections: Connection[]) => void>();
    render(
      <ConnectPicker open onOpenChange={vi.fn()} connections={many} credentials={creds} onConnect={vi.fn()} onConnectGroup={onConnectGroup} />,
    );
    for (const conn of many) fireEvent.click(row(conn.name));
    expect(button()).toBeDisabled();
    expect(picked()).toHaveTextContent("8 at most side by side");
    fireEvent.click(row("many-0"));
    expect(picked()).toHaveTextContent("8 ticked");
    fireEvent.click(button());
    expect(onConnectGroup.mock.calls[0][0]).toHaveLength(8);
  });
});
