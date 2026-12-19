import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import {
  attachOutput,
  deliverChannelMessage,
  hasOutputSink,
  OutputSink,
  registerOutputSink,
} from "@/lib/terminalOutput";
import { MAX_PANES } from "@/lib/paneLayout";
import { recentConnectionIds } from "@/lib/recentConnections";
import { startRun } from "@/services/run";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useToastStore } from "@/store/useToastStore";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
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

describe("connections opened side by side", () => {
  it("opens one tab tiled with a pane each, every pane connecting in its place", async () => {
    let n = 0;
    invokeMock.mockImplementation(async (command: string) => (command === "ssh_connect" ? `session-${++n}` : undefined));
    const conns = ["a", "b", "c", "d"].map((id) => ({ ...conn, id, name: `host-${id}` }));
    const tabId = useTerminalsStore.getState().connectSplit(conns);
    const tab = () => useTerminalsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(useTerminalsStore.getState().activeTabId).toBe(tabId);
    expect(tab().panes.map((p) => p.connectionName)).toEqual(["host-a", "host-b", "host-c", "host-d"]);
    expect(tab().layout).toMatchObject({ kind: "split", direction: "vertical" });
    await vi.waitFor(() => expect(tab().panes.every((p) => p.sessionId.startsWith("session-"))).toBe(true));
    expect(calls("ssh_connect")).toHaveLength(4);
    // The layout follows the panes' new ids.
    const leaves = JSON.stringify(tab().layout);
    for (const p of tab().panes) expect(leaves).toContain(p.sessionId);
  });

  it("takes MAX_PANES at most", async () => {
    let n = 0;
    invokeMock.mockImplementation(async (command: string) => (command === "ssh_connect" ? `split-${++n}` : undefined));
    const conns = Array.from({ length: MAX_PANES + 2 }, (_, i) => ({ ...conn, id: `c${i}`, name: `h${i}` }));
    const tabId = useTerminalsStore.getState().connectSplit(conns);
    const tab = () => useTerminalsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab().panes).toHaveLength(MAX_PANES);
    // Done before the next test: none left connecting.
    await vi.waitFor(() => expect(tab().panes.every((p) => p.sessionId.startsWith("split-"))).toBe(true));
  });
});

describe("the connections opened last", () => {
  it("are noted as they open, and not again by a retry", async () => {
    localStorage.clear();
    await connectLive();
    await useTerminalsStore.getState().connect({ ...conn, id: "c2" });
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "session-1" });
    expect(recentConnectionIds()).toEqual(["c2", "c1"]);
  });
});

describe("a terminal with a login of its own", () => {
  it("says so to the backend, on its Retry too, and no other does", async () => {
    invokeMock.mockRejectedValueOnce({ code: "other", message: "refused" });
    await useTerminalsStore.getState().connect(conn, { newLogin: true });
    const [pane] = useTerminalsStore.getState().tabs[0].panes;
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: pane.sessionId });
    await useTerminalsStore.getState().connect(conn);
    expect(calls("ssh_connect").map(([, args]) => (args as { newLogin: boolean }).newLogin)).toEqual([true, true, false]);
  });
});

describe("a maximized pane", () => {
  const tab = () => useTerminalsStore.getState().tabs[0];
  const p = (sessionId: string) => ({ sessionId, connectionName: sessionId });
  beforeEach(() => {
    useTerminalsStore.setState({ tabs: [{ id: "t", panes: ["a", "b", "c"].map(p) }], activeTabId: "t" });
    useTerminalsStore.getState().toggleMaximized("b");
  });

  it("takes the keyboard's next split, and goes back on a second press", () => {
    expect(tab()).toMatchObject({ maximizedPaneId: "b", focusedPaneId: "b" });
    useTerminalsStore.getState().toggleMaximized("b");
    expect(tab().maximizedPaneId).toBeUndefined();
  });

  it("stays so when a pane behind it closes, until it is the only one", async () => {
    await useTerminalsStore.getState().closePane("a");
    expect(tab().maximizedPaneId).toBe("b");
    await useTerminalsStore.getState().closePane("c");
    expect(tab().maximizedPaneId).toBeUndefined();
  });

  it("shows the others when it closes, and when the tab is split", async () => {
    await useTerminalsStore.getState().connect(conn, { mode: "split_right" });
    expect(tab().panes).toHaveLength(4);
    expect(tab().maximizedPaneId).toBeUndefined();
    useTerminalsStore.getState().toggleMaximized("b");
    await useTerminalsStore.getState().closePane("b");
    expect(tab().maximizedPaneId).toBeUndefined();
  });

  it("is nothing for a tab of one pane", () => {
    useTerminalsStore.setState({ tabs: [{ id: "t", panes: [p("a")] }] });
    useTerminalsStore.getState().toggleMaximized("a");
    expect(tab().maximizedPaneId).toBeUndefined();
  });
});

