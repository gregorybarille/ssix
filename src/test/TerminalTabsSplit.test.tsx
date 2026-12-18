import { fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalTabs, type TerminalSession, type TerminalTab } from "@/components/terminal/TerminalTabs";
import type { PaneLayout, SplitDirection } from "@/lib/paneLayout";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Terminal as XTerm } from "@xterm/xterm";
import { terminalTabsCallbacks } from "./terminalTabsCallbacks";
import { otherError } from "./backendErrors";

const mounts = vi.hoisted(() => [] as string[]);

/** An xterm lives exactly as long as this does: see the `[sessionId]` effect of the real one. */
vi.mock("@/components/terminal/Terminal", () => ({
  Terminal: ({ sessionId }: { sessionId: string }) => {
    React.useEffect(() => {
      mounts.push(`mount ${sessionId}`);
      return () => {
        mounts.push(`unmount ${sessionId}`);
      };
    }, [sessionId]);
    return <div data-testid={`terminal-${sessionId}`} />;
  },
}));

const callbacks = terminalTabsCallbacks();
const live = (sessionId: string): TerminalSession => ({ sessionId, connectionName: sessionId });
const tab = (...ids: string[]): TerminalTab => ({ id: "t1", panes: ids.map(live) });
const pane = (sessionId: string): PaneLayout => ({ kind: "pane", sessionId });
const split = (direction: SplitDirection, ...children: PaneLayout[]): PaneLayout => ({
  kind: "split",
  direction,
  children,
});
const laid = (layout: PaneLayout, ...ids: string[]): TerminalTab => ({ ...tab(...ids), layout });
const element = (t: TerminalTab) => (
  <TerminalTabs {...callbacks} tabs={[t]} activeTabId={t.id} />
);

beforeEach(() => {
  mounts.length = 0;
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
});

