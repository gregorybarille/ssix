import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { Sidebar } from "@/components/app/Sidebar";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useUpdateStore } from "@/store/useUpdateStore";
import { useSettingsStore } from "@/store/useSettingsStore";

describe("Sidebar", () => {
  it("renders nav items", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Connections" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Credentials" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Git Sync/ })).toBeInTheDocument();
  });

  it("highlights the active nav item", () => {
    render(<Sidebar active="credentials" onNavigate={vi.fn()} />);
    const credBtn = screen.getByRole("button", { name: "Credentials" });
    expect(credBtn.className).toContain("bg-accent");
  });

  it("calls onNavigate when clicking a nav item", () => {
    const onNavigate = vi.fn();
    render(<Sidebar active="connections" onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole("button", { name: "Credentials" }));
    expect(onNavigate).toHaveBeenCalledWith("credentials");
  });

  it("shows from any view that a login prompt is waiting, also to a screen reader", () => {
    useAuthPromptStore.setState({ prompts: {} });
    render(<Sidebar active="connections" onNavigate={vi.fn()} terminalCount={1} />);
    expect(screen.queryByTestId("nav-terminals-waiting")).toBeNull();
    expect(screen.getByTestId("nav-terminals")).toHaveAccessibleName("Terminals, 1 active");

    act(() =>
      useAuthPromptStore.getState().receive("pane", {
        kind: "auth_prompt",
        prompt_id: "p1",
        host: "h:22",
        username: "me",
        instructions: "",
        prompts: [{ text: "Code: ", echo: false }],
      }),
    );
    expect(screen.getByTestId("nav-terminals-waiting")).toBeInTheDocument();
    expect(screen.getByTestId("nav-terminals")).toHaveAccessibleName(
      "Terminals, 1 active, login prompt waiting",
    );

    act(() =>
      useAuthPromptStore.getState().receive("pane", { kind: "auth_prompt_closed", prompt_id: "p1" }),
    );
    expect(screen.queryByTestId("nav-terminals-waiting")).toBeNull();
  });

  it("shows from any view that a long command finished, until its tab is seen", () => {
    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [{ sessionId: "s1", connectionName: "web" }] }],
      activeTabId: "t1",
    });
    render(<Sidebar active="connections" onNavigate={vi.fn()} terminalCount={1} />);
    expect(screen.queryByTestId("nav-terminals-finished")).toBeNull();
    act(() => useTerminalsStore.getState().noteCommandFinished("s1"));
    expect(screen.getByTestId("nav-terminals-finished")).toBeInTheDocument();
    expect(screen.getByTestId("nav-terminals")).toHaveAccessibleName("Terminals, 1 active, command finished");
    act(() => useTerminalsStore.getState().clearCommandFinished("t1"));
    expect(screen.queryByTestId("nav-terminals-finished")).toBeNull();
  });

  it("keeps the terminal icon in its place, greyed out, when terminalCount is 0", () => {
    const onNavigate = vi.fn();
    const ids = () =>
      Array.from(
        screen.getByRole("navigation", { name: "Primary" }).querySelectorAll("button[data-testid^='nav-']"),
      ).map((b) => (b as HTMLElement).dataset.testid);
    const { rerender } = render(<Sidebar active="connections" onNavigate={onNavigate} terminalCount={0} />);
    const terminals = screen.getByTestId("nav-terminals");
    expect(terminals).toHaveAttribute("aria-disabled", "true");
    expect(terminals).toHaveAccessibleName("Terminals, none open");
    fireEvent.click(terminals);
    expect(onNavigate).not.toHaveBeenCalled();
    // Opening a terminal changes no button's place: Terminals had its own already.
    const before = ids();
    expect(before[0]).toBe("nav-terminals");
    rerender(<Sidebar active="connections" onNavigate={onNavigate} terminalCount={1} />);
    expect(ids()).toEqual(before);
    expect(screen.getByTestId("nav-terminals")).not.toHaveAttribute("aria-disabled");
  });

  it("greys out Files until something is open in it, but never while it is on screen", () => {
    const onNavigate = vi.fn();
    const files = () => screen.getByTestId("nav-files");
    const { rerender } = render(<Sidebar active="connections" onNavigate={onNavigate} />);
    expect(files()).toHaveAccessibleName("Files, none open");
    fireEvent.click(files());
    expect(onNavigate).not.toHaveBeenCalled();
    // Each of these outlasts leaving the view, so the button has to lead back.
    const idle = useSftpStore.getState();
    for (const open of [
      { sessionId: "s" },
      { connecting: true },
      { connectError: { code: "other", message: "refused" } },
      { transfers: [{ id: "t" }] },
      { edit: { path: "/a" } },
      { editOpening: true },
    ]) {
      act(() => useSftpStore.setState(open as never));
      expect(files()).not.toHaveAttribute("aria-disabled");
      act(() => useSftpStore.setState(idle, true));
      expect(files()).toHaveAttribute("aria-disabled", "true");
    }
    rerender(<Sidebar active="files" onNavigate={onNavigate} />);
    expect(files()).not.toHaveAttribute("aria-disabled");
  });

  it("puts Settings last, under the movable groups, with a dot while an update is out", () => {
    useUpdateStore.setState({ result: null });
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const buttons = Array.from(nav.querySelectorAll("button[data-testid^='nav-']"));
    expect(buttons[buttons.length - 1]).toHaveAttribute("data-testid", "nav-settings");
    expect(screen.queryByTestId("nav-settings-dot")).toBeNull();
    act(() =>
      useUpdateStore.setState({
        result: { current: "1.1.0", latest: "1.2.0", newer: true, url: "u", notes: "" },
      }),
    );
    expect(screen.getByTestId("nav-settings-dot")).toBeInTheDocument();
    expect(screen.getByTestId("nav-settings")).toHaveAccessibleName("Settings, update available");
    act(() => useUpdateStore.setState({ result: null }));
  });

  it("shows each button's name under its icon when the setting asks", () => {
    const before = useSettingsStore.getState().settings;
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const connections = screen.getByTestId("nav-connections");
    expect(connections).not.toHaveTextContent("Connections");
    act(() => useSettingsStore.setState({ settings: { ...before, sidebar_labels: true } }));
    expect(connections).toHaveTextContent("Connections");
    // The spoken name is the aria-label, once: the shown name is not read again.
    expect(connections).toHaveAccessibleName("Connections");
    act(() => useSettingsStore.setState({ settings: before }));
  });

  it("puts Snippets right above Credentials by default, both only managed there", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const bottom = within(screen.getByTestId("sidebar-bottom")).getAllByRole("button");
    expect(bottom.slice(0, 2).map((b) => b.dataset.testid)).toEqual(["nav-snippets", "nav-credentials"]);
  });

  it("shows terminal icon with badge when terminalCount > 0", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} terminalCount={3} />);
    const termBtn = screen.getByRole("button", { name: /^Terminals.*3 active/ });
    expect(termBtn).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });

  it("calls onNavigate with 'terminals' when clicking terminal icon", () => {
    const onNavigate = vi.fn();
    render(<Sidebar active="connections" onNavigate={onNavigate} terminalCount={2} />);
    fireEvent.click(screen.getByRole("button", { name: /^Terminals.*2 active/ }));
    expect(onNavigate).toHaveBeenCalledWith("terminals");
  });

  it("highlights terminal icon when active", () => {
    render(<Sidebar active="terminals" onNavigate={vi.fn()} terminalCount={1} />);
    const termBtn = screen.getByRole("button", { name: /^Terminals.*1 active/ });
    expect(termBtn.className).toContain("bg-accent");
  });

  it("shows git sync at the bottom with pending indicator support", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} gitPending />);
    expect(screen.getByRole("button", { name: /^Git Sync/ })).toBeInTheDocument();
  });

  it("exposes accessible names on nav buttons", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "Connections" })
    ).toBeInTheDocument();
  });

  it("includes badge count in the accessible name when active sessions exist", () => {
    render(
      <Sidebar active="connections" onNavigate={vi.fn()} terminalCount={3} />
    );
    expect(
      screen.getByRole("button", { name: /Terminals, 3 active/i })
    ).toBeInTheDocument();
  });

  it("marks the active item with aria-current", () => {
    render(<Sidebar active="credentials" onNavigate={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "Credentials" })
    ).toHaveAttribute("aria-current", "page");
  });

  /*
   * Prior implementation buried "(pending changes)" inside
   * an aria-hidden parent, so AT users had no way to distinguish a
   * dirty git state from a clean one. The dot must contribute to the
   * button's accessible name.
   */
  it("includes 'pending changes' in the accessible name when gitPending is true", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} gitPending />);
    expect(
      screen.getByRole("button", { name: /Git Sync, pending changes/i }),
    ).toBeInTheDocument();
  });

  it("does NOT mention pending changes when gitPending is false", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const btn = screen.getByRole("button", { name: "Git Sync" });
    expect(btn.getAttribute("aria-label")).toBe("Git Sync");
  });

  it("renders nav buttons inside a labeled <nav> landmark", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    // <nav> elements have implicit role="navigation"
    expect(
      screen.getByRole("navigation", { name: /primary/i }),
    ).toBeInTheDocument();
  });

  it("uses type=button on nav buttons (defensive vs implicit form submit)", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const btn = screen.getByRole("button", { name: "Connections" });
    expect(btn).toHaveAttribute("type", "button");
  });

  /*
   * The outer <aside> previously also
   * carried aria-label="Primary navigation" while the inner <nav>
   * was labelled "Primary". Both ended up in the AT landmark list
   * as essentially the same item (one as 'complementary', one as
   * 'navigation'). The <aside> is purely a visual wrapper; only
   * the <nav> is the meaningful landmark. Pin that exactly one
   * landmark named 'Primary' is exposed.
   */
  it("exposes a single Primary navigation landmark (no duplicate complementary label)", () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} />);
    const navMatches = screen.getAllByRole("navigation", { name: /primary/i });
    expect(navMatches).toHaveLength(1);
    // The <aside> wrapper (role=complementary) must NOT carry the
    // same accessible name; otherwise AT users see two adjacent
    // landmarks for the same control strip.
    const complementary = screen.queryByRole("complementary", {
      name: /primary/i,
    });
    expect(complementary).toBeNull();
  });

  it("names each view and says what it is for in a tooltip on focus", async () => {
    render(<Sidebar active="connections" onNavigate={vi.fn()} terminalCount={1} />);
    const cases: [string, RegExp][] = [
      ["nav-connections", /saved hosts/],
      ["nav-forwards", /ssh -L/],
      ["nav-credentials", /SSH keys/],
      ["nav-snippets", /Saved commands/],
      ["nav-logs", /app and your connections/],
      ["nav-terminals", /terminals you have open/],
      ["nav-git-sync", /git repository/],
    ];
    for (const [testId, hint] of cases) {
      const button = screen.getByTestId(testId);
      act(() => button.focus());
      const tooltip = await screen.findByTestId(`${testId}-tooltip`);
      expect(within(tooltip).getByText(hint)).toBeInTheDocument();
      act(() => button.blur());
    }
    // The tooltip adds a visible name; the accessible name stays the label.
    expect(screen.getByRole("button", { name: "Port forwards" })).toBeInTheDocument();
  });
});
