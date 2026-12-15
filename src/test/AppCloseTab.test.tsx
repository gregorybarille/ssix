import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection } from "@/types";
import { otherError } from "./backendErrors";

vi.mock("@/components/terminal/Terminal", () => ({
  Terminal: ({ sessionId }: { sessionId: string }) => <div data-testid={`terminal-${sessionId}`} />,
}));
vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div role="separator" />,
}));
// Never settles: the stores stay on their defaults.
vi.mock("@/lib/tauri", () => ({ invoke: () => new Promise(() => {}) }));

const conn = { id: "c1", name: "web", host: "h", port: 22, type: "direct" } as Connection;

describe("closing a terminal tab", () => {
  it("closes a tab still connecting without asking, as its pane would", () => {
    useTerminalsStore.setState({
      tabs: [
        {
          id: "tab",
          panes: [{ sessionId: "failed-c1-1", connectionName: "web", connection: conn, retrying: true }],
        },
      ],
      activeTabId: "tab",
    });
    useViewStore.setState({ view: "terminals" });
    render(<App />);

    act(() => fireEvent.click(screen.getByTestId("close-tab-tab")));

    expect(useDialogsStore.getState().confirmClosePane).toBeNull();
  });

  it("asks once for the tabs a menu action closes together, and closes them all on Close", async () => {
    const tab = (id: string, live: boolean) => ({
      id,
      panes: [{ sessionId: `s-${id}`, connectionName: id, connection: conn, ...(live ? {} : { error: otherError("down") }) }],
    });
    useDialogsStore.setState({ confirmClosePane: null, closePaneQueue: [] });
    useTerminalsStore.setState({
      tabs: [tab("a", true), tab("b", true), tab("dead", false), tab("c", true)],
      activeTabId: "a",
    });
    useViewStore.setState({ view: "terminals" });
    render(<App />);

    fireEvent.contextMenu(screen.getByRole("tab", { name: /Terminal a/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /close other tabs/i }));

    // The failed tab needs no question; the two with a shell share one.
    await vi.waitFor(() =>
      expect(useDialogsStore.getState().confirmClosePane).toEqual({ kind: "tabs", tabIds: ["b", "c"] }),
    );
    expect(useDialogsStore.getState().closePaneQueue).toEqual([]);
    expect(useTerminalsStore.getState().tabs.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(await screen.findByText("Close 2 tabs?")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-close-pane-confirm"));
    });
    await vi.waitFor(() =>
      expect(useTerminalsStore.getState().tabs.map((t) => t.id)).toEqual(["a"]),
    );
  });
});
