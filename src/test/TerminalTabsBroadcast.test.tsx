import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TerminalTabs,
  type TerminalSession,
  type TerminalTab,
} from "@/components/TerminalTabs";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";
import { terminalTabsCallbacks } from "./terminalTabsCallbacks";

vi.mock("@/components/Terminal", () => ({
  Terminal: ({
    sessionId,
    isVisible,
    connection,
  }: {
    sessionId: string;
    isVisible: boolean;
    connection?: Connection;
  }) => (
    <div
      data-testid={`terminal-${sessionId}`}
      data-visible={isVisible}
      data-scheme={connection?.color_scheme ?? ""}
    />
  ),
}));
const callbacks = terminalTabsCallbacks();

const live = (sessionId: string): TerminalSession => ({ sessionId, connectionName: sessionId });
const split = (panes: TerminalSession[], broadcast = false): TerminalTab => ({
  id: "t1",
  panes,
  broadcast: broadcast ? 1 : undefined,
});

function renderTabs(tabs: TerminalTab[], hidden = false) {
  useTerminalsStore.setState({ tabs, activeTabId: tabs[0].id });
  return render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId={tabs[0].id} hidden={hidden} />);
}

const toggle = () => screen.getByTestId("broadcast-toggle");

beforeEach(() => {
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
  useConnectionsStore.setState({ connections: [] });
});

