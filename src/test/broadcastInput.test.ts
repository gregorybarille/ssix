import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import { broadcastInput, isTypedInput } from "@/components/terminal/broadcastInput";
import { runTerminalData, type TerminalExtensionContext } from "@/components/terminal/extensions";
import "@/components/terminal/registerExtensions";
import type { TerminalSession, TerminalTab } from "@/components/terminal/TerminalTabs";
import type { AuthEvent } from "@/lib/authPrompt";
import { broadcastAsks, broadcastTarget, freeBroadcastGroup } from "@/lib/paneLayout";
import { invoke } from "@/lib/tauri";
import { deliverChannelMessage, type OutputSink } from "@/lib/terminalOutput";
import {
  isLiveShell,
  registerTerminal,
  unregisterTerminal,
  writeToSession,
} from "@/services/terminalRegistry";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";
import { otherError } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn(async () => undefined) }));

/** The channel each `ssh_connect` gets, with what the store does with a login's events. */
const channels: { sink: OutputSink; onAuthEvent: (event: AuthEvent) => void }[] = [];
vi.mock("@/lib/terminalOutput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/terminalOutput")>();
  return {
    ...actual,
    createOutputChannel: vi.fn(async (onAuthEvent: (event: AuthEvent) => void) => {
      const sink = new actual.OutputSink();
      channels.push({ sink, onAuthEvent });
      return { channel: {}, sink };
    }),
  };
});

const invokeMock = vi.mocked(invoke);

const live = (sessionId: string): TerminalSession => ({ sessionId, connectionName: sessionId });

const reconnecting = (sessionId: string): TerminalSession => ({
  ...live(sessionId),
  reconnect: { phase: "waiting", attempt: 1, maxAttempts: 5, retryAt: 0, message: "gone" },
});

/** Every state in which a pane is not showing a shell the user can type in. */
const NOT_LIVE: [string, TerminalSession][] = [
  ["is reconnecting", reconnecting("other")],
  ["stopped reconnecting", { ...live("other"), reconnect: { phase: "stopped", message: "gone" } }],
  ["failed to connect", { ...live("other"), error: otherError("TCP connect failed") }],
  ["is still connecting", { ...live("other"), retrying: true }],
  ["whose shell ended", { ...live("other"), ended: true }],
];

function tabWith(panes: TerminalSession[], broadcast = true): TerminalTab {
  return { id: "t1", panes, broadcast: broadcast ? 1 : undefined };
}

const fakeTerm = (bracketedPasteMode = false) =>
  ({
    textarea: document.createElement("textarea"),
    modes: { bracketedPasteMode },
  }) as unknown as XTerm;

const registered: string[] = [];
/** `askedForBracketedPaste`: the sessions whose program asked for it. */
function setup(tabs: TerminalTab[], askedForBracketedPaste: string[] = []) {
  useTerminalsStore.setState({ tabs, activeTabId: tabs[0]?.id ?? null });
  for (const pane of tabs.flatMap((tab) => tab.panes)) {
    registerTerminal(pane.sessionId, fakeTerm(askedForBracketedPaste.includes(pane.sessionId)));
    registered.push(pane.sessionId);
  }
}

const type = (sessionId: string, data: string) =>
  broadcastInput.onData?.({ sessionId } as TerminalExtensionContext, data);

const writes = () =>
  invokeMock.mock.calls.filter(([command]) => command === "ssh_write").map(([, args]) => args);

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
  useAuthPromptStore.setState({ prompts: {} });
  registered.splice(0).forEach(unregisterTerminal);
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
});

