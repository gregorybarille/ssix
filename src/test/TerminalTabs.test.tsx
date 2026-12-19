import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  TerminalTabs,
  TerminalSession,
  TerminalTab,
} from "@/components/terminal/TerminalTabs";
import { MAX_PANES } from "@/lib/paneLayout";
import * as windowMove from "@/services/windowMove";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { shellMarks, type ShellMarks } from "@/lib/shellMarks";
import { Connection } from "@/types";
import { otherError } from "./backendErrors";

const { browseFiles, saveTerminalOutput } = vi.hoisted(() => ({
  browseFiles: vi.fn(),
  saveTerminalOutput: vi.fn(),
}));
vi.mock("@/services/saveTerminalOutput", () => ({ saveTerminalOutput }));
vi.mock("@/store/useSftpStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/useSftpStore")>()),
  browseFiles,
}));

vi.mock("@/components/terminal/Terminal", () => ({
  Terminal: ({ sessionId, isVisible }: {
    sessionId: string;
    isVisible: boolean;
  }) => (
    <div data-testid={`terminal-${sessionId}`} data-visible={isVisible}>
    </div>
  ),
}));

// react-resizable-panels uses ResizeObserver which isn't available in jsdom.
// Replace Group/Panel/Separator with simple div wrappers so split-pane tests work.
vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children, minSize }: { children: React.ReactNode; minSize?: string | number }) => (
    <div data-testid="split-panel" data-min-size={minSize}>
      {children}
    </div>
  ),
  Separator: () => <div role="separator" />,
}));

const defaultProps = {
  onSelectTab: vi.fn(),
  onCloseTab: vi.fn(),
  onCloseTabs: vi.fn(),
  onClosePane: vi.fn(),
  onNewTab: vi.fn(),
  onRetry: vi.fn(),
  onEdit: vi.fn(),
};

const tab = (id: string, panes: TerminalSession[]): TerminalTab => ({
  id,
  panes,
});

const mockTabs: TerminalTab[] = [
  tab("t1", [{ sessionId: "sess-1", connectionName: "prod-server" }]),
  tab("t2", [{ sessionId: "sess-2", connectionName: "staging-server" }]),
  tab("t3", [{ sessionId: "sess-3", connectionName: "dev-server" }]),
];

const mockConn: Connection = {
  id: "conn-1",
  name: "prod-server",
  host: "bad-host",
  port: 22,
  type: "direct",
};

