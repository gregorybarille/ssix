import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import {
  attachOutput,
  deliverChannelMessage,
  disposeOutput,
  OutputSink,
  registerOutputSink,
} from "@/lib/terminalOutput";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";
import { moveTab, receiveMovedTabs, tabMovable } from "@/services/windowMove";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";
import { otherError } from "./backendErrors";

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
const destroyed = vi.hoisted(() => [] as string[]);
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: {
    getByLabel: async (label: string) => ({ destroy: async () => void destroyed.push(label) }),
  },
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
    rows: 24,
    buffer: { active: { cursorX: 0, cursorY: 0 } },
    modes: { originMode: false },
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
  destroyed.length = 0;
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

  it("does not move a tab on again while it still waits for its scrollback", () => {
    const sink = shown("s1");
    // Moved here: its output held until the first window's scrollback comes.
    sink.hold();
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("s1")] }], activeTabId: "t1" });
    expect(tabMovable(useTerminalsStore.getState().tabs[0])).toBe(false);
    expect(tabMovable(useTerminalsStore.getState().tabs[0], "s1")).toBe(false);
    sink.release(new TextEncoder().encode("SCROLLBACK"));
    expect(tabMovable(useTerminalsStore.getState().tabs[0])).toBe(true);
    disposeOutput("s1");
  });

  it("moves a tab once at a time: a second move while the first waits does nothing", async () => {
    const sink = shown("d1");
    useTerminalsStore.setState({ tabs: [{ id: "t5", panes: [live("d1")] }], activeTabId: "t5" });
    let answer: () => void = () => {};
    bus.answer = (_to, event, payload) => {
      if (event !== "ssix:tab:adopt") return;
      answer = () => {
        deliverChannelMessage(sink, { kind: "moved" });
        hear(bus.here, "ssix:tab:adopted", { moveId: (payload as { moveId: string }).moveId, sessionIds: ["d1"] });
      };
    };
    const first = moveTab("t5", "main");
    await vi.waitFor(() => expect(bus.sent).toHaveLength(1));
    expect(tabMovable(useTerminalsStore.getState().tabs[0])).toBe(false);
    await moveTab("t5", "main");
    expect(bus.sent).toHaveLength(1);
    answer();
    await first;
    expect(useTerminalsStore.getState().tabs).toEqual([]);
    unregisterTerminal("d1");
  });

  it("closes a window it opened when the window takes none of the tab", async () => {
    shown("e1");
    useTerminalsStore.setState({ tabs: [{ id: "t6", panes: [live("e1")] }], activeTabId: "t6" });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "open_detached_window") return undefined;
      setTimeout(() => hear(bus.global, "ssix:window:ready", { label: "detached-8" }), 5);
      return "detached-8";
    });
    targetTakes([], {});
    await expect(moveTab("t6", "new")).rejects.toThrow("took none");
    expect(destroyed).toEqual(["detached-8"]);
    expect(useTerminalsStore.getState().tabs[0].panes[0].sessionId).toBe("e1");
    unregisterTerminal("e1");
    disposeOutput("e1");
  });

  it("does not move a tab whose shell dropped while its new window opened", async () => {
    shown("h1");
    useTerminalsStore.setState({ tabs: [{ id: "t9", panes: [live("h1")] }], activeTabId: "t9" });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "open_detached_window") return undefined;
      // The connection drops before the window is ready: the pane's state would not travel.
      useTerminalsStore.setState({
        tabs: [{ id: "t9", panes: [{ ...live("h1"), reconnect: { phase: "stopped", message: "lost" } }] }],
      });
      setTimeout(() => hear(bus.global, "ssix:window:ready", { label: "detached-11" }), 5);
      return "detached-11";
    });
    await expect(moveTab("t9", "new")).rejects.toThrow("no longer");
    expect(bus.sent).toEqual([]);
    expect(destroyed).toEqual(["detached-11"]);
    expect(useTerminalsStore.getState().tabs[0].panes[0].sessionId).toBe("h1");
    unregisterTerminal("h1");
    disposeOutput("h1");
  });

  it("closes a window it opened when the tab could not even be sent to it", async () => {
    shown("g1");
    useTerminalsStore.setState({ tabs: [{ id: "t8", panes: [live("g1")] }], activeTabId: "t8" });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "open_detached_window") return undefined;
      setTimeout(() => hear(bus.global, "ssix:window:ready", { label: "detached-10" }), 5);
      return "detached-10";
    });
    bus.answer = (_to, event) => {
      if (event === "ssix:tab:adopt") throw new Error("not delivered");
    };
    await expect(moveTab("t8", "new")).rejects.toThrow("not delivered");
    expect(destroyed).toEqual(["detached-10"]);
    unregisterTerminal("g1");
    disposeOutput("g1");
  });

  it("leaves a window that may have taken sessions when it does not answer in time", async () => {
    shown("f1");
    useTerminalsStore.setState({ tabs: [{ id: "t7", panes: [live("f1")] }], activeTabId: "t7" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd !== "open_detached_window") return undefined;
        setTimeout(() => hear(bus.global, "ssix:window:ready", { label: "detached-9" }), 5);
        return "detached-9";
      });
      // The page is slow to answer: it may already have attached some sessions.
      const move = moveTab("t7", "new");
      const failed = expect(move).rejects.toThrow("did not take");
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(20_000);
      await failed;
      // Destroyed, it would end the sessions it took (`windows::destroyed`).
      expect(destroyed).toEqual([]);
    } finally {
      vi.useRealTimers();
      unregisterTerminal("f1");
      disposeOutput("f1");
    }
  });

  it("moves one pane of a split alone, as a tab of its own, and leaves the others where they are", async () => {
    const b = shown("p-b");
    const layout = { kind: "split" as const, direction: "horizontal" as const, children: [
      { kind: "pane" as const, sessionId: "p-a" },
      { kind: "pane" as const, sessionId: "p-b" },
    ] };
    // The pane that stays failed: it does not hold back the one that moves.
    const stays = { ...live("p-a"), error: otherError("refused") };
    useTerminalsStore.setState({
      tabs: [{ id: "tp", panes: [stays, live("p-b")], layout, focusedPaneId: "p-a" }],
      activeTabId: "tp",
    });
    expect(tabMovable(useTerminalsStore.getState().tabs[0])).toBe(false);
    expect(tabMovable(useTerminalsStore.getState().tabs[0], "p-b")).toBe(true);
    expect(tabMovable(useTerminalsStore.getState().tabs[0], "p-a")).toBe(false);
    targetTakes(["p-b"], { "p-b": b });

    await moveTab("tp", "main", "p-b");

    const adopt = bus.sent[0].payload as { panes: { sessionId: string }[]; layout?: unknown; focusedPaneId?: string };
    expect(adopt.panes.map((p) => p.sessionId)).toEqual(["p-b"]);
    expect(adopt.layout).toBeUndefined();
    expect(adopt.focusedPaneId).toBe("p-b");
    expect(bus.sent.filter(({ event }) => event === "ssix:tab:scrollback").map(({ payload }) => payload)).toEqual([
      { sessionId: "p-b", data: "SCROLLBACK" },
    ]);
    const [left] = useTerminalsStore.getState().tabs;
    expect(left.panes.map((p) => p.sessionId)).toEqual(["p-a"]);
    expect(left.layout).toBeUndefined();
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ssh_disconnect")).toEqual([]);
    unregisterTerminal("p-b");
  });

  it("does not move a pane that is not a live shell, nor one of another tab", async () => {
    useTerminalsStore.setState({
      tabs: [{ id: "tq", panes: [live("q-a"), { ...live("q-b"), ended: true }] }],
      activeTabId: "tq",
    });
    await moveTab("tq", "main", "q-b");
    await moveTab("tq", "main", "elsewhere");
    expect(bus.sent).toEqual([]);
    expect(useTerminalsStore.getState().tabs[0].panes).toHaveLength(2);
  });

  it("moves only tabs whose panes are all live shells", async () => {
    expect(tabMovable({ id: "t", panes: [live("x")] })).toBe(true);
    expect(tabMovable({ id: "t", panes: [live("x"), { ...live("y"), error: otherError("refused") }] })).toBe(false);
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

  it("waits for a session moved back again, however soon, for its new scrollback", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const stop = await receiveMovedTabs();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const adopt = async (moveId: string) => {
        hear(bus.here, "ssix:tab:adopt", { moveId, from: "detached-1", panes: [live("s5")] });
        await vi.advanceTimersByTimeAsync(0);
      };
      await adopt("detached-1:1");
      hear(bus.here, "ssix:tab:scrollback", { sessionId: "s5", data: "first" });
      // Moved out and back within the first wait's 10 seconds.
      useTerminalsStore.getState().releasePane("s5");
      await vi.advanceTimersByTimeAsync(5_000);
      await adopt("detached-1:2");
      const got: string[] = [];
      attachOutput("s5", { write: (chunk) => got.push(new TextDecoder().decode(chunk)), onEvent: () => {} });
      await vi.advanceTimersByTimeAsync(6_000);
      hear(bus.here, "ssix:tab:scrollback", { sessionId: "s5", data: "second" });
      expect(got).toEqual(["second"]);
    } finally {
      vi.useRealTimers();
      stop();
      disposeOutput("s5");
    }
  });
});