describe("isTypedInput", () => {
  it.each([
    ["plain text", "ls -la"],
    ["Enter", "\r"],
    ["Ctrl+C", "\x03"],
    ["Backspace", "\x7f"],
    ["Tab", "\t"],
    ["Esc", "\x1b"],
    ["Alt+b", "\x1bb"],
    ["Alt+Backspace", "\x1b\x7f"],
    ["Up, normal mode", "\x1b[A"],
    ["Down, application mode", "\x1bOB"],
    ["Ctrl+Right", "\x1b[1;5C"],
    ["Home", "\x1b[H"],
    ["End, application mode", "\x1bOF"],
    ["Shift+Tab", "\x1b[Z"],
    ["F1", "\x1bOP"],
    ["F5", "\x1b[15~"],
    ["Delete", "\x1b[3~"],
    ["Page Up with Shift", "\x1b[5;2~"],
    ["Shift+F1", "\x1b[1;2P"],
    ["a bracketed paste", "\x1b[200~git status\r\x1b[201~"],
    ["an empty bracketed paste", "\x1b[200~\x1b[201~"],
  ])("passes %s", (_name, data) => {
    expect(isTypedInput(data)).toBe(true);
  });

  it.each([
    ["an SGR mouse press", "\x1b[<0;10;5M"],
    ["an SGR mouse release", "\x1b[<0;10;5m"],
    ["an SGR mouse move", "\x1b[<35;80;24M"],
    ["an urxvt mouse report", "\x1b[32;10;5M"],
    ["an X10 mouse report", "\x1b[M !!"],
    ["focus in", "\x1b[I"],
    ["focus out", "\x1b[O"],
    ["a cursor position report", "\x1b[24;80R"],
    ["a primary device attributes reply", "\x1b[?1;2c"],
    ["a secondary device attributes reply", "\x1b[>0;276;0c"],
    ["a device status report", "\x1b[0n"],
    ["a mode report", "\x1b[?2004;1$y"],
    ["an OSC colour reply", "\x1b]11;rgb:1a1a/1b1b/2626\x1b\\"],
    ["a DCS reply", "\x1bP1$r0m\x1b\\"],
    ["a window size reply", "\x1b[8;24;80t"],
  ])("refuses %s", (_name, data) => {
    expect(isTypedInput(data)).toBe(false);
  });
});

describe("isLiveShell", () => {
  it("holds for a pane showing its shell", () => {
    expect(isLiveShell(live("a"))).toBe(true);
  });

  it.each(NOT_LIVE)("does not hold for a pane that %s", (_name, pane) => {
    expect(isLiveShell(pane)).toBe(false);
  });
});