describe("a terminal whose tab is split", () => {
  it.each<[string, SplitDirection]>([
    ["to the right", "horizontal"],
    ["down", "vertical"],
  ])("stays the same terminal when split %s and when the split closes", (_name, direction) => {
    const view = render(element(tab("a")));
    view.rerender(element(laid(split(direction, pane("a"), pane("b")), "a", "b")));
    view.rerender(element(tab("a")));
    expect(mounts).toEqual(["mount a", "mount b", "unmount b"]);
  });

  it("stays the same terminal when the pane that goes is the first one", () => {
    const view = render(element(tab("a", "b")));
    view.rerender(element(tab("b")));
    expect(mounts).toEqual(["mount a", "mount b", "unmount a"]);
  });

  it("stays the same terminal when the new pane stops being a placeholder", () => {
    const view = render(element(tab("a")));
    view.rerender(element(tab("a", "placeholder")));
    view.rerender(element(laid(split("horizontal", pane("a"), pane("b")), "a", "b")));
    expect(mounts.filter((entry) => entry.endsWith(" a"))).toEqual(["mount a"]);
  });

  it("keeps every terminal when a split nests and folds again", () => {
    const view = render(element(tab("a", "b")));
    // b split down: a | (b / c)
    view.rerender(element(laid(split("horizontal", pane("a"), split("vertical", pane("b"), pane("c"))), "a", "b", "c")));
    // b closes: c folds into the row
    view.rerender(element(tab("a", "c")));
    expect(mounts).toEqual(["mount a", "mount b", "mount c", "unmount b"]);
  });

  it("puts one slot per pane in the tab panel, and every terminal over them", () => {
    render(element(laid(split("horizontal", pane("a"), split("vertical", pane("b"), pane("c"))), "a", "b", "c")));
    const tabPanel = document.getElementById("terminal-panel-t1")!;
    expect(tabPanel.querySelectorAll("[data-panel]")).toHaveLength(4);
    expect(tabPanel.querySelectorAll('[data-testid="terminal-split-separator"]')).toHaveLength(2);
    const panes = [...tabPanel.querySelectorAll('[data-testid="terminal-pane"]')];
    expect(panes.map((p) => p.getAttribute("data-session-id"))).toEqual(["a", "b", "c"]);
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the header of a pane in a split", () => {
  it("names the pane and closes that pane alone", () => {
    render(element(tab("a", "b")));
    const headers = screen.getAllByTestId("terminal-pane-header");
    expect(headers.map((header) => header.textContent)).toEqual(["a", "b"]);
    vi.mocked(callbacks.onClosePane).mockClear();
    fireEvent.click(within(headers[1]).getByRole("button", { name: "Close pane b" }));
    expect(callbacks.onClosePane).toHaveBeenCalledExactlyOnceWith("t1", "b");
    expect(callbacks.onCloseTab).not.toHaveBeenCalled();
  });

  it("leaves the keyboard where it is when its cross, or the strip itself, is pressed", () => {
    render(element(tab("a", "b")));
    const cross = screen.getByRole("button", { name: "Close pane b" });
    // Prevented, so the press moves no focus: the pane being typed in keeps it.
    expect(fireEvent.mouseDown(cross)).toBe(false);
    // Where a greyed-out button lets the press through.
    expect(fireEvent.mouseDown(screen.getAllByTestId("terminal-pane-header")[1])).toBe(false);
  });

  it("moves that pane alone to another window, where the window can, and only a live shell", () => {
    const onMove = vi.fn();
    const moveTab = { label: "Move to new window", onMove };
    const t: TerminalTab = { id: "t1", panes: [live("a"), { ...live("b"), ended: true }] };
    const view = render(<TerminalTabs {...callbacks} tabs={[t]} activeTabId="t1" moveTab={moveTab} />);
    expect(screen.getByRole("button", { name: "Move to new window: pane b" })).toBeDisabled();
    const move = screen.getByRole("button", { name: "Move to new window: pane a" });
    // Prevented, as the cross's: the keyboard stays in the pane being typed in.
    expect(fireEvent.mouseDown(move)).toBe(false);
    fireEvent.click(move);
    expect(onMove).toHaveBeenCalledExactlyOnceWith("t1", "a");
    // A window that moves nothing (none was given) has no such button.
    view.rerender(element(t));
    expect(screen.queryByTestId("terminal-pane-move")).toBeNull();
  });

  it("maximizes its pane over the others, which stay mounted, and shows them again", () => {
    useTerminalsStore.setState({ tabs: [tab("a", "b")], activeTabId: "t1" });
    const current = () => element(useTerminalsStore.getState().tabs[0]);
    const view = render(current());
    fireEvent.click(screen.getByRole("button", { name: "Maximize pane b" }));
    view.rerender(current());
    const [a, b] = screen.getAllByTestId("terminal-pane");
    expect(a).toHaveClass("invisible");
    expect(a).toHaveAttribute("data-covered");
    expect(b).not.toHaveClass("invisible");
    expect(b).toHaveTextContent("1 hidden");
    fireEvent.click(within(b).getByTestId("terminal-pane-maximize"));
    view.rerender(current());
    expect(a).not.toHaveClass("invisible");
    expect(mounts).toEqual(["mount a", "mount b"]);
  });

  it("is not there for a tab of one pane, whose tab closes it", () => {
    render(element(tab("a")));
    expect(screen.queryByTestId("terminal-pane-header")).toBeNull();
    expect(screen.queryByRole("button", { name: /Close pane/ })).toBeNull();
  });

  it("opens the pane's menu on a right-click or Shift+F10, its buttons first in the words of their titles", async () => {
    const onMove = vi.fn();
    const moveTab = { label: "Move to new window", onMove };
    useTerminalsStore.setState({ tabs: [tab("a", "b")], activeTabId: "t1" });
    render(<TerminalTabs {...callbacks} tabs={[tab("a", "b")]} activeTabId="t1" moveTab={moveTab} />);
    const header = screen.getAllByTestId("terminal-pane-header")[1];
    fireEvent.contextMenu(within(header).getByText("b"));
    const names = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
    // No terminal registered here: what it would hold is left out, the header's buttons stay.
    expect(names()).toEqual(["Maximize pane", "Move to new window", "Close pane"]);
    // The buttons it repeats, in the same words.
    for (const name of ["Maximize pane b", "Move to new window: pane b", "Close pane b"]) {
      expect(within(header).getByRole("button", { name })).toBeInTheDocument();
    }
    vi.mocked(callbacks.onClosePane).mockClear();
    fireEvent.click(screen.getByRole("menuitem", { name: "Close pane" }));
    await vi.waitFor(() => expect(callbacks.onClosePane).toHaveBeenCalledExactlyOnceWith("t1", "b"));
    // From the keyboard too, on one of its buttons.
    fireEvent.keyDown(within(header).getByTestId("terminal-pane-maximize"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menuitem", { name: "Maximize pane" })).toBeInTheDocument();
  });

  it("gives the keyboard to its pane's terminal on a click of the name", () => {
    const focus = vi.fn();
    registerTerminal("b", { focus, textarea: null } as unknown as XTerm);
    render(element(tab("a", "b")));
    fireEvent.click(within(screen.getAllByTestId("terminal-pane-header")[1]).getByText("b"));
    expect(focus).toHaveBeenCalledOnce();
    unregisterTerminal("b");
  });
});

describe("the keyboard when a split closes", () => {
  const focus = vi.fn();

  beforeEach(() => {
    focus.mockClear();
    registerTerminal("a", { focus, textarea: null } as unknown as XTerm);
  });

  afterEach(() => {
    unregisterTerminal("a");
    document.body.replaceChildren();
  });

  const closeSplit = (visible = true) => {
    const hidden = !visible;
    const view = render(
      <TerminalTabs {...callbacks} tabs={[tab("a", "b")]} activeTabId="t1" hidden={hidden} />,
    );
    view.rerender(
      <TerminalTabs {...callbacks} tabs={[tab("a")]} activeTabId="t1" hidden={hidden} />,
    );
  };

  it("goes to the pane that stays", () => {
    closeSplit();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("goes to a pane with a shell, not to the tab's last pane when that one failed", () => {
    const focusB = vi.fn();
    registerTerminal("b", { focus: focusB, textarea: null } as unknown as XTerm);
    const failed: TerminalSession = { sessionId: "c", connectionName: "c", error: otherError("refused") };
    const view = render(
      <TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [live("a"), live("b"), failed] }]} activeTabId="t1" />,
    );
    view.rerender(<TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [live("b"), failed] }]} activeTabId="t1" />);
    unregisterTerminal("b");
    expect(focusB).toHaveBeenCalledOnce();
  });

  it("goes back to the pane the keyboard was last in, when another one closed", () => {
    const focusC = vi.fn();
    registerTerminal("c", { focus: focusC, textarea: null } as unknown as XTerm);
    const panes = (...ids: string[]): TerminalTab => ({ ...tab(...ids), focusedPaneId: "a" });
    const view = render(element(panes("a", "b", "c")));
    view.rerender(element(panes("a", "c")));
    unregisterTerminal("c");
    expect(focus).toHaveBeenCalledOnce();
    expect(focusC).not.toHaveBeenCalled();
  });

  it("skips a pane whose shell ended", () => {
    const focusB = vi.fn();
    registerTerminal("b", { focus: focusB, textarea: null } as unknown as XTerm);
    const ended: TerminalSession = { sessionId: "c", connectionName: "c", ended: true };
    const view = render(
      <TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [live("a"), live("b"), ended] }]} activeTabId="t1" />,
    );
    view.rerender(<TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [live("b"), ended] }]} activeTabId="t1" />);
    unregisterTerminal("b");
    expect(focusB).toHaveBeenCalledOnce();
  });

  it("goes to an ended shell rather than to a pane with no terminal", () => {
    // "a" is registered by beforeEach; "b" is still connecting.
    const ended: TerminalSession = { sessionId: "a", connectionName: "a", ended: true };
    const connecting: TerminalSession = { sessionId: "b", connectionName: "b", retrying: true };
    const view = render(
      <TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [ended, connecting, live("c")] }]} activeTabId="t1" />,
    );
    view.rerender(<TerminalTabs {...callbacks} tabs={[{ id: "t1", panes: [ended, connecting] }]} activeTabId="t1" />);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("does not move for a tab that was alone from the start", () => {
    render(element(tab("a")));
    expect(focus).not.toHaveBeenCalled();
  });

  it("stays with someone typing elsewhere", () => {
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    closeSplit();
    expect(focus).not.toHaveBeenCalled();
  });

  it("stays with a panel", () => {
    const panel = document.body.appendChild(document.createElement("div"));
    panel.dataset.slot = "app-panel-content";
    closeSplit();
    expect(focus).not.toHaveBeenCalled();
  });

  it("stays out of a tab that is off screen", () => {
    closeSplit(false);
    expect(focus).not.toHaveBeenCalled();
  });
});
