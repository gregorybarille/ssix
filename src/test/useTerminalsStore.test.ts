import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { deliverChannelMessage, hasOutputSink, OutputSink } from "@/lib/terminalOutput";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const sinks: OutputSink[] = [];
vi.mock("@/lib/terminalOutput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/terminalOutput")>();
  return {
    ...actual,
    createOutputChannel: vi.fn(async () => {
      const sink = new actual.OutputSink();
      sinks.push(sink);
      return { channel: {}, sink };
    }),
  };
});

const invokeMock = vi.mocked(invoke);

const conn: Connection = {
  id: "c1",
  name: "web",
  host: "web.example",
  port: 22,
  type: "direct",
  credential_id: "cred-1",
  tags: [],
};

const pane = () => useTerminalsStore.getState().tabs[0]?.panes[0];
const calls = (command: string) => invokeMock.mock.calls.filter(([name]) => name === command);
const lastSink = () => sinks[sinks.length - 1];

/** Open a session whose `ssh_connect` returned `session-1`. */
async function connectLive() {
  await useTerminalsStore.getState().connect(conn);
  expect(pane()?.sessionId).toBe("session-1");
}

const reconnecting = (attempt = 1) => ({
  kind: "reconnecting",
  attempt,
  max_attempts: 5,
  delay_ms: 2000,
  message: "SSH read error: gone",
});

beforeEach(() => {
  sinks.length = 0;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) =>
    command === "ssh_connect" ? "session-1" : undefined,
  );
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
});

describe("a shell opened at a folder", () => {
  it("asks the backend to start there, and a retry of the failed pane asks again", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "ssh_connect") throw "refused";
      return undefined;
    });
    await useTerminalsStore.getState().connect(conn, { mode: "tab", remotePath: "/var/www" });
    expect(calls("ssh_connect").map(([, args]) => (args as { remotePath: unknown }).remotePath)).toEqual(["/var/www"]);
    expect(pane()).toMatchObject({ error: "refused", remotePath: "/var/www" });

    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? "session-1" : undefined,
    );
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: pane()!.sessionId });
    expect((calls("ssh_connect")[1][1] as { remotePath: unknown }).remotePath).toBe("/var/www");
    expect(pane()).toMatchObject({ sessionId: "session-1", remotePath: "/var/www" });
  });

  it("is not asked for otherwise", async () => {
    await connectLive();
    expect((calls("ssh_connect")[0][1] as { remotePath: unknown }).remotePath).toBeNull();
  });
});

describe("a long command that ended off screen", () => {
  it("marks the pane until its tab is shown", async () => {
    await connectLive();
    useTerminalsStore.getState().noteCommandFinished("session-1");
    expect(pane()?.commandFinished).toBe(true);
    useTerminalsStore.getState().clearCommandFinished(useTerminalsStore.getState().tabs[0].id);
    expect(pane()?.commandFinished).toBeUndefined();
  });

  it("marks nothing for a pane closed meanwhile", () => {
    useTerminalsStore.getState().noteCommandFinished("gone");
    expect(useTerminalsStore.getState().tabs).toEqual([]);
  });
});

describe("a shell that lost its connection", () => {
  it("stays in its pane under the same session while its worker reconnects", async () => {
    await connectLive();

    deliverChannelMessage(lastSink(), reconnecting());
    expect(pane()).toMatchObject({
      sessionId: "session-1",
      retrying: true,
      reconnect: { phase: "waiting", attempt: 1, maxAttempts: 5, message: "SSH read error: gone" },
    });
    expect(pane()?.error).toBeUndefined();

    deliverChannelMessage(lastSink(), { kind: "reconnected" });
    expect(pane()).toMatchObject({ sessionId: "session-1", retrying: false });
    expect(pane()?.reconnect).toBeUndefined();
    expect(calls("ssh_connect")).toHaveLength(1);
  });

  it("shows why it stopped trying", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), {
      kind: "reconnect_stopped",
      message: "Password auth failed: nope",
    });
    expect(pane()).toMatchObject({
      retrying: false,
      error: "Password auth failed: nope",
      reconnect: { phase: "stopped" },
    });
  });

  it("applies an event that came before ssh_connect returned", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command !== "ssh_connect") return undefined;
      deliverChannelMessage(lastSink(), reconnecting());
      return "session-1";
    });
    await connectLive();
    expect(pane()?.reconnect?.phase).toBe("waiting");
  });

  it("asks its worker to retry instead of opening another session", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), { kind: "reconnect_stopped", message: "refused" });

    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "session-1" });

    expect(invokeMock).toHaveBeenCalledWith("ssh_reconnect", { sessionId: "session-1" });
    expect(calls("ssh_connect")).toHaveLength(1);
    expect(pane()).toMatchObject({ sessionId: "session-1", retrying: true });
  });

  it("starts over when its worker is gone", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), { kind: "reconnect_stopped", message: "refused" });
    invokeMock.mockImplementationOnce(async () => {
      throw "Session not found";
    });

    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "session-1" });
    expect(pane()).toMatchObject({ retrying: false, error: "Session not found" });
    expect(pane()?.reconnect).toBeUndefined();

    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? "session-2" : undefined,
    );
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "session-1" });
    expect(calls("ssh_connect")).toHaveLength(2);
    expect(pane()?.sessionId).toBe("session-2");
    expect(hasOutputSink("session-1")).toBe(false);
    expect(hasOutputSink("session-2")).toBe(true);
  });

  it("opens nothing when its pane closed before the retry", async () => {
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "closed-pane" });
    expect(calls("ssh_connect")).toHaveLength(0);
    expect(useTerminalsStore.getState().tabs).toHaveLength(0);
  });

  it("cancels through the worker, which then reports the stop", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), reconnecting());

    await useTerminalsStore.getState().cancelReconnect("session-1");

    expect(invokeMock).toHaveBeenCalledWith("ssh_cancel_reconnect", { sessionId: "session-1" });
    expect(pane()?.reconnect?.phase).toBe("waiting");
    deliverChannelMessage(lastSink(), { kind: "reconnect_stopped", message: "gone" });
    expect(pane()?.reconnect?.phase).toBe("stopped");
  });

  it("is disconnected when its pane closes while reconnecting", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), reconnecting());

    await useTerminalsStore.getState().closePane("session-1");

    expect(useTerminalsStore.getState().tabs).toHaveLength(0);
    expect(invokeMock).toHaveBeenCalledWith("ssh_disconnect", { sessionId: "session-1" });
  });

  it("is disconnected when its tab closes while reconnecting", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), reconnecting());
    const tabId = useTerminalsStore.getState().tabs[0].id;

    await useTerminalsStore.getState().closeTab(tabId);

    expect(useTerminalsStore.getState().tabs).toHaveLength(0);
    expect(invokeMock).toHaveBeenCalledWith("ssh_disconnect", { sessionId: "session-1" });
  });
});