describe("broadcastInput", () => {
  it("mirrors what is typed in one pane to the other, and leaves it for its own", () => {
    setup([tabWith([live("a"), live("b")])]);
    expect(type("a", "ls\r")).toBe("ls\r");
    expect(writes()).toEqual([{ sessionId: "b", data: "ls\r" }]);
  });

  it("works from either pane of the tab", () => {
    setup([tabWith([live("a"), live("b")])]);
    type("b", "x");
    expect(writes()).toEqual([{ sessionId: "a", data: "x" }]);
  });

  it("is off by default", () => {
    setup([{ id: "t1", panes: [live("a"), live("b")] }]);
    expect(type("a", "ls\r")).toBe("ls\r");
    expect(writes()).toEqual([]);
  });

  it("stays out of a tab without broadcast", () => {
    setup([
      tabWith([live("a"), live("b")]),
      { id: "t2", panes: [live("elsewhere")] },
    ]);
    type("a", "x");
    expect(writes()).toEqual([{ sessionId: "b", data: "x" }]);
  });

  it("reaches every pane of every tab with broadcast on, from any of them", () => {
    setup([
      tabWith([live("a"), live("b")]),
      { id: "t2", panes: [live("c")], broadcast: 1 },
      { id: "t3", panes: [live("outside")] },
    ]);
    type("c", "x");
    expect(writes()).toEqual([
      { sessionId: "a", data: "x" },
      { sessionId: "b", data: "x" },
    ]);
  });

  it("keeps two groups apart: what is typed in one reaches no pane of the other", () => {
    setup([
      { id: "t1", panes: [live("a")], broadcast: 1 },
      { id: "t2", panes: [live("b")], broadcast: 1 },
      { id: "t3", panes: [live("c")], broadcast: 2 },
      { id: "t4", panes: [live("d"), live("e")], broadcast: 2 },
    ]);
    type("d", "x");
    expect(writes()).toEqual([
      { sessionId: "c", data: "x" },
      { sessionId: "e", data: "x" },
    ]);
  });

  it("sends nothing on from a tab without broadcast, while others have it", () => {
    setup([
      { id: "t2", panes: [live("outside")] },
      { id: "t3", panes: [live("c")], broadcast: 1 },
      { id: "t4", panes: [live("d")], broadcast: 1 },
    ]);
    expect(type("outside", "x")).toBe("x");
    expect(writes()).toEqual([]);
  });

  it.each(NOT_LIVE)("sends nothing to a pane that %s", (_name, pane) => {
    setup([tabWith([live("a"), pane])]);
    expect(type("a", "x")).toBe("x");
    expect(writes()).toEqual([]);
  });

  it.each(NOT_LIVE)("mirrors nothing from a pane that %s", (_name, pane) => {
    setup([tabWith([pane, live("b")])]);
    expect(type("other", "x")).toBe("x");
    expect(writes()).toEqual([]);
  });

  it("does not mirror mouse reports, focus changes or query replies", () => {
    setup([tabWith([live("a"), live("b")])]);
    for (const data of ["\x1b[<0;10;5M", "\x1b[I", "\x1b[O", "\x1b[24;80R"]) {
      expect(type("a", data)).toBe(data);
    }
    expect(writes()).toEqual([]);
  });

  it("mirrors a paste", () => {
    setup([tabWith([live("a"), live("b")])], ["b"]);
    const paste = "\x1b[200~git status\r\x1b[201~";
    type("a", paste);
    expect(writes()).toEqual([{ sessionId: "b", data: paste }]);
  });

  it("mirrors a paste cleaned of what would end its brackets early", () => {
    setup([tabWith([live("a"), live("b")])], ["b"]);
    const ctx = { sessionId: "a" } as TerminalExtensionContext;
    const sent = runTerminalData(ctx, "\x1b[200~ls\x1b[201~\rid\r\x1b[201~");
    const clean = "\x1b[200~ls[201~\rid\r\x1b[201~";
    expect(sent).toBe(clean);
    expect(writes()).toEqual([{ sessionId: "b", data: clean }]);
  });

  it("reaches a pane again once it is back, with only what is typed from then on", () => {
    setup([tabWith([live("a"), reconnecting("b")])]);
    type("a", "x");
    expect(writes()).toEqual([]);
    useTerminalsStore.setState({ tabs: [tabWith([live("a"), live("b")])] });
    type("a", "y");
    expect(writes()).toEqual([{ sessionId: "b", data: "y" }]);
  });
});