describe("a command to run in a new terminal", () => {
  const run = { text: "uptime && exit\r", closeOnSuccess: true };

  it("is sent once the shell is there, after a failed attempt's retry too, and never again", async () => {
    let refuse = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command !== "ssh_connect") return undefined;
      if (refuse) throw "refused";
      return "session-1";
    });
    await useTerminalsStore.getState().connect(conn, { mode: "tab", run });
    expect(calls("ssh_write")).toHaveLength(0);
    refuse = false;
    await useTerminalsStore.getState().connect(conn, { mode: "tab", replaceSessionId: pane()!.sessionId });
    expect(calls("ssh_write")).toEqual([["ssh_write", { sessionId: "session-1", data: "uptime && exit\r" }]]);
    expect(pane()).toMatchObject({ sessionId: "session-1", closeOnSuccess: true });

    // The live pane opened again (its shell ended): a plain shell.
    await useTerminalsStore.getState().connect(conn, { mode: "tab", replaceSessionId: "session-1" });
    expect(calls("ssh_write")).toHaveLength(1);
    expect(pane()?.closeOnSuccess).toBeUndefined();
  });

  it("says so in a toast when the session dropped before it could be sent", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "ssh_connect") return "session-1";
      if (command === "ssh_write") throw "Session not found";
      return undefined;
    });
    startRun({ runnable: { kind: "command" }, hosts: [conn], command: "uptime", platform: "posix", where: "terminal", closeOnSuccess: false });
    await vi.waitFor(() =>
      expect(useToastStore.getState().toast).toMatchObject({
        kind: "error",
        message: "The command was not sent to web: Session not found",
      }),
    );
  });
});

describe("a shell opened at a folder", () => {
  it("asks the backend to start there, and a retry of the failed pane asks again", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "ssh_connect") throw "refused";
      return undefined;
    });
    await useTerminalsStore.getState().connect(conn, { mode: "tab", remotePath: "/var/www" });
    expect(calls("ssh_connect").map(([, args]) => (args as { remotePath: unknown }).remotePath)).toEqual(["/var/www"]);
    expect(pane()).toMatchObject({ error: { message: "refused" }, remotePath: "/var/www" });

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

