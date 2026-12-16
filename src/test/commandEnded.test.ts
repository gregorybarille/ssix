import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { commandWatch } from "@/components/terminal/commandWatch";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { LONG_COMMAND_MS, noteCommandEnded, shellIntegration } from "@/components/terminal/shellIntegration";
import { commandWatches } from "@/lib/commandWatch";
import { playDoneSound } from "@/lib/doneSound";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";

vi.mock("@/lib/doneSound", () => ({ playDoneSound: vi.fn() }));

const settings = useSettingsStore.getState().settings;
const marked = () => useTerminalsStore.getState().tabs[0].panes[0].commandFinished ?? false;
const sound = (on: boolean) => useSettingsStore.setState({ settings: { ...settings, command_done_sound: on } });

beforeEach(() => {
  vi.mocked(playDoneSound).mockReset();
  useTerminalsStore.setState({
    tabs: [{ id: "t1", panes: [{ sessionId: "s1", connectionName: "web" }] }],
    activeTabId: "t1",
  });
  useViewStore.setState({ view: "connections" });
});
afterEach(() => useSettingsStore.setState({ settings }));

describe("a command that ended", () => {
  it("marks its pane on another view, with one sound until it is seen", () => {
    sound(true);
    noteCommandEnded("s1", LONG_COMMAND_MS);
    noteCommandEnded("s1", LONG_COMMAND_MS);
    expect(marked()).toBe(true);
    expect(playDoneSound).toHaveBeenCalledOnce();
    useTerminalsStore.getState().clearCommandFinished("t1");
    noteCommandEnded("s1", LONG_COMMAND_MS);
    expect(playDoneSound).toHaveBeenCalledTimes(2);
  });

  it("makes no sound unless asked, and no mark when short or on screen", () => {
    noteCommandEnded("s1", LONG_COMMAND_MS - 1);
    expect(marked()).toBe(false);
    useViewStore.setState({ view: "terminals" });
    noteCommandEnded("s1", LONG_COMMAND_MS);
    expect(marked()).toBe(false);
    useViewStore.setState({ view: "files" });
    noteCommandEnded("s1", LONG_COMMAND_MS);
    expect(marked()).toBe(true);
    expect(playDoneSound).not.toHaveBeenCalled();
  });

  it("marks once when the shell says it ended too, though it was seen in between", async () => {
    vi.useFakeTimers();
    try {
      const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
      const ctx = { term, sessionId: "s1" } as unknown as TerminalExtensionContext;
      const closers = [shellIntegration, commandWatch].map((e) => e.onCreate!(ctx) as () => void);
      const write = async (text: string) => {
        const done = new Promise<void>((resolve) => term.write(text, resolve));
        await vi.advanceTimersByTimeAsync(0);
        await done;
      };
      const run = async (said: boolean) => {
        commandWatch.onData!(ctx, "x");
        await write("x");
        commandWatch.onData!(ctx, "\r");
        await write(said ? "\r\n\x1b]133;C\x07" : "\r\n");
        await vi.advanceTimersByTimeAsync(LONG_COMMAND_MS);
        await write(said ? "\x1b]133;D\x07$ " : "$ ");
      };
      await write("$ ");
      await run(true);
      expect(marked()).toBe(true);
      useTerminalsStore.getState().clearCommandFinished("t1");
      await vi.advanceTimersByTimeAsync(500);
      expect(marked()).toBe(false);
      // A shell started in this one, with no setup.
      await run(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(marked()).toBe(true);
      closers.forEach((close) => close());
      term.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is followed from the keys, not from what xterm answers a program", async () => {
    const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
    const ctx = { term, sessionId: "s1" } as unknown as TerminalExtensionContext;
    const close = commandWatch.onCreate!(ctx) as () => void;
    const write = (text: string) => new Promise<void>((done) => term.write(text, done));
    const input = vi.spyOn(commandWatches.get("s1")!, "input");
    await write("$ ");
    expect(commandWatch.onData!(ctx, "\x1b[1;3R")).toBe("\x1b[1;3R");
    expect(input).not.toHaveBeenCalled();
    expect(commandWatch.onData!(ctx, "\r")).toBe("\r");
    expect(input).toHaveBeenCalledOnce();
    await write("\r\nworking");
    expect(commandWatches.get("s1")!.last().state).toBe("running");
    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [{ sessionId: "s1", connectionName: "web", reconnect: { phase: "stopped", message: "gone" } }] }],
    });
    expect(commandWatches.get("s1")!.last().state).toBe("none");
    close();
    expect(commandWatches.has("s1")).toBe(false);
    term.dispose();
  });
});