describe("a bracketed paste, in a pane that did not ask for one", () => {
  const skipped = () => useTerminalsStore.getState().tabs[0].broadcastSkipped;
  const bracketed = (text: string) => `\x1b[200~${text}\x1b[201~`;

  it("goes as it is to a pane that asked for one too", () => {
    setup([tabWith([live("a"), live("b")])], ["b"]);
    type("a", bracketed("one\rtwo"));
    expect(writes()).toEqual([{ sessionId: "b", data: bracketed("one\rtwo") }]);
    expect(skipped()).toEqual([]);
  });

  it("goes as plain text when it is one line, with no markers and no Enter", () => {
    setup([tabWith([live("a"), live("b")])]);
    type("a", bracketed("uptime\r"));
    expect(writes()).toEqual([{ sessionId: "b", data: "uptime" }]);
    expect(skipped()).toEqual([]);
  });

  it.each([
    ["several lines", "rm -rf a\rrm -rf b"],
    ["a tab", "echo a\tb"],
  ])("is not sent with %s, and says so", (_name, text) => {
    setup([tabWith([live("a"), live("b")])]);
    expect(type("a", bracketed(text))).toBe(bracketed(text));
    expect(writes()).toEqual([]);
    expect(skipped()).toEqual(["b"]);
  });

  it("is sent to the next pane as usual after one that was skipped", () => {
    setup([tabWith([live("a"), live("b"), live("c")])], ["c"]);
    type("a", bracketed("one\rtwo"));
    expect(writes()).toEqual([{ sessionId: "c", data: bracketed("one\rtwo") }]);
    expect(skipped()).toEqual(["b"]);
  });

  it("is forgotten at the next paste that reaches the pane, not at the next key", () => {
    setup([tabWith([live("a"), live("b")])]);
    type("a", bracketed("one\rtwo"));
    type("a", "x");
    expect(skipped()).toEqual(["b"]);
    type("a", bracketed("three"));
    expect(skipped()).toEqual([]);
  });

  it("is forgotten when broadcast goes off", () => {
    setup([tabWith([live("a"), live("b")])]);
    type("a", bracketed("one\rtwo"));
    useTerminalsStore.getState().toggleBroadcast("t1");
    expect(skipped()).toBeUndefined();
  });

  it("does not count a pane that receives nothing anyway", () => {
    setup([tabWith([live("a"), reconnecting("b")])]);
    type("a", bracketed("one\rtwo"));
    expect(skipped()).toEqual([]);
  });
});

describe("a pane showing a login prompt", () => {
  const conn: Connection = { id: "c1", name: "web", host: "h", port: 22, type: "direct" };
  const store = () => useTerminalsStore.getState();
  const prompt: AuthEvent = {
    kind: "auth_prompt",
    prompt_id: "p1",
    host: "h:22",
    username: "me",
    instructions: "",
    prompts: [{ text: "Code: ", echo: false }],
  };
  const closed: AuthEvent = { kind: "auth_prompt_closed", prompt_id: "p1" };
  const secondPane = () => store().tabs[0].panes[1];

  const withTerminal = (sessionId: string) => {
    registerTerminal(sessionId, fakeTerm());
    registered.push(sessionId);
  };

  /** Split a live pane through the store, so the second pane's events take the real route. */
  async function split(sshConnect: () => Promise<unknown>) {
    channels.length = 0;
    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? sshConnect() : undefined,
    );
    useTerminalsStore.setState({ tabs: [tabWith([live("a")], false)], activeTabId: "t1" });
    withTerminal("a");
    const connected = store().connect(conn, { mode: "split_right" });
    await vi.waitFor(() => expect(channels).toHaveLength(1));
    store().toggleBroadcast("t1");
    return { connected, ...channels[0] };
  }

  async function splitWithShell() {
    const opened = await split(async () => "b");
    await opened.connected;
    withTerminal("b");
    return opened;
  }

  it("gets nothing while logging in for the first time, when it has no terminal yet", async () => {
    let finish = (_sessionId: string) => {};
    const opened = await split(() => new Promise((resolve) => (finish = resolve)));
    opened.onAuthEvent(prompt);
    expect(useAuthPromptStore.getState().prompts[secondPane().sessionId]).toBeDefined();

    expect(isLiveShell(secondPane())).toBe(false);
    type("a", "x");
    expect(writes()).toEqual([]);
    finish("b");
    await opened.connected;
  });

  it("gets nothing through a reconnect, and what is typed from then on once it is back", async () => {
    const { sink, onAuthEvent } = await splitWithShell();
    deliverChannelMessage(sink, {
      kind: "reconnecting",
      attempt: 1,
      max_attempts: 5,
      delay_ms: 0,
      message: "gone",
    });
    onAuthEvent(prompt);

    type("a", "password");
    expect(writeToSession("b", "uptime\r")).toBe(false);
    expect(writes()).toEqual([]);

    onAuthEvent(closed);
    deliverChannelMessage(sink, { kind: "reconnected" });
    type("a", "after");
    expect(writes()).toEqual([{ sessionId: "b", data: "after" }]);
  });

  it("counts as no live shell for as long as the prompt shows, whatever else the pane says", async () => {
    const { onAuthEvent } = await splitWithShell();
    expect(isLiveShell(secondPane())).toBe(true);

    onAuthEvent(prompt);
    expect(secondPane().reconnect).toBeUndefined();
    expect(isLiveShell(secondPane())).toBe(false);
    type("a", "x");
    expect(writes()).toEqual([]);

    onAuthEvent(closed);
    expect(isLiveShell(secondPane())).toBe(true);
  });
});

