import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { DetachedApp } from "@/DetachedApp";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";

const events = vi.hoisted(() => ({ emitted: [] as { event: string; payload: unknown }[] }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async (event: string, payload: unknown) => events.emitted.push({ event, payload })),
  emitTo: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: async () => () => {}, setFocus: async () => {} }),
}));
// Terminals need a canvas jsdom does not have; the tab bar is what this is about.
vi.mock("@/components/terminal/Terminal", () => ({ Terminal: () => null }));

const windowMocks = (globalThis as unknown as { __windowMocks: { destroy: ReturnType<typeof vi.fn> } })
  .__windowMocks;
const conn = { id: "c1", name: "web", host: "web", port: 22, type: "direct", credential_id: "k" } as Connection;

const defaults = useSettingsStore.getState().settings;

beforeEach(async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "get_settings" ? defaults : undefined));
  events.emitted.length = 0;
  windowMocks.destroy.mockClear();
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
});

describe("a detached window", () => {
  it("says it is ready for its tab, and has no Settings or new-tab menu", async () => {
    render(<DetachedApp />);
    await waitFor(() => expect(events.emitted.map((e) => e.event)).toContain("ssix:window:ready"));
    expect(screen.queryByTestId("nav-settings")).toBeNull();
    act(() =>
      useTerminalsStore.setState({
        tabs: [{ id: "t", panes: [{ sessionId: "s", connectionName: "web", connection: conn }] }],
        activeTabId: "t",
      }),
    );
    expect(screen.getByRole("tab", { name: /web/ })).toBeInTheDocument();
    expect(screen.queryByTestId("terminal-new-menu")).toBeNull();
  });

  it("closes once its last tab is gone, and not before it had one", async () => {
    render(<DetachedApp />);
    await act(async () => {});
    expect(windowMocks.destroy).not.toHaveBeenCalled();
    act(() =>
      useTerminalsStore.setState({
        tabs: [{ id: "t", panes: [{ sessionId: "s", connectionName: "web", connection: conn }] }],
        activeTabId: "t",
      }),
    );
    act(() => useTerminalsStore.setState({ tabs: [], activeTabId: null }));
    await waitFor(() => expect(windowMocks.destroy).toHaveBeenCalledTimes(1));
  });

  it("keeps right-click from the browser's menu, whose Reload would end the window's sessions", async () => {
    render(<DetachedApp />);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
