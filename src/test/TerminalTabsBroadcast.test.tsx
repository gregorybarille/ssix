import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  TerminalTabs,
  type TerminalSession,
  type TerminalTab,
} from "@/components/terminal/TerminalTabs";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";
import { terminalTabsCallbacks } from "./terminalTabsCallbacks";

vi.mock("@/components/terminal/Terminal", () => ({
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

  it("is greyed out with a single pane open, where it would do nothing", () => {
    renderTabs([{ id: "t1", panes: [live("a")] }]);
    expect(screen.getByTestId("broadcast-toggle")).toBeDisabled();
  });

  it("starts between the two tabs there are, at one press", () => {
    renderTabs([
      { id: "t1", panes: [live("a")] },
      { id: "t2", panes: [live("b")] },
    ]);
    fireEvent.click(toggle());
    expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast)).toEqual([1, 1]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens its list with this tab ticked when which tabs is not plain, and starts at the second tick", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")] },
        { id: "t2", panes: [live("b")] },
        { id: "t3", panes: [live("c")] },
      ],
      activeTabId: "t2",
    });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t2" />;
    }
    render(<FromStore />);
    const groups = () => useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0);
    const items = () => screen.getAllByRole("menuitemcheckbox");
    const ticks = () => items().map((item) => item.getAttribute("aria-checked"));

    // One pane alone is no broadcast: the press sends nothing anywhere, and asks which tabs.
    fireEvent.click(toggle());
    expect(groups()).toEqual([0, 0, 0]);
    expect(ticks()).toEqual(["false", "true", "false"]);
    expect(screen.getByTestId("broadcast-pick-hint")).toHaveTextContent("Tick the tabs: two panes or more");
    // No group is on: there is none to start another beside.
    expect(screen.queryByRole("menuitem", { name: "Start another group with this tab" })).toBeNull();
    await userEvent.click(items()[2]);
    expect(groups()).toEqual([0, 1, 1]);
    expect(screen.queryByTestId("broadcast-pick-hint")).toBeNull();

    // Unticked down to one, the group ends; the tab still ticked waits for another.
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([0, 0, 0]);
    expect(ticks()).toEqual(["false", "false", "true"]);
    await userEvent.click(items()[0]);
    expect(groups()).toEqual([1, 0, 1]);

    // A tick left waiting is forgotten with the list.
    await userEvent.click(items()[0]);
    expect(ticks()).toEqual(["false", "false", "true"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    expect(ticks()).toEqual(["false", "false", "false"]);
    expect(groups()).toEqual([0, 0, 0]);

    // "Stop broadcasting in this group" leaves no tick waiting behind it.
    await userEvent.click(items()[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Stop broadcasting in this group" }));
    expect(ticks()).toEqual(["false", "false", "false"]);
  });

  it("does not put a tab whose group ended in another group at one press: it lists that group, for the tab to be ticked", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1 },
        { id: "t2", panes: [live("b")], broadcast: 1 },
        { id: "t3", panes: [live("c")], broadcast: 2 },
        { id: "t4", panes: [live("d")], broadcast: 2 },
        { id: "t5", panes: [live("e")], broadcast: 2 },
      ],
      activeTabId: "t1",
    });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const groups = () => useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0);
    const items = () => screen.getAllByRole("menuitemcheckbox");
    const ticks = () => items().map((item) => item.getAttribute("aria-checked"));
    const close = async () => {
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };

    // The list, opened on group 1 and unticked down to nothing, stays about it. A first tick on
    // a tab of group 2 changes nothing yet: that tab goes on in its group.
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in, group 1" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    await userEvent.click(items()[1]);
    await userEvent.click(items()[0]);
    expect(groups()).toEqual([0, 0, 2, 2, 2]);
    await userEvent.click(items()[2]);
    expect(groups()).toEqual([0, 0, 2, 2, 2]);
    expect(ticks()).toEqual(["false", "false", "true", "false", "false"]);
    await userEvent.click(items()[2]);
    // The pair again, under its number.
    await userEvent.click(items()[0]);
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([1, 1, 2, 2, 2]);
    await close();

    // Taken out of a group of two, which ends it: the tooltip said so.
    fireEvent.focus(toggle());
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Click to take this tab out, which ends it: one pane alone is no broadcast.",
    );
    fireEvent.click(toggle());
    expect(groups()).toEqual([0, 0, 2, 2, 2]);

    // Pressed again, it is not put in group 2, whose tabs it never typed in. The button says
    // it lists, and does: the tabs of the group that is on, this one to tick.
    expect(toggle()).toHaveTextContent("Broadcast");
    expect(toggle()).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.blur(toggle());
    fireEvent.focus(toggle());
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Lists the tabs with broadcast on, to tick this one in or start another group with it: it was last in another group. The arrow",
    );
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.queryByRole("menuitem", { name: "Broadcast in this tab" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(toggle());
    expect(groups()).toEqual([0, 0, 2, 2, 2]);
    expect(screen.queryByTestId("broadcast-pick-hint")).toBeNull();
    expect(ticks()).toEqual(["false", "false", "true", "true", "true"]);

    // From there, its own group again beside that one: the list turns to it, this tab ticked.
    await userEvent.click(screen.getByRole("menuitem", { name: "Start another group with this tab" }));
    expect(screen.getByTestId("broadcast-pick-hint")).toBeInTheDocument();
    expect(ticks()).toEqual(["true", "false", "false", "false", "false"]);
    expect(groups()).toEqual([0, 0, 2, 2, 2]);
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([1, 1, 2, 2, 2]);
    // In a group, there is no other to start from here.
    expect(screen.queryByRole("menuitem", { name: "Start another group with this tab" })).toBeNull();
    await close();

    // Or the group that is on: out again, the list again, and this tab ticked in it.
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(ticks()).toEqual(["false", "false", "true", "true", "true"]);
    await userEvent.click(items()[0]);
    expect(groups()).toEqual([2, 0, 2, 2, 2]);
  });

  it("starts a second group of open tabs from a tab outside the one that is on, under a number of its own", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1 },
        { id: "t2", panes: [live("b")], broadcast: 1 },
        // Taken out of group 1, which is still on: another group is not that one again.
        { id: "t3", panes: [live("c")], broadcastWas: 1 },
        { id: "t4", panes: [live("d")] },
      ],
      activeTabId: "t3",
    });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t3" />;
    }
    render(<FromStore />);
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    const another = () => screen.getByRole("menuitem", { name: "Start another group with this tab" });
    await userEvent.click(another());
    // Still there, where the keyboard is.
    expect(another()).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("menuitemcheckbox")[3]);
    expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0)).toEqual([1, 1, 2, 2]);
  });

  it("starts a split tab's own group at once beside the one that is on, with nothing left to tick", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a"), live("a2")] },
        { id: "t2", panes: [live("b")], broadcast: 1 },
        { id: "t3", panes: [live("c")], broadcast: 1 },
      ],
      activeTabId: "t1",
    });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Start another group with this tab" }));
    expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0)).toEqual([2, 1, 1]);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("says in its tooltip what a press does when there is no group to join", async () => {
    const view = renderTabs([
      { id: "t1", panes: [live("a")] },
      { id: "t2", panes: [live("b")] },
    ]);
    fireEvent.focus(toggle());
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Send what you type in this tab to the other tab, and its typing here, for example",
    );
    expect(toggle()).not.toHaveAttribute("aria-haspopup");
    view.unmount();
    renderTabs([
      { id: "t1", panes: [live("a")] },
      { id: "t2", panes: [live("b")] },
      { id: "t3", panes: [live("c")] },
    ]);
    fireEvent.focus(toggle());
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Tick the tabs that get what you type in any of them, for example",
    );
    expect(toggle()).toHaveAttribute("aria-haspopup", "menu");
  });

  it("does not offer, in a tab's menu, a broadcast that would be one pane alone", () => {
    const web: Connection = { id: "cw", name: "cw", host: "h", port: 22, type: "direct", tags: ["web"] };
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [{ ...live("a"), connection: web }] },
      { id: "t2", panes: [live("b")] },
      { id: "t3", panes: [live("c")] },
    ];
    const view = renderTabs(tabs);
    const item = (name: string) => {
      fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
      return screen.queryByRole("menuitem", { name });
    };
    // No group to join, and three tabs: which ones is not for the menu to guess. One tab carries the tag.
    expect(item("Broadcast in this tab")).toBeNull();
    expect(item("Broadcast to tag web")).toBeNull();
    expect(item("Broadcast in all tabs")).toBeEnabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    // With one other tab it is the two of them; with one tab of one pane there is nothing to reach.
    view.rerender(<TerminalTabs {...callbacks} tabs={tabs.slice(0, 2)} activeTabId="t1" />);
    expect(item("Broadcast in this tab")).toBeEnabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    view.rerender(<TerminalTabs {...callbacks} tabs={tabs.slice(0, 1)} activeTabId="t1" />);
    expect(item("Broadcast in all tabs")).toBeNull();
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
      { id: "t2", panes: [live("c"), live("d")], broadcast: 1 },
    ]);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.queryByRole("menuitem", { name: "Broadcast to tag prod" })).toBeNull();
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
    await menu(0, "Broadcast to tag Prod", ["t1", "t2"]);
    await menu(2, "Broadcast in all tabs", ["t1", "t2", "t3", "t4"]);
    await menu(2, "Stop broadcasting in this tab", ["t1", "t2", "t4"]);
    await menu(1, "Stop broadcasting in all tabs", []);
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

    await userEvent.click(within(menu).getByRole("menuitem", { name: "Broadcast in all tabs" }));
    expect(group()).toEqual(["t1", "t2", "t3"]);
    // Still there to go on from with the arrows: greyed out, it would drop the keyboard.
    expect(within(menu).getByRole("menuitem", { name: "Broadcast in all tabs" })).not.toHaveAttribute("aria-disabled");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Stop broadcasting in this group" }));
    expect(group()).toEqual([]);
    expect(screen.getByRole("menu")).toBe(menu);
  });

  it("offers a new group made of saved connections, where the window opens connections", async () => {
    const tabs = [split([live("a"), live("b")])];
    useTerminalsStore.setState({ tabs, activeTabId: "t1" });
    const onNewTab = vi.fn();
    const saved = (id: string) => ({ id, name: id, host: id, port: 22, type: "direct" }) as Connection;
    useConnectionsStore.setState({ connections: [saved("c1"), saved("c2")] });
    onTestFinished(() => useConnectionsStore.setState({ connections: [] }));
    const view = render(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" onNewTab={onNewTab} />);
    const openList = () => {
      const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
      arrow.focus();
      fireEvent.keyDown(arrow, { key: "Enter" });
    };
    openList();
    // Outside a group there is none to add to.
    expect(screen.queryByRole("menuitem", { name: "Add saved connections to this group…" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "New broadcast group…" }));
    expect(onNewTab).toHaveBeenCalledExactlyOnceWith("broadcast", undefined);
    // A detached window opens no connections: no such item there.
    view.rerender(<TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" onNewTab={undefined} />);
    openList();
    expect(screen.getByRole("menuitem", { name: "Stop broadcasting in this group" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /saved connections|New broadcast group/ })).toBeNull();
  });

  it("tells two groups apart, and acts on the group of the tab on screen", async () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a"), live("a2")], broadcast: 1 },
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
    // This tab unticked, one pane is left: group 2 ends, its other tab still ticked. The list
    // stays about group 2: the next tick starts it again, and lands in no other group.
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([1, 0, 0, 0]);
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false"]);
    await userEvent.click(items()[3]);
    expect(groups()).toEqual([1, 0, 2, 2]);
    // "Stop broadcasting in this group" ends this group, not the other, however often it is pressed.
    await userEvent.click(screen.getByRole("menuitem", { name: "Stop broadcasting in this group" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Stop broadcasting in this group" }));
    expect(groups()).toEqual([1, 0, 0, 0]);
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false"]);
    // Ticked again, two tabs are back in the group the list is about.
    await userEvent.click(items()[2]);
    await userEvent.click(items()[1]);
    expect(groups()).toEqual([1, 2, 2, 0]);
  });

  it("forgets the group its list was about when the control goes away with the list open", async () => {
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("a"), live("b")], broadcast: 2 }], activeTabId: "t1" });
    function FromStore() {
      const tabs = useTerminalsStore((state) => state.tabs);
      return <TerminalTabs {...callbacks} tabs={tabs} activeTabId="t1" />;
    }
    render(<FromStore />);
    const arrow = screen.getByRole("button", { name: "Choose the tabs to broadcast in" });
    arrow.focus();
    fireEvent.keyDown(arrow, { key: "Enter" });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    // A pane gone while the list is open: one is left, nothing to reach, so the control is gone.
    act(() => useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("a")] }] }));
    await waitFor(() => expect(screen.getByTestId("broadcast-toggle")).toBeDisabled());
    act(() =>
      useTerminalsStore.setState({
        tabs: [
          { id: "t1", panes: [live("a")], broadcast: 1 },
          { id: "t2", panes: [live("b")], broadcast: 1 },
          { id: "t3", panes: [live("c"), live("d")], broadcast: 3 },
        ],
      }),
    );
    expect(screen.getByRole("button", { name: "Choose the tabs to broadcast in, group 1" })).toBeInTheDocument();
  });

  it("says which group the button would join, on a tab outside every group", () => {
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [live("a"), live("a2")], broadcast: 1 },
      { id: "t2", panes: [live("b"), live("b2")], broadcast: 2 },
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
      { id: "t1", panes: [live("a"), live("a2")], broadcast: 1 },
      { id: "t2", panes: [live("b"), live("b2")], broadcast: 2 },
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Broadcast to tag web" }));
    await waitFor(() =>
      expect(useTerminalsStore.getState().tabs.map((t) => t.broadcast ?? 0)).toEqual([1, 2, 2]),
    );
  });

  it("offers all tabs while they are in different groups, and makes them one", async () => {
    const tabs: TerminalTab[] = [
      { id: "t1", panes: [live("a"), live("a2")], broadcast: 2 },
      { id: "t2", panes: [live("b"), live("b2")], broadcast: 3 },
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
    // Two panes in one tab, and no group: it says what a press starts.
    expect(await screen.findByTestId("broadcast-toggle-tooltip")).toHaveTextContent(
      "Send what you type in a pane of this tab to its other panes, for example",
    );
  });

  it("calls the store for the active tab", () => {
    renderTabs([split([live("a"), live("b")])]);
    fireEvent.click(toggle());
    expect(useTerminalsStore.getState().tabs[0].broadcast).toBe(1);
  });

  it("does not say that taking a split tab out of its own group leaves one pane", async () => {
    renderTabs([split([live("a"), live("b")], true)]);
    fireEvent.focus(toggle());
    const tooltip = await screen.findByTestId("broadcast-toggle-tooltip");
    expect(tooltip).toHaveTextContent("Click to take this tab out.");
    expect(tooltip).not.toHaveTextContent("which ends it");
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