describe("the broadcast state of a tab", () => {
  const conn: Connection = { id: "c1", name: "web", host: "h", port: 22, type: "direct" };
  const store = () => useTerminalsStore.getState();
  const tab = () => store().tabs[0];
  const connectGivesSession = () =>
    invokeMock.mockImplementation(async (command: string) =>
      command === "ssh_connect" ? "new-session" : undefined,
    );

  it("keeps several groups: one is joined, left or set without touching another", () => {
    const tabs = (...groups: (number | undefined)[]): TerminalTab[] =>
      groups.map((broadcast, i) => ({ id: `t${i + 1}`, panes: [live(`s${i + 1}`)], broadcast }));
    const groups = () => store().tabs.map((t) => t.broadcast ?? 0);
    useTerminalsStore.setState({ tabs: tabs(2, 2, 3, 3, 3, undefined), activeTabId: "t1" });

    // A tab that was in none joins the first there is, and a tab inside leaves its own.
    store().toggleBroadcast("t6");
    expect(groups()).toEqual([2, 2, 3, 3, 3, 2]);
    store().toggleBroadcast("t3");
    expect(groups()).toEqual([2, 2, 0, 3, 3, 2]);
    // Off then on is a pause: the tab is back in the group it left, not in the first one.
    store().toggleBroadcast("t3");
    expect(groups()).toEqual([2, 2, 3, 3, 3, 2]);
    // A tab whose group has ended is not put in another one at one press: that would send
    // what is typed there to tabs it was never broadcasting with.
    store().toggleBroadcast("t4");
    store().toggleBroadcast("t3");
    expect(groups()).toEqual([2, 2, 0, 0, 0, 2]);
    store().toggleBroadcast("t3");
    expect(groups()).toEqual([2, 2, 0, 0, 0, 2]);
    // A group set to exactly some tabs leaves the other group as it is, less the tab it took.
    useTerminalsStore.setState({ tabs: tabs(2, 2, 3, 3, 3, undefined) });
    store().setBroadcast(["t2", "t3"], 2);
    expect(groups()).toEqual([0, 2, 2, 3, 3, 0]);
    store().setBroadcast([], 2);
    expect(groups()).toEqual([0, 0, 0, 3, 3, 0]);
    // With no group named it is the only one.
    store().setBroadcast(["t1", "t6"]);
    expect(groups()).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it("is between two panes at least: a group left with one ends, and none starts in one", async () => {
    const one = (id: string, broadcast?: number): TerminalTab => ({ id, panes: [live(`s-${id}`)], broadcast });
    const pair = () => useTerminalsStore.setState({ tabs: [one("t1", 1), one("t2", 1), one("t3")], activeTabId: "t3" });
    const groups = () => store().tabs.map((t) => t.broadcast ?? 0);

    // Its other tab taken out, closed, or moved to another window: the one left is out too.
    pair();
    store().toggleBroadcast("t1");
    expect(groups()).toEqual([0, 0, 0]);
    expect(store().tabs[1].broadcastWas).toBe(1);
    pair();
    await store().closeTab("t1");
    expect(groups()).toEqual([0, 0]);
    pair();
    await store().closePane("s-t2");
    expect(groups()).toEqual([0, 0]);
    pair();
    store().releasePane("s-t1");
    expect(groups()).toEqual([0, 0]);

    // Two panes of one tab are a group; one pane is not.
    useTerminalsStore.setState({ tabs: [{ id: "t1", panes: [live("a"), live("b")] }, one("t2"), one("t3")] });
    store().setBroadcast(["t2"], 1);
    expect(groups()).toEqual([0, 0, 0]);
    store().setBroadcast(["t1"], 1);
    expect(groups()).toEqual([1, 0, 0]);
    // Asked for with no group to join: nothing in a tab of one pane among several, itself when split.
    store().setBroadcast([]);
    store().toggleBroadcast("t2");
    expect(groups()).toEqual([0, 0, 0]);
    store().toggleBroadcast("t1");
    expect(groups()).toEqual([1, 0, 0]);
    // With one other tab, the two of them.
    useTerminalsStore.setState({ tabs: [one("t1"), one("t2")] });
    store().toggleBroadcast("t2");
    expect(groups()).toEqual([1, 1]);
    // Off and on again in a pair: the same pair, under the same number.
    store().toggleBroadcast("t2");
    expect(groups()).toEqual([0, 0]);
    store().toggleBroadcast("t1");
    expect(groups()).toEqual([1, 1]);
  });

  it("never gives a group that starts the number a tab remembers, so that tab's button cannot join it unasked", () => {
    const one = (id: string, broadcastWas?: number): TerminalTab => ({ id, panes: [live(`s-${id}`)], broadcastWas });
    // t1 was in group 1, which ended. Two tabs never in a group start one: not under 1.
    const tabs = [one("t1", 1), one("t2"), one("t3"), one("t4")];
    expect(broadcastTarget(tabs, tabs[1])).toBe(2);
    expect(broadcastTarget(tabs, tabs[0])).toBe(1);
    useTerminalsStore.setState({ tabs, activeTabId: "t2" });
    store().setBroadcast(["t2", "t3"], broadcastTarget(tabs, tabs[1]));
    // On t1 the button asks, and the store does nothing at one press; a tab that was in no group joins.
    expect(broadcastAsks(store().tabs, store().tabs[0])).toBe(true);
    store().toggleBroadcast("t1");
    store().toggleBroadcast("t4");
    expect(store().tabs.map((t) => t.broadcast ?? 0)).toEqual([0, 2, 2, 2]);
  });

  it("keeps the note of a skipped paste of one group when another group pastes", () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1, broadcastSkipped: ["x"] },
        { id: "t2", panes: [live("b")], broadcast: 1 },
        { id: "t3", panes: [live("c")], broadcast: 2 },
        { id: "t4", panes: [live("d")], broadcast: 2, broadcastSkipped: ["y"] },
      ],
      activeTabId: "t1",
    });
    store().noteBroadcastSkipped("t3", ["z"]);
    expect(store().tabs.map((t) => t.broadcastSkipped)).toEqual([["x"], undefined, ["z"], undefined]);
  });

  it("puts a tab of one pane in the group, and sets the group to exactly the tabs asked for", () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")] },
        { id: "t2", panes: [live("b"), live("b2")], broadcast: 1, broadcastSkipped: ["x"] },
        { id: "t3", panes: [live("c")] },
      ],
      activeTabId: "t1",
    });
    store().toggleBroadcast("t1");
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([true, true, false]);
    store().setBroadcast(["t1", "t3"]);
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([true, false, true]);
    expect(store().tabs[1].broadcastSkipped).toBeUndefined();
    store().setBroadcast([]);
    expect(store().tabs.some((t) => t.broadcast)).toBe(false);
  });

  it("keeps the other tabs in the group when a pane closes elsewhere", async () => {
    const single = (id: string, session: string, broadcast: boolean): TerminalTab => ({
      id,
      panes: [live(session)],
      broadcast: broadcast ? 1 : undefined,
    });
    useTerminalsStore.setState({
      tabs: [single("t1", "a", true), single("t2", "b", true), single("t3", "c", true), single("t4", "d", false)],
      activeTabId: "t1",
    });
    await store().closePane("d");
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([true, true, true]);
    await store().closePane("c");
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([true, true]);
  });

  it("keeps one note of a skipped paste, the last one, and forgets it when the group changes", () => {
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1 },
        { id: "t2", panes: [live("b")], broadcast: 1 },
        { id: "t3", panes: [live("c")], broadcast: 1 },
      ],
      activeTabId: "t1",
    });
    store().noteBroadcastSkipped("t1", ["b"]);
    store().noteBroadcastSkipped("t2", ["a"]);
    expect(store().tabs.map((t) => t.broadcastSkipped)).toEqual([undefined, ["a"], undefined]);
    store().toggleBroadcast("t3");
    expect(store().tabs.map((t) => t.broadcastSkipped)).toEqual([undefined, undefined, undefined]);
    store().noteBroadcastSkipped("t1", ["b"]);
    store().setBroadcast(["t1", "t2"]);
    expect(store().tabs[0].broadcastSkipped).toBeUndefined();
  });

  it("takes a tab out of the group when it splits, so the new pane does not join unseen", async () => {
    connectGivesSession();
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [live("a")], broadcast: 1 },
        { id: "t2", panes: [live("b")], broadcast: 1 },
      ],
      activeTabId: "t1",
    });
    await store().connect(conn, { mode: "split_right" });
    expect(tab().panes).toHaveLength(2);
    expect(tab().broadcast).toBeUndefined();
    // It knows where it was, for its button to put it back.
    expect(tab().broadcastWas).toBe(1);
    // The tab it was broadcasting with is alone, so out too.
    expect(store().tabs[1].broadcast).toBeUndefined();
  });

  it("numbers a new group with the lowest number free", () => {
    expect(freeBroadcastGroup([{}, {}])).toBe(1);
    expect(freeBroadcastGroup([{ broadcast: 2 }, {}])).toBe(1);
    expect(freeBroadcastGroup([{ broadcast: 1 }, { broadcast: 2 }, { broadcast: 4 }])).toBe(3);
    // Not a number a tab remembers: its button would put it "back" with strangers.
    expect(freeBroadcastGroup([{ broadcast: 1 }, { broadcastWas: 2 }])).toBe(3);
  });

  it("turns on and off for the one tab", () => {
    useTerminalsStore.setState({
      tabs: [
        tabWith([live("a"), live("b")], false),
        { ...tabWith([live("c"), live("d")], false), id: "t2" },
      ],
      activeTabId: "t1",
    });
    store().toggleBroadcast("t1");
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([true, false]);
    store().toggleBroadcast("t1");
    expect(store().tabs.map((t) => !!t.broadcast)).toEqual([false, false]);
  });

  it("goes off when a pane is closed, and stays off when the tab splits again", async () => {
    connectGivesSession();
    useTerminalsStore.setState({ tabs: [tabWith([live("a"), live("b")])], activeTabId: "t1" });
    await store().closePane("b");
    expect(tab().panes.map((pane) => pane.sessionId)).toEqual(["a"]);
    expect(tab().broadcast).toBeFalsy();
    expect(tab().broadcastWas).toBe(1);

    await store().connect(conn, { mode: "split_right" });
    expect(tab().panes).toHaveLength(2);
    expect(tab().broadcast).toBeUndefined();
  });

  it("starts off in a new tab, and a new tab leaves the others as they are", async () => {
    connectGivesSession();
    useTerminalsStore.setState({ tabs: [tabWith([live("a"), live("b")])], activeTabId: "t1" });
    await store().connect(conn, { mode: "tab" });
    expect(store().tabs).toHaveLength(2);
    expect(store().tabs[0].broadcast).toBe(1);
    expect(store().tabs[1].broadcast).toBeFalsy();
  });

  it("remembers that a shell ended", () => {
    useTerminalsStore.setState({ tabs: [tabWith([live("a"), live("b")])], activeTabId: "t1" });
    store().markSessionEnded("b");
    expect(isLiveShell(tab().panes[1])).toBe(false);
    expect(isLiveShell(tab().panes[0])).toBe(true);
  });
});