describe("TerminalTabs", () => {
  it("renders tabs for each session", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
      />,
    );
    expect(screen.getByText("prod-server")).toBeInTheDocument();
    expect(screen.getByText("staging-server")).toBeInTheDocument();
    expect(screen.getByText("dev-server")).toBeInTheDocument();
  });

  it("renders the + button for new tab", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
      />,
    );
    expect(screen.getByRole("button", { name: "More ways to open: split or broadcast group" })).toBeInTheDocument();
  });

  it("calls onSelectTab when clicking a tab", () => {
    const onSelectTab = vi.fn();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onSelectTab={onSelectTab}
      />,
    );
    const matches = screen.getAllByText("staging-server");
    fireEvent.click(matches[0]);
    expect(onSelectTab).toHaveBeenCalledWith("t2");
  });

  it("calls onCloseTab when clicking close affordance on a tab", () => {
    const onCloseTab = vi.fn();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onCloseTab={onCloseTab}
      />,
    );
    fireEvent.click(screen.getByTestId("close-tab-t2"));
    expect(onCloseTab).toHaveBeenCalledWith("t2");
  });

  it("calls onCloseTab via Delete keypress on the focused tab", () => {
    const onCloseTab = vi.fn();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t2"
        onCloseTab={onCloseTab}
      />,
    );
    const activeTab = screen
      .getAllByRole("tab")
      .find((t) => t.getAttribute("aria-selected") === "true");
    expect(activeTab).toBeTruthy();
    fireEvent.keyDown(activeTab!, { key: "Delete" });
    expect(onCloseTab).toHaveBeenCalledWith("t2");
  });

  it("ArrowRight on the active tab focuses and selects the next tab", () => {
    const onSelectTab = vi.fn();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onSelectTab={onSelectTab}
      />,
    );
    const tabs = screen.getAllByRole("tab");
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(onSelectTab).toHaveBeenCalledWith("t2");
    // Marked, so its terminal leaves the keyboard here for the next arrow.
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute("data-arrowed");
    fireEvent.blur(tabs[1]);
    expect(tabs[1]).not.toHaveAttribute("data-arrowed");
  });

  it("drops the arrow keys' mark when a shortcut shows another tab or view, with no blur", () => {
    const props = { ...defaultProps, tabs: mockTabs };
    const view = render(<TerminalTabs {...props} activeTabId="t1" />);
    const arrowTo = (index: number) => {
      fireEvent.keyDown(screen.getAllByRole("tab")[index - 1], { key: "ArrowRight" });
      view.rerender(<TerminalTabs {...props} activeTabId={mockTabs[index].id} />);
      expect(screen.getAllByRole("tab")[index]).toHaveAttribute("data-arrowed");
    };

    arrowTo(1);
    // Another tab, then back: the terminal must get the keyboard this time.
    view.rerender(<TerminalTabs {...props} activeTabId="t3" />);
    view.rerender(<TerminalTabs {...props} activeTabId="t2" />);
    expect(screen.getAllByRole("tab")[1]).not.toHaveAttribute("data-arrowed");

    view.rerender(<TerminalTabs {...props} activeTabId="t1" />);
    arrowTo(1);
    view.rerender(<TerminalTabs {...props} activeTabId="t2" hidden />);
    expect(screen.getAllByRole("tab", { hidden: true })[1]).not.toHaveAttribute("data-arrowed");
  });

  it("leaves Cmd+W to the global shortcut, which would otherwise close a second tab", () => {
    const onCloseTab = vi.fn();
    render(<TerminalTabs {...defaultProps} tabs={mockTabs} activeTabId="t1" onCloseTab={onCloseTab} />);
    fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "w", metaKey: true });
    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("passes isVisible=true only to the active tab's pane", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t2"
      />,
    );
    expect(screen.getByTestId("terminal-sess-1").dataset.visible).toBe("false");
    expect(screen.getByTestId("terminal-sess-2").dataset.visible).toBe("true");
    expect(screen.getByTestId("terminal-sess-3").dataset.visible).toBe("false");
  });

  it("renders empty state with just the + button", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[]}
        activeTabId={null}
      />,
    );
    expect(screen.getByRole("button", { name: "More ways to open: split or broadcast group" })).toBeInTheDocument();
  });

  it("renders FailedTerminal with Retry and Edit buttons for errored sessions", () => {
    const onRetry = vi.fn();
    const onEdit = vi.fn();
    const failedTab = tab("ft1", [
      {
        sessionId: "failed-1",
        connectionName: "prod-server",
        error: otherError("TCP connect to bad-host:22 failed"),
        connection: mockConn,
      },
    ]);
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[failedTab]}
        activeTabId="ft1"
        onRetry={onRetry}
        onEdit={onEdit}
      />,
    );
    expect(
      screen.getByText(/TCP connect to bad-host:22 failed/),
    ).toBeInTheDocument();
    expect(screen.getByText("Retry")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit connection…" })).toBeInTheDocument();
  });

  it("offers Reconnect and Close along the top of a pane whose shell ended, over its terminal", () => {
    const onRetry = vi.fn();
    const onClosePane = vi.fn();
    const endedTab = tab("et1", [
      { sessionId: "sess-1", connectionName: "prod-server", ended: true, connection: mockConn },
    ]);
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[endedTab]}
        activeTabId="et1"
        onRetry={onRetry}
        onClosePane={onClosePane}
      />,
    );
    // The scrollback stays readable under the bar.
    expect(screen.getByTestId("terminal-sess-1")).toBeInTheDocument();
    const bar = screen.getByTestId("failed-terminal");
    expect(bar).toHaveAttribute("data-ended", "true");
    expect(bar).toHaveTextContent("Connection to prod-server closed");
    expect(screen.queryByRole("button", { name: "Edit connection…" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(onRetry).toHaveBeenCalledWith(mockConn, "sess-1");
    fireEvent.click(screen.getByRole("button", { name: "Close terminal" }));
    expect(onClosePane).toHaveBeenCalledWith("et1", "sess-1");
  });

  it("calls onRetry with the connection when Retry is clicked", () => {
    const onRetry = vi.fn();
    const failedTab = tab("ft1", [
      {
        sessionId: "failed-1",
        connectionName: "prod-server",
        error: otherError("TCP connect failed"),
        connection: mockConn,
      },
    ]);
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[failedTab]}
        activeTabId="ft1"
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByText("Retry"));
    expect(onRetry).toHaveBeenCalledWith(mockConn, "failed-1");
  });

  it("calls onEdit with the connection when Edit is clicked", () => {
    const onEdit = vi.fn();
    const failedTab = tab("ft1", [
      {
        sessionId: "failed-1",
        connectionName: "prod-server",
        error: otherError("TCP connect failed"),
        connection: mockConn,
      },
    ]);
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[failedTab]}
        activeTabId="ft1"
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit connection…" }));
    expect(onEdit).toHaveBeenCalledWith(mockConn, "failed-1");
  });

  // ─── Error indicator ──────────────────────────────────────────────────────

  it("shows error indicator when the first pane has an error", () => {
    const failedTab = tab("ft1", [
      {
        sessionId: "failed-1",
        connectionName: "prod-server",
        error: otherError("TCP connect failed"),
        connection: mockConn,
      },
    ]);
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[failedTab]}
        activeTabId="ft1"
      />,
    );
    expect(
      document.querySelector('[title="Connection failed"]'),
    ).toBeInTheDocument();
  });

  it("shows error indicator when only the second pane has an error", () => {
    const splitTab: TerminalTab = {
      id: "st1",
      panes: [
        { sessionId: "ok-pane", connectionName: "prod-server" },
        {
          sessionId: "err-pane",
          connectionName: "dev-server",
          error: otherError("auth failed"),
          connection: mockConn,
        },
      ],
    };
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[splitTab]}
        activeTabId="st1"
      />,
    );
    expect(
      document.querySelector('[title="Connection failed"]'),
    ).toBeInTheDocument();
  });

  it("does not show error indicator when no pane has an error", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
      />,
    );
    expect(
      document.querySelector('[title="Connection failed"]'),
    ).not.toBeInTheDocument();
  });

  // ─── Dropdown: new tab / split ────────────────────────────────────────────

  it("calls onNewTab with 'tab' when + is clicked", async () => {
    const onNewTab = vi.fn();
    const user = userEvent.setup();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onNewTab={onNewTab}
      />,
    );
    // One press: + is a button of its own, the arrow beside it the menu.
    await user.click(screen.getByRole("button", { name: "New tab…" }));
    expect(onNewTab).toHaveBeenCalledExactlyOnceWith("tab");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows the close cross on the tab on screen, the others only on hover", () => {
    render(<TerminalTabs {...defaultProps} tabs={mockTabs} activeTabId="t1" />);
    expect(screen.getByTestId("close-tab-t1")).toHaveClass("opacity-100");
    expect(screen.getByTestId("close-tab-t2")).toHaveClass("opacity-0");
    // Named as the tab menu's item, with its key.
    expect(screen.getByTestId("close-tab-t1").getAttribute("title")).toMatch(/^Close tab \((Ctrl\+W|⌘W)\)$/);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.getByRole("menuitem", { name: "Close tab" })).toBeInTheDocument();
  });

  it("asks for a broadcast group of saved connections from the same menu", async () => {
    const onNewTab = vi.fn();
    render(<TerminalTabs {...defaultProps} tabs={mockTabs} activeTabId="t1" onNewTab={onNewTab} />);
    await userEvent.click(screen.getByRole("button", { name: "More ways to open: split or broadcast group" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New broadcast group…" }));
    expect(onNewTab).toHaveBeenCalledExactlyOnceWith("broadcast");
  });

  it("calls onNewTab with 'split_right' when Split right is clicked", async () => {
    const onNewTab = vi.fn();
    const user = userEvent.setup();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onNewTab={onNewTab}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More ways to open: split or broadcast group" }));
    await waitFor(() => screen.getByText("Split right…"));
    fireEvent.click(screen.getByText("Split right…"));
    expect(onNewTab).toHaveBeenCalledWith("split_right");
  });

  it("calls onNewTab with 'split_down' when Split down is clicked", async () => {
    const onNewTab = vi.fn();
    const user = userEvent.setup();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={mockTabs}
        activeTabId="t1"
        onNewTab={onNewTab}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More ways to open: split or broadcast group" }));
    await waitFor(() => screen.getByText("Split down…"));
    fireEvent.click(screen.getByText("Split down…"));
    expect(onNewTab).toHaveBeenCalledWith("split_down");
  });

  it("disables Split items when there is no active tab", async () => {
    const user = userEvent.setup();
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[]}
        activeTabId={null}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More ways to open: split or broadcast group" }));
    await waitFor(() => screen.getByText("Split right…"));
    expect(screen.getByText("Split right…")).toHaveAttribute("data-disabled");
    expect(screen.getByText("Split down…")).toHaveAttribute("data-disabled");
  });

  it("holds a split pane to a share of the tab, not to a few pixels", () => {
    render(
      <TerminalTabs
        {...defaultProps}
        tabs={[
          tab("t1", [
            { sessionId: "sess-1", connectionName: "one" },
            { sessionId: "sess-2", connectionName: "two" },
          ]),
        ]}
        activeTabId="t1"
      />,
    );
    const panels = screen.getAllByTestId("split-panel");
    expect(panels).toHaveLength(2);
    for (const panel of panels) expect(panel).toHaveAttribute("data-min-size", "15%");
  });

  it.each([
    [MAX_PANES - 1, false],
    [MAX_PANES, true],
  ])("with %i panes in the active tab, the Split items are disabled: %s", async (count, disabled) => {
    const splitTab: TerminalTab = {
      id: "st1",
      panes: Array.from({ length: count }, (_, i) => ({ sessionId: `p${i}`, connectionName: `P${i}` })),
    };
    const user = userEvent.setup();
    render(<TerminalTabs {...defaultProps} tabs={[splitTab]} activeTabId="st1" />);
    await user.click(screen.getByRole("button", { name: "More ways to open: split or broadcast group" }));
    await waitFor(() => screen.getByText("Split right…"));
    for (const item of ["Split right…", "Split down…"]) {
      if (disabled) expect(screen.getByText(item)).toHaveAttribute("data-disabled");
      else expect(screen.getByText(item)).not.toHaveAttribute("data-disabled");
    }
  });

  describe("right-click context menu", () => {
    it("opens with Close / Close others / Close to the right on a tab", () => {
      render(
        <TerminalTabs {...defaultProps} tabs={mockTabs} activeTabId="t1" />,
      );
      fireEvent.contextMenu(screen.getByRole("tab", { name: /prod-server/ }));
      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(
        screen.getByRole("menuitem", { name: "Close tab" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("menuitem", { name: /close other tabs/i }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("menuitem", { name: /close tabs to the right/i }),
      ).toBeInTheDocument();
    });

    describe("a long command that finished", () => {
      const finishedTabs = (): TerminalTab[] => [
        tab("t1", [{ sessionId: "s1", connectionName: "web" }]),
        tab("t2", [{ sessionId: "s2", connectionName: "db", commandFinished: true }]),
      ];
      const marks = () => screen.queryAllByTestId("terminal-tab-command-finished");

      it("marks its tab while another tab or view is on screen, and is cleared once it shows", () => {
        useTerminalsStore.setState({ tabs: finishedTabs(), activeTabId: "t1" });
        const { rerender } = render(<TerminalTabs {...defaultProps} tabs={finishedTabs()} activeTabId="t1" />);
        expect(marks()).toHaveLength(1);
        expect(screen.getByRole("tab", { name: /^Terminal db/ }).style.backgroundColor).toContain("--oc-green");
        expect(screen.getByRole("tab", { name: /^Terminal web/ }).style.backgroundColor).toBe("");
        expect(screen.getByRole("tab", { name: /^Terminal db/ }).getAttribute("aria-label")).toContain(
          "command finished",
        );
        // Its tab, but behind another view: not seen yet.
        rerender(<TerminalTabs {...defaultProps} tabs={finishedTabs()} activeTabId="t2" hidden />);
        expect(useTerminalsStore.getState().tabs[1].panes[0].commandFinished).toBe(true);
        rerender(<TerminalTabs {...defaultProps} tabs={finishedTabs()} activeTabId="t2" />);
        expect(useTerminalsStore.getState().tabs[1].panes[0].commandFinished).toBeUndefined();
      });
    });

    describe("Move to another window", () => {
      const live = (sessionId: string): TerminalSession => ({ sessionId, connectionName: "web", connection: mockConn });

      it("moves a tab of live shells, and not one with a pane that failed", async () => {
        const onMove = vi.fn();
        render(
          <TerminalTabs
            {...defaultProps}
            tabs={[tab("t", [live("s1")]), tab("u", [live("s2"), { ...live("s3"), error: otherError("refused") }])]}
            activeTabId="t"
            moveTab={{ label: "Move to new window", onMove }}
          />,
        );
        fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
        expect(screen.queryByRole("menuitem", { name: "Move to new window" })).toBeNull();
        fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
        fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
        await userEvent.click(screen.getByRole("menuitem", { name: "Move to new window" }));
        expect(onMove).toHaveBeenCalledExactlyOnceWith("t");
      });

      it("has a button in the tab bar that moves the tab on screen, greyed out when it cannot move", async () => {
        const onMove = vi.fn();
        const tabs = [tab("t", [live("s1")]), tab("u", [live("s2"), { ...live("s3"), error: otherError("refused") }])];
        const moveTab = { label: "Move to new window", onMove };
        const { rerender } = render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="u" moveTab={moveTab} />);
        expect(screen.getByRole("button", { name: "Move to new window" })).toBeDisabled();
        rerender(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="t" moveTab={moveTab} />);
        await userEvent.click(screen.getByRole("button", { name: "Move to new window" }));
        expect(onMove).toHaveBeenCalledExactlyOnceWith("t");
      });

      it("marks a tab as free to narrow, its name down to a floor, and names it in full on hover", () => {
        render(<TerminalTabs {...defaultProps} tabs={[tab("t", [live("s1")])]} activeTabId="t" />);
        // Classes only: no layout is computed here. E2E 26 has the bar scroll, and clicks in it.
        const only = screen.getByRole("tab");
        expect(only).not.toHaveClass("shrink-0");
        const name = only.querySelector(".line-clamp-1")!;
        expect(name).toHaveClass("break-all", "min-w-[3ch]");
        expect(only).toHaveAttribute("title", name.textContent);
      });

      it("keeps the button usable when a move under way ends without a render", () => {
        // What a tab on its way answers; a move that then fails changes it back and redraws nothing.
        const onItsWay = vi.spyOn(windowMove, "tabMovable").mockReturnValue(false);
        render(
          <TerminalTabs
            {...defaultProps}
            tabs={[tab("t", [live("s1")])]}
            activeTabId="t"
            moveTab={{ label: "Move to new window", onMove: vi.fn() }}
          />,
        );
        expect(screen.getByRole("button", { name: "Move to new window" })).toBeEnabled();
        onItsWay.mockRestore();
      });

      it("offers neither the move, Browse files nor the new-tab menu where the window has none", () => {
        render(
          <TerminalTabs {...defaultProps} onNewTab={undefined} browse={false} tabs={[tab("t", [live("s1")])]} activeTabId="t" />,
        );
        expect(screen.queryByTestId("terminal-new-menu")).toBeNull();
        expect(screen.queryByTestId("terminal-move-tab")).toBeNull();
        fireEvent.contextMenu(screen.getByRole("tab"));
        expect(screen.queryByRole("menuitem", { name: /Move/ })).toBeNull();
        expect(screen.queryByRole("menuitem", { name: "Browse files" })).toBeNull();
      });
    });

    describe("Browse files", () => {
      const pane = (sessionId: string, connection?: Connection): TerminalSession => ({
        sessionId,
        connectionName: connection?.name ?? "local",
        connection,
      });
      const other: Connection = { ...mockConn, id: "conn-2", name: "db-server" };
      const openMenu = (panes: TerminalSession[]) => {
        render(<TerminalTabs {...defaultProps} tabs={[tab("t", panes)]} activeTabId="t" />);
        fireEvent.contextMenu(screen.getByRole("tab"));
      };
      beforeEach(() => browseFiles.mockClear());

      it("opens the tab's server in the Files view", async () => {
        openMenu([pane("s1", mockConn)]);
        await userEvent.click(screen.getByRole("menuitem", { name: "Browse files" }));
        expect(browseFiles).toHaveBeenCalledExactlyOnceWith(mockConn, undefined);
      });

      it("names each server on a split between two", async () => {
        openMenu([pane("s1", mockConn), pane("s2", other)]);
        expect(screen.queryByRole("menuitem", { name: "Browse files" })).toBeNull();
        await userEvent.click(screen.getByRole("menuitem", { name: "Browse files on db-server" }));
        expect(browseFiles).toHaveBeenCalledExactlyOnceWith(other, undefined);
        fireEvent.contextMenu(screen.getByRole("tab"));
        expect(screen.getByRole("menuitem", { name: "Browse files on prod-server" })).toBeInTheDocument();
      });

      it("opens at the folder the tab's shell reported, the first pane's on a split of one server", async () => {
        const reported = (sessionId: string, folder: string) =>
          shellMarks.set(sessionId, { folder, prompts: [] } as unknown as ShellMarks);
        reported("s1", "/var/log");
        reported("s2", "/etc");
        try {
          openMenu([pane("s1", mockConn), pane("s2", mockConn)]);
          await userEvent.click(screen.getByRole("menuitem", { name: "Browse files" }));
          expect(browseFiles).toHaveBeenCalledExactlyOnceWith(mockConn, "/var/log");
        } finally {
          shellMarks.clear();
        }
      });

      it("offers one item when both panes of a split are the same server", () => {
        openMenu([pane("s1", mockConn), pane("s2", mockConn)]);
        expect(screen.getAllByRole("menuitem", { name: /^Browse files/ })).toHaveLength(1);
        expect(screen.getByRole("menuitem", { name: "Browse files" })).toBeInTheDocument();
      });

      it("is not offered, nor its separator, for a pane with no connection", () => {
        openMenu([pane("s1")]);
        expect(screen.queryByRole("menuitem", { name: /^Browse files/ })).toBeNull();
        // The menu opens on an item: no separator above, nor two in a row.
        const roles = [...screen.getByRole("menu").children].map((el) => el.getAttribute("role"));
        expect(roles[0]).toBe("menuitem");
        expect(roles.join(" ")).not.toContain("separator separator");
      });
    });

    it("Close tab invokes onCloseTab with the right id", async () => {
      const onCloseTab = vi.fn();
      render(
        <TerminalTabs
          {...defaultProps}
          onCloseTab={onCloseTab}
          tabs={mockTabs}
          activeTabId="t1"
        />,
      );
      fireEvent.contextMenu(screen.getByRole("tab", { name: /staging-server/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Close tab" }));
      await waitFor(() => expect(onCloseTab).toHaveBeenCalledWith("t2"));
    });

    it("Close other tabs hands over all the others at once, for one question", async () => {
      const onCloseTabs = vi.fn();
      render(
        <TerminalTabs
          {...defaultProps}
          onCloseTabs={onCloseTabs}
          tabs={mockTabs}
          activeTabId="t2"
        />,
      );
      fireEvent.contextMenu(screen.getByRole("tab", { name: /staging-server/ }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: /close other tabs/i }),
      );
      await waitFor(() => expect(onCloseTabs).toHaveBeenCalledWith(["t1", "t3"]));
    });

    it("leaves out Close to the right on the last tab", () => {
      render(
        <TerminalTabs {...defaultProps} tabs={mockTabs} activeTabId="t3" />,
      );
      fireEvent.contextMenu(screen.getByRole("tab", { name: /dev-server/ }));
      expect(
        screen.queryByRole("menuitem", { name: /close tabs to the right/i }),
      ).toBeNull();
    });
  });

  /*
   * Any pane in a tab whose .error is set
   * causes the visible red dot at the leading edge of the tab.
   * Without a corresponding 'connection failed' suffix in the tab's
   * accessible name, AT users have no way to know which tab needs
   * attention. Pin the suffix in the aria-label.
   */
  describe("a11y: failed-pane state in tab accessible name", () => {
    it("appends 'connection failed' to the tab's aria-label when any pane has an error", () => {
      const failingTabs: TerminalTab[] = [
        tab("t1", [{ sessionId: "sess-1", connectionName: "prod-server" }]),
        tab("t2", [
          {
            sessionId: "sess-2",
            connectionName: "staging-server",
            error: otherError("Authentication failed"),
          },
        ]),
      ];
      render(
        <TerminalTabs
          tabs={failingTabs}
          activeTabId="t1"
          {...defaultProps}
        />,
      );
      // Healthy tab keeps the plain label (the active tab also gets
      // the close-hint suffix — see the close-discoverability
      // describe block below).
      expect(
        screen.getByRole("tab", {
          name: /^Terminal prod-server( — press Delete to close)?$/,
        }),
      ).toBeInTheDocument();
      // Failing tab announces the failure state.
      expect(
        screen.getByRole("tab", {
          name: /Terminal staging-server.*connection failed/i,
        }),
      ).toBeInTheDocument();
    });
  });

  /*
   * The visible "x" close affordance is
   * mouse-only (aria-hidden, since nesting an interactive element
   * inside a role="tab" button is invalid HTML). The keyboard
   * shortcuts (Delete / Cmd+W) had no equivalent discoverability
   * for AT users. The active tab now appends "— press Delete to
   * close" to its aria-label so screen-reader users learn the
   * shortcut without needing external docs. Only the active tab
   * gets the suffix to avoid spamming every tab in the announcement.
   */
  describe("a11y: keyboard close-shortcut discoverability", () => {
    it("appends the close hint to the active tab's aria-label only", () => {
      const tabs: TerminalTab[] = [
        tab("t1", [{ sessionId: "sess-1", connectionName: "alpha" }]),
        tab("t2", [{ sessionId: "sess-2", connectionName: "bravo" }]),
      ];
      render(
        <TerminalTabs
          tabs={tabs}
          activeTabId="t1"
          {...defaultProps}
        />,
      );
      // Active tab carries the hint.
      expect(
        screen.getByRole("tab", {
          name: "Terminal alpha — press Delete to close",
        }),
      ).toBeInTheDocument();
      // Inactive tab does NOT carry the hint.
      expect(
        screen.getByRole("tab", { name: "Terminal bravo" }),
      ).toBeInTheDocument();
    });
  });
});

describe("Duplicate tab", () => {
  const other: Connection = { ...mockConn, id: "conn-2", name: "db" };
  const tabs: TerminalTab[] = [
    tab("one", [{ sessionId: "s1", connectionName: "prod-server", connection: mockConn }]),
    tab("two", [
      { sessionId: "s2", connectionName: "prod-server", connection: mockConn },
      { sessionId: "s3", connectionName: "db", connection: other },
    ]),
  ];

  it("opens a tab's hosts again: one in a new tab, several side by side", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const connectSplit = vi.fn().mockReturnValue("t9");
    const original = useTerminalsStore.getState();
    useTerminalsStore.setState({ connect, connectSplit });
    useConnectionsStore.setState({ connections: [mockConn, other] });
    render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="one" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate tab" }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(mockConn, { mode: "tab" }));
    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate tab" }));
    await waitFor(() => expect(connectSplit).toHaveBeenCalledWith([mockConn, other]));
    useTerminalsStore.setState({ connect: original.connect, connectSplit: original.connectSplit });
    useConnectionsStore.setState({ connections: [] });
  });

  it("leaves out a host deleted since", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const connectSplit = vi.fn().mockReturnValue("t9");
    const original = useTerminalsStore.getState();
    useTerminalsStore.setState({ connect, connectSplit });
    useConnectionsStore.setState({ connections: [other] });
    render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="two" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate tab" }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(other, { mode: "tab" }));
    expect(connectSplit).not.toHaveBeenCalled();
    useTerminalsStore.setState({ connect: original.connect, connectSplit: original.connectSplit });
    useConnectionsStore.setState({ connections: [] });
  });

  it("is not offered where no connection can be opened, a detached window", () => {
    render(<TerminalTabs {...defaultProps} onNewTab={undefined} tabs={tabs} activeTabId="one" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.queryByRole("menuitem", { name: "Duplicate tab" })).toBeNull();
  });
});

describe("a tab's output", () => {
  const other: Connection = { ...mockConn, id: "conn-2", name: "db" };
  const fakeTerm = () => ({ selectAll: vi.fn(), focus: vi.fn() }) as unknown as XTerm;

  afterEach(() => {
    unregisterTerminal("o1");
    unregisterTerminal("o2");
    saveTerminalOutput.mockClear();
  });

  it("is saved, or selected, from the tab's menu", async () => {
    const term = fakeTerm();
    registerTerminal("o1", term);
    const tabs = [tab("one", [{ sessionId: "o1", connectionName: "prod-server", connection: mockConn }])];
    render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="one" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Save output…" }));
    await waitFor(() => expect(saveTerminalOutput).toHaveBeenCalledWith("o1", "prod-server"));
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Select all" }));
    await waitFor(() => expect(term.selectAll).toHaveBeenCalled());
  });

  it("of a split is the pane the keyboard was last in, named", async () => {
    registerTerminal("o1", fakeTerm());
    registerTerminal("o2", fakeTerm());
    const tabs = [
      {
        ...tab("two", [
          { sessionId: "o1", connectionName: "prod-server", connection: mockConn },
          { sessionId: "o2", connectionName: "db", connection: other },
        ]),
        focusedPaneId: "o2",
      },
    ];
    render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="two" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.getByRole("menuitem", { name: "Select all in db" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Save output of db…" }));
    await waitFor(() => expect(saveTerminalOutput).toHaveBeenCalledWith("o2", "db"));
  });

  it("comes on screen first, for Select all in a tab not shown", async () => {
    const term = fakeTerm();
    registerTerminal("o2", term);
    const onSelectTab = vi.fn();
    const tabs = [
      tab("one", [{ sessionId: "o1", connectionName: "prod-server", connection: mockConn }]),
      tab("two", [{ sessionId: "o2", connectionName: "db", connection: other }]),
    ];
    render(<TerminalTabs {...defaultProps} onSelectTab={onSelectTab} tabs={tabs} activeTabId="one" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Select all" }));
    await waitFor(() => expect(term.selectAll).toHaveBeenCalled());
    expect(onSelectTab).toHaveBeenCalledWith("two");
  });

  it("is left out for a tab with no terminal", () => {
    const tabs = [tab("one", [{ sessionId: "o9", connectionName: "prod-server", connection: mockConn }])];
    render(<TerminalTabs {...defaultProps} tabs={tabs} activeTabId="one" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(screen.queryByRole("menuitem", { name: "Save output…" })).toBeNull();
  });
});