describe("the broadcast toggle", () => {
  it("is off by default, with nothing telling otherwise", () => {
    renderTabs([split([live("a"), live("b")])]);
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(toggle()).toHaveTextContent("Broadcast");
    expect(toggle()).toBeEnabled();
    expect(screen.queryByTestId("broadcast-indicator")).toBeNull();
    expect(screen.getByRole("tab").getAttribute("aria-label")).not.toContain("broadcasting");
  });

  it("is not shown with a single pane open, where it would do nothing", () => {
    renderTabs([{ id: "t1", panes: [live("a")] }]);
    expect(screen.queryByTestId("broadcast-toggle")).toBeNull();
  });

  it("stays while on, even with no other pane left, so it can be turned off", () => {
    renderTabs([{ id: "t1", panes: [live("a")], broadcast: 1 }]);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
  });

  it("shows on a tab of one pane beside another tab, and counts the panes of every tab in the group", () => {
    renderTabs([
      { id: "t1", panes: [live("a")], broadcast: 1 },
      { ...split([live("b"), { ...live("c"), ended: true }], true), id: "t2" },
      { id: "t3", panes: [live("d")] },
    ]);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    expect(toggle()).toHaveTextContent("Typing in 2 of 3 panes");
  });

  it("does not offer a tag that no tab carries in every pane, which would quietly stop broadcast", () => {
    const prod: Connection = { id: "cp", name: "cp", host: "h", port: 22, type: "direct", tags: ["prod"] };
    const plain: Connection = { id: "cq", name: "cq", host: "h", port: 22, type: "direct" };
    renderTabs([
      split([{ ...live("a"), connection: prod }, { ...live("b"), connection: plain }]),
      { id: "t2", panes: [live("c")], broadcast: 1 },
    ]);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.getByRole("menuitem", { name: "Broadcast in tabs tagged prod" })).toBeDisabled();
  });

  it("sets the group from a tab's menu: all tabs, the tabs of a tag, or none", async () => {
    const tagged = (id: string, tags: string[]): Connection => ({ id, name: id, host: "h", port: 22, type: "direct", tags });
    useConnectionsStore.setState({ connections: [tagged("ca", ["Prod"]), tagged("cb", ["prod", "eu"]), tagged("cc", [])] });
    const pane = (sessionId: string, connection: Connection): TerminalSession => ({ ...live(sessionId), connection });
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [pane("a", tagged("ca", ["Prod"]))] },
        { id: "t2", panes: [pane("b", tagged("cb", []))] },
        { id: "t3", panes: [pane("c", tagged("cc", []))] },
        // Half tagged: the tag would send to its untagged pane too, so it stays out.
        { ...split([pane("d", tagged("ca", [])), pane("e", tagged("cc", []))]), id: "t4" },
      ],
      activeTabId: "t1",
    });
    // As the app has it: the tabs come from the store, so the menu sees each change.
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const group = () => useTerminalsStore.getState().tabs.filter((t) => t.broadcast).map((t) => t.id);
    const menu = async (index: number, name: string, expected: string[]) => {
      fireEvent.contextMenu(screen.getAllByRole("tab")[index]);
      fireEvent.click(screen.getByRole("menuitem", { name }));
      await waitFor(() => expect(group()).toEqual(expected));
    };

    // The tag as the connection has it now, matched ignoring case.
    await menu(0, "Broadcast in tabs tagged Prod", ["t1", "t2"]);
    await menu(2, "Broadcast in all tabs", ["t1", "t2", "t3", "t4"]);
    await menu(2, "Stop broadcasting in this tab", ["t1", "t2", "t4"]);
    await menu(1, "Stop broadcast in every tab", []);
  });

  it("lists the open tabs beside it, to tick the ones that receive, and stays open meanwhile", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")] },
        { ...split([live("b"), live("c")]), id: "t2" },
        { id: "t3", panes: [live("d")] },
      ],
      activeTabId: "t1",
    });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const group = () => useTerminalsStore.getState().tabs.filter((t) => t.broadcast).map((t) => t.id);
    // From the keyboard: jsdom has no pointer events for the menu to open on.
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    // Named by the button it hangs from.
    const menu = screen.getByRole("menu", { name: "Choose the tabs to broadcast in" });
    const items = () => within(menu).getAllByRole("menuitemcheckbox");
    // Each tab under the name its tab has, the one on screen marked.
    expect(items().map((item) => item.textContent)).toEqual(["a (this tab)", "b | c", "d"]);
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);

    await userEvent.click(items()[1]);
    await userEvent.click(items()[2]);
    expect(group()).toEqual(["t2", "t3"]);
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true", "true"]);
    await userEvent.click(items()[2]);
    expect(group()).toEqual(["t2"]);

    await userEvent.click(within(menu).getByRole("menuitem", { name: "All tabs" }));
    expect(group()).toEqual(["t1", "t2", "t3"]);
    // Still there to go on from with the arrows: greyed out, it would drop the keyboard.
    expect(within(menu).getByRole("menuitem", { name: "All tabs" })).not.toHaveAttribute("aria-disabled");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "No tab" }));
    expect(group()).toEqual([]);
    expect(screen.getByRole("menu")).toBe(menu);
  });

  it("offers a new group made of saved connections, where the window opens connections", async () => {
    const tabs = [split([live("a"), live("b")])];
    useTerminalsStore.setState({ tabs, activeTabId: "t1" });
    const onNewTab = vi.fn();
    const view = render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" onNewTab={onNewTab} />);
    const openList = () => {
      const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
      arrow.focus();
      fireEvent.keyDown(arrow, { key: "Enter" });
    };
    openList();
    // Outside a group there is none to add to.
    expect(screen.queryByRole("menuitem", { name: "Add saved connections to this group…" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "New group from saved connections…" }));
    expect(onNewTab).toHaveBeenCalledExactlyOnceWith("broadcast", undefined);
    // A detached window opens no connections: no such item there.
    view.rerender(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" onNewTab={undefined} />);
    openList();
    expect(screen.getByRole("menuitem", { name: "No tab" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /saved connections/ })).toBeNull();
  });

  it("tells two groups apart, and acts on the group of the tab on screen", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1 },
        { id: "t2", panes: [live("b")], broadcast: 2 },
        { id: "t3", panes: [live("c")], broadcast: 2 },
        { id: "t4", panes: [live("d")] },
      ],
      activeTabId: "t2",
    });
    const onNewTab = vi.fn();
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t2" onNewTab={onNewTab} />;
    }
    render(<FromStore />);
    const groups = () => useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0);

    // The button counts its own group; each tab says which group it is in.
    expect(toggle()).toHaveTextContent("Group 2: 2 of 2 panes");
    expect(screen.getAllByRole("tab")[0]).toHaveAccessibleName(/broadcasting input, group 1/);
    expect(screen.getAllByRole("tab")[2]).toHaveAccessibleName(/broadcasting input, group 2/);
    expect(screen.getAllByTestId("terminal-tab-broadcast-group").map((n) => n.textContent)).toEqual(["1", "2", "2"]);

    // The list is about group 2, and says so in its name: its tabs are ticked, a tab of group 1 says which.
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in, group 2" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    expect(screen.getByRole("menu", { name: "Choose the tabs to broadcast in, group 2" })).toBeInTheDocument();
    const items = () => screen.getAllByRole("menuitemcheckbox");
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true", "true", "false"]);
    expect(items()[0]).toHaveTextContent("(group 1)");
    // This tab unticked, the list stays about group 2: the next tick lands there, not in group 1.
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([1, 0, 2, 0]);
    await userEvent.click(items()[3]);
    expect(groups()).toEqual([1, 0, 2, 2]);
    // "No tab" ends this group, not the other, however often it is pressed.
    await userEvent.click(screen.getByRole("menuitem", { name: "No tab" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "No tab" }));
    expect(groups()).toEqual([1, 0, 0, 0]);
    // Ticked again, a tab is back in the group the list is about.
    await userEvent.click(items()[2]);
    expect(groups()).toEqual([1, 0, 2, 0]);
  });

  it("forgets the group its list was about when the control goes away with the list open", async () => {
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("a")], broadcast: 2 }], activeTabId: "t1" });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    // The last tab of the group out: nothing to reach, so the control is gone.
    await userEvent.click(screen.getByRole("menuitem", { name: "No tab" }));
    await waitFor(() => expect(screen.queryByTestId("broadcast-toggle")).toBeNull());
    act(() =>
      useTerminalsStore.setState({
        tabs: [
          { id: "t1", panes: [live("a")], broadcast: 1 },
          { id: "t2", panes: [live("b")], broadcast: 1 },
          { id: "t3", panes: [live("c")], broadcast: 3 },
        ],
      }),
    );
    expect(screen.getByRole("button", { name: "Choose the tabs to broadcast in, group 1" })).toBeInTheDocument();
  });

  it("says which group the button would join, on a tab outside every group", () => {
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [live("a")], broadcast: 1 },
      { id: "t2", panes: [live("b")], broadcast: 2 },
      { id: "t3", panes: [live("c")], broadcastWas: 2 },
      { id: "t4", panes: [live("d")] },
    ];
    useTerminalsStore.setState({ tabs, activeTabId: "t4" });
    const view = render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t4" />);
    // Never in a group: the first there is.
    expect(toggle()).toHaveTextContent("Broadcast in group 1");
    // Out of group 2 a moment ago: back there.
    view.rerender(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t3" />);
    expect(toggle()).toHaveTextContent("Broadcast in group 2");
    // Its menu names the group too.
    fireEvent.contextMenu(screen.getAllByRole("tab")[2]);
    expect(screen.getByRole("menuitem", { name: "Broadcast in this tab, group 2" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(toggle());
    expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0)).toEqual([1, 2, 2, 0]);
  });

  it("offers to add saved connections to the group of the tab on screen", async () => {
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [live("a")], broadcast: 1 },
      { id: "t2", panes: [live("b")], broadcast: 2 },
    ];
    useTerminalsStore.setState({ tabs, activeTabId: "t2" });
    const onNewTab = vi.fn();
    render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t2" onNewTab={onNewTab} />);
    const arrow = screen.getByRole("button", { name: /^Choose the tabs to broadcast in/ });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Add saved connections to this group…" }));
    expect(onNewTab).toHaveBeenCalledExactlyOnceWith("broadcast", 2);
  });

  it("makes the tabs of a tag a group beside the one there is, from a tab outside it", async () => {
    const tagged = (id: string, tags: string[]): Connection => ({ id, name: id, host: "h", port: 22, type: "direct", tags });
    useConnectionsStore.setState({ connections: [tagged("ca", []), tagged("cb", ["web"]), tagged("cc", ["web"])] });
    const pane = (sessionId: string, connection: Connection): TerminalSession => ({ ...live(sessionId), connection });
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [pane("a", tagged("ca", [])), live("x")], broadcast: 1 },
      { id: "t2", panes: [pane("b", tagged("cb", ["web"]))] },
      { id: "t3", panes: [pane("c", tagged("cc", ["web"]))] },
    ];
    useTerminalsStore.setState({ tabs, activeTabId: "t1" });
    render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Broadcast in tabs tagged web" }));
    await waitFor(() =>
      expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0)).toEqual([1, 2, 2]),
    );
  });

  it("offers all tabs while they are in different groups, and makes them one", async () => {
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [live("a")], broadcast: 2 },
      { id: "t2", panes: [live("b")], broadcast: 3 },
    ];
    useTerminalsStore.setState({ tabs, activeTabId: "t1" });
    render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    const all = screen.getByRole("menuitem", { name: "Broadcast in all tabs" });
    expect(all).toBeEnabled();
    fireEvent.click(all);
    await waitFor(() => expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast)).toEqual([1, 1]));
  });

  it("explains itself on focus", async () => {
    renderTabs([split([live("a"), live("b")])]);
    fireEvent.focus(toggle());
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Send what you type in this tab to every tab with broadcast on",
    );
  });

  it("calls the store for the active tab", () => {
    renderTabs([split([live("a"), live("b")])]);
    fireEvent.click(toggle());
    expect(useTerminalsStore.getState().tabs[0].broadcast).toBe(1);
  });

  it("is hard to miss while on: the button, a frame around the panes and the tab say so", () => {
    renderTabs([split([live("a"), live("b")], true)]);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    expect(toggle()).toHaveTextContent("Typing in 2 of 2 panes");
    expect(screen.getByTestId("broadcast-indicator")).toBeInTheDocument();
    expect(screen.getByRole("tab").getAttribute("aria-label")).toContain("broadcasting input");
  });

  it("counts only the panes actually receiving", () => {
    const dropped: TerminalSession = {
      ...live("b"),
      reconnect: { phase: "waiting", attempt: 1, maxAttempts: 5, retryAt: 0, message: "gone" },
    };
    renderTabs([split([live("a"), dropped], true)]);
    expect(toggle()).toHaveTextContent("Typing in 1 of 2 panes");
  });

  it("says which pane a paste did not go to, only while on", () => {
    const skipped = () => screen.getByTestId("broadcast-skipped");
    const view = renderTabs([{ ...split([live("a"), live("b")], true), broadcastSkipped: ["b"] }]);
    expect(skipped()).toHaveTextContent("Paste not sent to b");
    expect(skipped()).toHaveAttribute("role", "status");

    view.unmount();
    renderTabs([{ ...split([live("a"), live("b")], false), broadcastSkipped: ["b"] }]);
    expect(skipped()).toBeEmptyDOMElement();
  });

  it("says so on a broadcasting tab that is not the active one", () => {
    const background = { ...split([live("c"), live("d")], true), id: "t2" };
    renderTabs([{ id: "t1", panes: [live("a")] }, background]);
    const [, second] = screen.getAllByRole("tab");
    expect(second.getAttribute("aria-label")).toContain("broadcasting input");
  });
});