describe("a shell that ended", () => {
  it("is opened again in its pane, which is a live one from then on", async () => {
    await connectLive();
    useTerminalsStore.getState().markSessionEnded("session-1");
    expect(pane()).toMatchObject({ sessionId: "session-1", ended: true });

    let whileConnecting: unknown;
    invokeMock.mockImplementation(async (command: string) => {
      if (command !== "ssh_connect") return undefined;
      whileConnecting = { ...pane() };
      return "session-2";
    });
    await useTerminalsStore.getState().connect(conn, { replaceSessionId: "session-1" });
    // Connecting: nothing of the old shell is left to type into or to ask about.
    expect(whileConnecting).toMatchObject({ sessionId: "session-1", retrying: true });
    expect((whileConnecting as { ended?: boolean }).ended).toBeUndefined();
    expect(useTerminalsStore.getState().tabs).toHaveLength(1);
    expect(pane()!.sessionId).toBe("session-2");
    expect(pane()!.ended).toBeUndefined();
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
      error: { code: "other", message: "Password auth failed: nope" },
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

  it("keeps the changed host key a stop reports, for the pane's trust button", async () => {
    await connectLive();
    deliverChannelMessage(lastSink(), {
      kind: "reconnect_stopped",
      code: "host_key_mismatch",
      message: "The host key for web:22 has changed.",
      host_key: { host: "web", port: 22, fingerprint: "SHA256:new" },
    });
    expect(pane()?.error).toEqual({
      code: "host_key_mismatch",
      message: "The host key for web:22 has changed.",
      host_key: { host: "web", port: 22, fingerprint: "SHA256:new" },
    });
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
    expect(pane()).toMatchObject({ retrying: false, error: { message: "Session not found" } });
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

  it("leaves Terminals for Connections with its last tab, and leaves any other view alone", async () => {
    const { useViewStore } = await import("@/store/useViewStore");
    for (const close of ["pane", "tab"] as const) {
      // A shell that closes its pane by itself while the user is in Files.
      await connectLive();
      useViewStore.setState({ view: "files" });
      if (close === "pane") await useTerminalsStore.getState().closePane("session-1");
      else await useTerminalsStore.getState().closeTab(useTerminalsStore.getState().tabs[0].id);
      expect(useTerminalsStore.getState().tabs).toHaveLength(0);
      expect(useViewStore.getState().view).toBe("files");
    }

    await connectLive();
    useViewStore.setState({ view: "terminals" });
    await useTerminalsStore.getState().closePane("session-1");
    expect(useViewStore.getState().view).toBe("connections");
  });
});

describe("a first connection", () => {
  it("keeps failing in place: no reconnect state, no automatic retry", async () => {
    invokeMock.mockImplementationOnce(async () => {
      throw "TCP connect to web.example:22 failed: refused";
    });
    await useTerminalsStore.getState().connect(conn);
    expect(pane()?.error?.message).toContain("refused");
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
    const tab = (id: string) => ({ id, panes: [] });
    useTerminalsStore.setState({ tabs: [tab("t1"), tab("t2")], activeTabId: "t1" });
    let leave: (() => void) | null = null;
    useViewStore.setState({ view: "settings", leaveGuards: [(proceed) => { leave = proceed; }] });
    try {
      useTerminalsStore.getState().selectTabByIndex(1);
      useTerminalsStore.setState({ tabs: [tab("t1")] });
      leave!();
      expect(useViewStore.getState().view).toBe("terminals");
      expect(useTerminalsStore.getState().activeTabId).toBe("t1");
    } finally {
      useViewStore.setState({ view: "connections", leaveGuards: [] });
      useTerminalsStore.setState({ tabs: [], activeTabId: null });
    }
  });
});

describe("splits", () => {
  let next = 0;
  beforeEach(() => {
    next = 0;
    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? `s${++next}` : undefined,
    );
  });
  const store = () => useTerminalsStore.getState();
  const tab = () => store().tabs[0];

  it("split the pane last focused, nesting across and joining along", async () => {
    await store().connect(conn); // s1
    await store().connect(conn, { mode: "split_right" }); // s1 | s2
    store().focusPane("s1");
    await store().connect(conn, { mode: "split_down" }); // (s1 / s3) | s2
    store().focusPane("s2");
    await store().connect(conn, { mode: "split_right" }); // (s1 / s3) | s2 | s4
    expect(tab().layout).toEqual({
      kind: "split",
      direction: "horizontal",
      children: [
        {
          kind: "split",
          direction: "vertical",
          children: [
            { kind: "pane", sessionId: "s1" },
            { kind: "pane", sessionId: "s3" },
          ],
        },
        { kind: "pane", sessionId: "s2" },
        { kind: "pane", sessionId: "s4" },
      ],
    });
    expect(tab().panes.map((p) => p.sessionId)).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("follow a placeholder's new session id in the layout and the focus", async () => {
    await store().connect(conn);
    let release!: (id: string) => void;
    invokeMock.mockImplementation((command: string) =>
      command === "ssh_connect" ? new Promise((resolve) => (release = resolve)) : Promise.resolve(undefined),
    );
    const opening = store().connect(conn, { mode: "split_down" });
    await vi.waitFor(() => expect(release).toBeDefined());
    const placeholder = tab().panes[1].sessionId;
    store().focusPane(placeholder);
    release("s9");
    await opening;
    expect(tab().focusedPaneId).toBe("s9");
    expect(JSON.stringify(tab().layout)).toContain('"s9"');
    expect(JSON.stringify(tab().layout)).not.toContain(placeholder);
  });

  it("fold when a pane closes, and drop the layout at one pane", async () => {
    await store().connect(conn);
    await store().connect(conn, { mode: "split_right" });
    store().focusPane("s2");
    await store().connect(conn, { mode: "split_down" }); // s1 | (s2 / s3)
    await store().closePane("s2");
    expect(tab().layout).toEqual({
      kind: "split",
      direction: "horizontal",
      children: [
        { kind: "pane", sessionId: "s1" },
        { kind: "pane", sessionId: "s3" },
      ],
    });
    await store().closePane("s1");
    expect(tab().layout).toBeUndefined();
    expect(tab().panes.map((p) => p.sessionId)).toEqual(["s3"]);
  });

  it("open a new tab once the tab is full", async () => {
    await store().connect(conn);
    for (let i = 1; i < MAX_PANES; i++) await store().connect(conn, { mode: "split_right" });
    expect(store().tabs).toHaveLength(1);
    await store().connect(conn, { mode: "split_right" });
    expect(store().tabs.map((t) => t.panes.length)).toEqual([MAX_PANES, 1]);
  });
});

describe("tabs moved between windows", () => {
  const live = (sessionId: string) => ({ sessionId, connectionName: sessionId, connection: conn });

  it("drops a pane moved away without disconnecting it", async () => {
    invokeMock.mockReset();
    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [live("s1")] }, { id: "t2", panes: [live("s2")] }],
      activeTabId: "t1",
    });
    useTerminalsStore.getState().releasePane("s1");
    expect(useTerminalsStore.getState().tabs.map((t) => t.id)).toEqual(["t2"]);
    expect(useTerminalsStore.getState().activeTabId).toBe("t2");
    expect(calls("ssh_disconnect")).toEqual([]);
  });

  it("leaves alone a pane closed after it moved away: the other window has its session", async () => {
    invokeMock.mockReset();
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("s1")] }], activeTabId: "t1" });
    useTerminalsStore.getState().releasePane("s1");
    // "Close terminal?" was open during the move, and its Close is pressed now.
    await useTerminalsStore.getState().closePane("s1");
    expect(calls("ssh_disconnect")).toEqual([]);
  });

  it("acknowledges every byte the moved pane's terminal took, so the shell never waits for it", async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    const sink = new OutputSink();
    registerOutputSink("s1", sink);
    // Parsed at once, but under one lump of acknowledgements: still owed.
    attachOutput("s1", { write: (_chunk, done) => done?.(), onEvent: () => {} });
    sink.push(new Uint8Array(200 * 1024));
    // A chunk the terminal still had when it went is owed too.
    attachOutput("s1", { write: () => {}, onEvent: () => {} });
    sink.push(new Uint8Array(4 * 1024));
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("s1")] }], activeTabId: "t1" });
    useTerminalsStore.getState().releasePane("s1");
    const acked = calls("ssh_output_ack").reduce((sum, [, args]) => sum + (args as { bytes: number }).bytes, 0);
    expect(acked).toBe(204 * 1024);
    expect(hasOutputSink("s1")).toBe(false);
  });

  it("takes a moved tab's sessions over, leaving out one that could not be attached", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "ssh_attach_output" && (args as { sessionId: string }).sessionId === "gone") {
        throw "Session not found";
      }
      return undefined;
    });
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
    const taken = await useTerminalsStore.getState().adoptTab({
      panes: [live("a"), live("gone")],
      layout: {
        kind: "split",
        direction: "horizontal",
        children: [
          { kind: "pane", sessionId: "a" },
          { kind: "pane", sessionId: "gone" },
        ],
      },
      focusedPaneId: "gone",
    });
    expect(taken).toEqual(["a"]);
    expect(calls("ssh_attach_output").map(([, args]) => (args as { sessionId: string }).sessionId)).toEqual([
      "a",
      "gone",
    ]);
    const [tab] = useTerminalsStore.getState().tabs;
    expect(tab.panes.map((p) => p.sessionId)).toEqual(["a"]);
    expect(tab.layout).toBeUndefined();
    expect(tab.focusedPaneId).toBeUndefined();
    expect(useTerminalsStore.getState().activeTabId).toBe(tab.id);
    expect(hasOutputSink("a")).toBe(true);
    expect(hasOutputSink("gone")).toBe(false);
  });
});

