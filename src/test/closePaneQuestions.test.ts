import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalCloseRequests } from "@/hooks/useTerminalCloseRequests";
import type { TerminalTab } from "@/components/terminal/TerminalTabs";
import { useDialogsStore, type ClosePaneTarget } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";

const split = (id: string, ...sessionIds: string[]): TerminalTab => ({
  id,
  panes: sessionIds.map((sessionId) => ({ sessionId, connectionName: sessionId })),
});
const pane = (sessionId: string): ClosePaneTarget => ({ kind: "pane", sessionId, name: sessionId });
const tab = (tabId: string): ClosePaneTarget => ({ kind: "tab", tabId, name: tabId });

const dialogs = () => useDialogsStore.getState();
const onScreen = () => dialogs().confirmClosePane;

describe("the questions about closing a terminal", () => {
  beforeEach(() => {
    useTerminalsStore.setState({ tabs: [split("t1", "a", "b"), split("t2", "c")], activeTabId: "t1" });
    useDialogsStore.setState({ confirmClosePane: null, closePaneQueue: [], closePaneTurn: 0 });
  });

  it("asks at once when nothing else is being asked", () => {
    dialogs().askClosePane(pane("a"));
    expect(onScreen()).toEqual(pane("a"));
  });

  it("asks about both panes of a split that ended, one after the other", () => {
    dialogs().askClosePane(pane("a"));
    dialogs().askClosePane(pane("b"));
    expect(onScreen()).toEqual(pane("a"));

    dialogs().closePaneAnswered();
    expect(onScreen()).toEqual(pane("b"));

    dialogs().closePaneAnswered();
    expect(onScreen()).toBeNull();
  });

  it("closes a pane whose shell ended without asking, and asks for its tab only about a live one", () => {
    const { closePane: realClosePane, closeTab: realCloseTab } = useTerminalsStore.getState();
    const closePane = vi.fn();
    const closeTab = vi.fn();
    const ended = (id: string) => ({ sessionId: id, connectionName: id, ended: true });
    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [ended("a"), { sessionId: "b", connectionName: "b" }] }, { id: "t2", panes: [ended("c")] }],
      closePane,
      closeTab,
    });
    const requests = useTerminalCloseRequests();
    requests.closePane("a");
    expect(closePane).toHaveBeenCalledWith("a");
    expect(onScreen()).toBeNull();

    requests.closeTab("t2");
    expect(closeTab).toHaveBeenCalledWith("t2");
    expect(onScreen()).toBeNull();

    requests.closeTab("t1");
    expect(onScreen()).toEqual({ kind: "tab", tabId: "t1", name: "a + b" });
    useTerminalsStore.setState({ closePane: realClosePane, closeTab: realCloseTab });
  });

  it("does not replace an open question with an unrelated one", () => {
    dialogs().askClosePane(pane("a"));
    dialogs().askClosePane(tab("t2"));
    expect(onScreen()).toEqual(pane("a"));
    dialogs().closePaneAnswered();
    expect(onScreen()).toEqual(tab("t2"));
  });

  it("asks once about the same thing", () => {
    dialogs().askClosePane(pane("a"));
    dialogs().askClosePane(pane("a"));
    dialogs().askClosePane(pane("b"));
    dialogs().askClosePane(pane("b"));
    expect(dialogs().closePaneQueue).toEqual([pane("b")]);
    dialogs().closePaneAnswered();
    dialogs().closePaneAnswered();
    expect(onScreen()).toBeNull();
  });

  it("skips what closed while its question waited", () => {
    dialogs().askClosePane(tab("t1"));
    dialogs().askClosePane(pane("b"));
    dialogs().askClosePane(pane("c"));

    useTerminalsStore.setState({ tabs: [split("t2", "c")] });
    dialogs().closePaneAnswered();
    expect(onScreen()).toEqual(pane("c"));
    expect(dialogs().closePaneQueue).toEqual([]);
  });

  it("counts only the questions that took over from another", () => {
    dialogs().askClosePane(pane("a"));
    expect(dialogs().closePaneTurn).toBe(0);
    dialogs().askClosePane(pane("b"));
    dialogs().closePaneAnswered();
    expect(dialogs().closePaneTurn).toBe(1);
    dialogs().closePaneAnswered();
    expect(dialogs().closePaneTurn).toBe(1);
  });
});