describe("TerminalTabs hidden", () => {
  it("keeps every terminal mounted and marks none of them visible", () => {
    const view = renderTabs([split([live("a"), live("b")])], true);
    expect(screen.getByTestId("terminal-a").dataset.visible).toBe("false");
    expect(screen.getByTestId("terminal-b").dataset.visible).toBe("false");
    expect(view.container.firstElementChild).toHaveStyle({ display: "none" });

    view.rerender(
      <TerminalTabs
        {...callbacks}
        tabs={[split([live("a"), live("b")])]}
        activeTabId="t1"
        hidden={false}
      />,
    );
    expect(screen.getByTestId("terminal-a").dataset.visible).toBe("true");
    expect(screen.getByTestId("terminal-b").dataset.visible).toBe("true");
    expect(view.container.firstElementChild).not.toHaveStyle({ display: "none" });
  });
});

describe("a pane's look", () => {
  const opened: Connection = { id: "c1", name: "web", host: "h", port: 22, type: "direct" };

  it("follows an edit saved after the pane opened", () => {
    useConnectionsStore.setState({ connections: [{ ...opened, color_scheme: "nord" }] });
    renderTabs([{ id: "t1", panes: [{ ...live("a"), connection: opened }] }]);
    expect(screen.getByTestId("terminal-a").dataset.scheme).toBe("nord");
  });

  it("keeps the connection it opened with once that connection is deleted", () => {
    renderTabs([
      {
        id: "t1",
        panes: [{ ...live("a"), connection: { ...opened, color_scheme: "dracula" } }],
      },
    ]);
    expect(screen.getByTestId("terminal-a").dataset.scheme).toBe("dracula");
  });
});