describe("a connection saved without a credential", () => {
  const asking: Connection = { ...conn, id: "c-ask", credential_id: undefined, ask_login: true };
  const prompt = () => useAuthPromptStore.getState().prompts[pane()!.sessionId];

  it("asks in its pane for a user name and password, and sends them with that connect only", async () => {
    const connecting = useTerminalsStore.getState().connect(asking);
    await vi.waitFor(() => expect(prompt()).toBeDefined());
    expect(prompt()).toMatchObject({ host: "web.example:22", username: "" });
    expect(prompt().prompts.map((field) => field.echo)).toEqual([true, false]);
    expect(calls("ssh_connect")).toHaveLength(0);

    await expect(useAuthPromptStore.getState().answer(pane()!.sessionId, [" ", "pw"])).rejects.toThrow(
      "Type a user name",
    );
    await useAuthPromptStore.getState().answer(pane()!.sessionId, [" root ", "pw"]);
    await connecting;
    expect(calls("ssh_connect")).toHaveLength(1);
    expect((calls("ssh_connect")[0][1] as { login: unknown }).login).toEqual({ username: "root", password: "pw" });
    expect(calls("ssh_auth_answer")).toHaveLength(0);
    expect(pane()?.sessionId).toBe("session-1");
  });

  it("closing the pane while it asks connects nothing", async () => {
    const connecting = useTerminalsStore.getState().connect(asking);
    await vi.waitFor(() => expect(prompt()).toBeDefined());
    await useTerminalsStore.getState().closePane(pane()!.sessionId);
    await connecting;
    expect(calls("ssh_connect")).toHaveLength(0);
    expect(calls("ssh_auth_cancel")).toHaveLength(0);
    expect(useTerminalsStore.getState().tabs).toEqual([]);
  });

  it("a credential deleted since does not make a connection ask", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "ssh_connect") throw "Credential is required";
      return undefined;
    });
    await useTerminalsStore.getState().connect({ ...conn, credential_id: undefined });
    expect(calls("ssh_connect")).toHaveLength(1);
    expect(useAuthPromptStore.getState().prompts).toEqual({});
  });

  it("Retry after a dropped session ends it and asks again, not resending the login", async () => {
    const connecting = useTerminalsStore.getState().connect(asking);
    await vi.waitFor(() => expect(prompt()).toBeDefined());
    await useAuthPromptStore.getState().answer(pane()!.sessionId, ["root", "old"]);
    await connecting;
    // The server dropped the shell, and refused the login on reconnect.
    useTerminalsStore.setState((state) => ({
      tabs: state.tabs.map((t) => ({
        ...t,
        panes: t.panes.map((p) => ({ ...p, reconnect: { phase: "stopped" } as never })),
      })),
    }));

    const retry = useTerminalsStore.getState().connect(asking, { replaceSessionId: "session-1" });
    await vi.waitFor(() => expect(prompt()).toBeDefined());
    expect(calls("ssh_disconnect").map(([, args]) => args)).toEqual([{ sessionId: "session-1" }]);
    expect(calls("ssh_reconnect")).toHaveLength(0);
    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? "session-2" : undefined,
    );
    await useAuthPromptStore.getState().answer(pane()!.sessionId, ["root", "new"]);
    await retry;
    expect((calls("ssh_connect")[1][1] as { login: unknown }).login).toEqual({ username: "root", password: "new" });
    expect(pane()).toMatchObject({ sessionId: "session-2" });
    expect(pane()?.reconnect).toBeUndefined();
  });

  it("a connection with a credential asks nothing", async () => {
    await connectLive();
    expect((calls("ssh_connect")[0][1] as { login: unknown }).login).toBeNull();
  });
});