describe("a first connection", () => {
  it("keeps failing in place: no reconnect state, no automatic retry", async () => {
    invokeMock.mockImplementationOnce(async () => {
      throw "TCP connect to web.example:22 failed: refused";
    });
    await useTerminalsStore.getState().connect(conn);
    expect(pane()?.error).toContain("refused");
    expect(pane()?.reconnect).toBeUndefined();
    expect(calls("ssh_reconnect")).toHaveLength(0);

    await useTerminalsStore.getState().connect(conn, { replaceSessionId: pane()!.sessionId });
    expect(pane()?.sessionId).toBe("session-1");
    expect(pane()?.error).toBeUndefined();
  });

  it("drops a session that arrives after its placeholder pane closed", async () => {
    let finish: (id: string) => void = () => {};
    invokeMock.mockImplementationOnce(
      () => new Promise<string>((resolve) => { finish = resolve; }) as never,
    );
    const connecting = useTerminalsStore.getState().connect(conn);
    await vi.waitFor(() => expect(calls("ssh_connect")).toHaveLength(1));

    await useTerminalsStore.getState().closePane(pane()!.sessionId);
    finish("late-session");
    await connecting;

    expect(invokeMock).toHaveBeenCalledWith("ssh_disconnect", { sessionId: "late-session" });
    expect(useTerminalsStore.getState().tabs).toHaveLength(0);
  });
});

describe("two connects to one connection at once", () => {
  it("give each pane its own placeholder, even in the same millisecond", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    invokeMock.mockImplementation(() => new Promise(() => {}));
    void useTerminalsStore.getState().connect(conn);
    void useTerminalsStore.getState().connect(conn);
    const ids = useTerminalsStore.getState().tabs.flatMap((t) => t.panes.map((p) => p.sessionId));
    now.mockRestore();
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("tab ids", () => {
  it("stay unique for tabs opened in the same millisecond", async () => {
    // Connect all opens its tabs within one millisecond.
    const now = vi.spyOn(Date, "now").mockReturnValue(1);
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      await useTerminalsStore.getState().connect(conn);
      await useTerminalsStore.getState().connect({ ...conn, id: "c2" });
    } finally {
      now.mockRestore();
      random.mockRestore();
    }
    const ids = useTerminalsStore.getState().tabs.map((t) => t.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("selectTabByIndex behind a form", () => {
  it("selects no tab that closed while the discard prompt was open", async () => {
    const { useViewStore } = await import("@/store/useViewStore");
    const tab = (id: string) => ({ id, mode: "single" as const, panes: [] });
    useTerminalsStore.setState({ tabs: [tab("t1"), tab("t2")], activeTabId: "t1" });
    let leave: (() => void) | null = null;
    useViewStore.setState({ view: "settings", leaveGuard: (proceed) => { leave = proceed; } });
    try {
      useTerminalsStore.getState().selectTabByIndex(1);
      useTerminalsStore.setState({ tabs: [tab("t1")] });
      leave!();
      expect(useViewStore.getState().view).toBe("terminals");
      expect(useTerminalsStore.getState().activeTabId).toBe("t1");
    } finally {
      useViewStore.setState({ view: "connections", leaveGuard: null });
      useTerminalsStore.setState({ tabs: [], activeTabId: null });
    }
  });
});
