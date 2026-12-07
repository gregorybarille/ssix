import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import {
  attachOutput,
  deliverChannelMessage,
  disposeOutput,
  OutputSink,
  registerOutputSink,
} from "@/lib/terminalOutput";
import { registerTerminal, unregisterTerminal } from "@/lib/terminalRegistry";
import { moveTab, receiveMovedTabs, tabMovable } from "@/lib/windowMove";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

type Handler = (event: { payload: never }) => void;
/** Listeners by event name: `global` heard every window's, `here` this window's. */
const bus = vi.hoisted(() => ({
  global: new Map<string, Handler>(),
  here: new Map<string, Handler>(),
  sent: [] as { to: string; event: string; payload: unknown }[],
  /** What the other window does when this one sends it something. */
  answer: (_to: string, _event: string, _payload: unknown) => {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: Handler) => {
    bus.global.set(event, handler);
    return () => bus.global.delete(event);
  }),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async (to: string, event: string, payload: unknown) => {
    bus.sent.push({ to, event, payload });
    bus.answer(to, event, payload);
  }),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (event: string, handler: Handler) => {
      bus.here.set(event, handler);
      return () => bus.here.delete(event);
    },
    setFocus: vi.fn(async () => {}),
  }),
}));
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize = () => "SCROLLBACK";
    dispose = () => {};
  },
}));

const conn = { id: "c1", name: "web", host: "web", port: 22, type: "direct", credential_id: "k" } as Connection;
const live = (sessionId: string) => ({ sessionId, connectionName: "web", connection: conn });
const hear = (map: Map<string, Handler>, event: string, payload: unknown) =>
  map.get(event)?.({ payload: payload as never });

/** A session shown here, with a terminal and an output sink. */
function shown(sessionId: string): OutputSink {
  const sink = new OutputSink();
  registerOutputSink(sessionId, sink);
  registerTerminal(sessionId, {
    write: (_data: string, done: () => void) => done(),
    loadAddon: () => {},
  } as never);
  return sink;
}

/** The target takes `taken` of a tab and moves their output, as the backend's attach would. */
function targetTakes(taken: string[], sinks: Record<string, OutputSink>) {
  bus.answer = (_to, event, payload) => {
    if (event !== "ssix:tab:adopt") return;
    for (const id of taken) deliverChannelMessage(sinks[id], { kind: "moved" });
    queueMicrotask(() =>
      hear(bus.here, "ssix:tab:adopted", { moveId: (payload as { moveId: string }).moveId, sessionIds: taken }),
    );
  };
}

beforeEach(() => {
  bus.global.clear();
  bus.here.clear();
  bus.sent.length = 0;
  bus.answer = () => {};
  vi.mocked(invoke).mockReset();
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
});

describe("moving a tab to another window", () => {
  it("sends the tab, then each session's scrollback once its output moved, and keeps it connected", async () => {
    const sink = shown("s1");
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("s1")] }], activeTabId: "t1" });
    targetTakes(["s1"], { s1: sink });

    await moveTab("t1", "main");

    expect(bus.sent.map(({ to, event }) => [to, event])).toEqual([
      ["main", "ssix:tab:adopt"],
      ["main", "ssix:tab:scrollback"],
    ]);
    expect(bus.sent[1].payload).toEqual({ sessionId: "s1", data: "SCROLLBACK" });
    expect(useTerminalsStore.getState().tabs).toEqual([]);
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ssh_disconnect")).toEqual([]);
    unregisterTerminal("s1");
  });

  it("opens a new window and waits for its page before sending the tab", async () => {
    const sink = shown("s2");
    useTerminalsStore.setState({ tabs: [{ id: "t2", panes: [live("s2")] }], activeTabId: "t2" });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "open_detached_window") return undefined;
      setTimeout(() => hear(bus.global, "ssix:window:ready", { label: "detached-7" }), 5);
      return "detached-7";
    });
    targetTakes(["s2"], { s2: sink });

    await moveTab("t2", "new");

    expect(bus.sent[0].to).toBe("detached-7");
    expect(useTerminalsStore.getState().tabs).toEqual([]);
    unregisterTerminal("s2");
  });

  it("keeps here the panes the target did not take", async () => {
    const a = shown("a");
    shown("b");
    useTerminalsStore.setState({ tabs: [{ id: "t3", panes: [live("a"), live("b")] }], activeTabId: "t3" });
    targetTakes(["a"], { a });

    await moveTab("t3", "main");

    expect(useTerminalsStore.getState().tabs[0].panes.map((p) => p.sessionId)).toEqual(["b"]);
    unregisterTerminal("a");
    unregisterTerminal("b");
    disposeOutput("b");
  });

  it("moves only tabs whose panes are all live shells", async () => {
    expect(tabMovable({ id: "t", panes: [live("x")] })).toBe(true);
    expect(tabMovable({ id: "t", panes: [live("x"), { ...live("y"), error: "refused" }] })).toBe(false);
    expect(tabMovable({ id: "t", panes: [{ ...live("x"), retrying: true }] })).toBe(false);
    useTerminalsStore.setState({ tabs: [{ id: "t4", panes: [{ ...live("z"), ended: true }] }] });
    await moveTab("t4", "main");
    expect(bus.sent).toEqual([]);
  });
});

describe("taking a tab moved here", () => {
  it("attaches its sessions, answers with them, and writes the scrollback before the live output", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const stop = await receiveMovedTabs();
    hear(bus.here, "ssix:tab:adopt", { moveId: "main:1", from: "main", panes: [live("s9")] });
    await vi.waitFor(() => expect(bus.sent).toHaveLength(1));
    expect(bus.sent[0]).toEqual({
      to: "main",
      event: "ssix:tab:adopted",
      payload: { moveId: "main:1", sessionIds: ["s9"] },
    });
    expect(useTerminalsStore.getState().tabs[0].panes[0].sessionId).toBe("s9");

    const got: string[] = [];
    attachOutput("s9", { write: (chunk) => got.push(new TextDecoder().decode(chunk)), onEvent: () => {} });
    expect(got).toEqual([]);
    hear(bus.here, "ssix:tab:scrollback", { sessionId: "s9", data: "old screen" });
    expect(got).toEqual(["old screen"]);
    stop();
    disposeOutput("s9");
  });
});
