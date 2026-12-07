import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { LONG_COMMAND_MS, shellIntegration } from "@/components/terminal/shellIntegration";
import {
  jumpToPrompt,
  parseFolderReport,
  PROMPTS_KEPT,
  shellFolder,
  shellMarks,
} from "@/lib/shellMarks";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";

const OSC = (body: string) => `\x1b]${body}\x07`;
/** What the documented bash setup prints around a prompt. */
const prompt = (folder = "/home/me", host = "web") =>
  OSC("133;D;0") + OSC(`7;file://${host}${folder}`) + OSC("133;A") + "$ " + OSC("133;B");

let term: Terminal | undefined;
let release: (() => void) | void;

function open(sessionId = "s1") {
  term = new Terminal({ cols: 40, rows: 5, scrollback: 1000, allowProposedApi: true });
  release = shellIntegration.onCreate?.({ term, sessionId } as unknown as TerminalExtensionContext);
}
const write = (text: string) => new Promise<void>((done) => term!.write(text, done));

beforeEach(() => {
  useTerminalsStore.setState({
    tabs: [
      { id: "t1", mode: "single", panes: [{ sessionId: "s1", connectionName: "web" }] },
      { id: "t2", mode: "single", panes: [{ sessionId: "other", connectionName: "db" }] },
    ],
    activeTabId: "t1",
  });
  useViewStore.setState({ view: "terminals" });
});

afterEach(() => {
  if (release) release();
  release = undefined;
  term?.dispose();
  term = undefined;
  vi.useRealTimers();
});

describe("parseFolderReport", () => {
  it.each([
    ["file://web/home/me", { host: "web", folder: "/home/me" }],
    ["file://Web.Example/srv/my%20site", { host: "web.example", folder: "/srv/my site" }],
    ["file:///tmp", { host: "", folder: "/tmp" }],
    // A `%` the shell did not encode: as sent, not a failure.
    ["file://web/tmp/100%", { host: "web", folder: "/tmp/100%" }],
  ])("reads %s", (data, expected) => {
    expect(parseFolderReport(data)).toEqual(expected);
  });

  it.each(["", "/home/me", "http://web/home", "file://web"])("ignores %j", (data) => {
    expect(parseFolderReport(data)).toBeNull();
  });
});

describe("the shell's folder", () => {
  it("follows the shell, and is forgotten while a shell on another host reports", async () => {
    open();
    expect(shellFolder("s1")).toBeUndefined();
    await write(prompt("/home/me"));
    expect(shellFolder("s1")).toBe("/home/me");
    await write(prompt("/var/log"));
    expect(shellFolder("s1")).toBe("/var/log");
    // `ssh db` from this shell: db's folders are not on this connection.
    await write(prompt("/home/me", "db"));
    expect(shellFolder("s1")).toBeUndefined();
    await write(prompt("/etc"));
    expect(shellFolder("s1")).toBe("/etc");
  });

  it("prints nothing of what it reads", async () => {
    open();
    await write(prompt("/home/me"));
    expect(term!.buffer.active.getLine(0)?.translateToString(true)).toBe("$ ");
  });

  it("is let go with the terminal", async () => {
    open();
    await write(prompt());
    if (release) release();
    release = undefined;
    expect(shellMarks.has("s1")).toBe(false);
    expect(shellFolder("s1")).toBeUndefined();
  });
});

describe("jumping between prompts", () => {
  /** Three commands of 8 lines of output each, then a prompt: prompts on lines 0, 9, 18 and 27. */
  async function threeCommands() {
    open();
    for (let command = 0; command < 3; command++) {
      await write(prompt() + "ls\r\n");
      for (let line = 0; line < 8; line++) await write(`out ${command}.${line}\r\n`);
    }
    await write(prompt());
  }
  const top = () => term!.buffer.active.viewportY;

  it("goes up a prompt at a time, then down, and back to the bottom past the last", async () => {
    await threeCommands();
    const bottom = top();
    expect(jumpToPrompt("s1", -1)).toBe(true);
    expect(top()).toBe(18);
    expect(jumpToPrompt("s1", -1)).toBe(true);
    expect(top()).toBe(9);
    expect(jumpToPrompt("s1", -1)).toBe(true);
    expect(top()).toBe(0);
    expect(jumpToPrompt("s1", -1)).toBe(false);
    expect(top()).toBe(0);
    expect(jumpToPrompt("s1", 1)).toBe(true);
    expect(top()).toBe(9);
    expect(jumpToPrompt("s1", 1)).toBe(true);
    expect(jumpToPrompt("s1", 1)).toBe(true);
    // The last prompt is on screen at the bottom: past it means the bottom itself.
    jumpToPrompt("s1", 1);
    expect(top()).toBe(bottom);
  });

  it("does it from the keyboard, and keeps the keys from the shell", async () => {
    await threeCommands();
    const key = (key: string) =>
      shellIntegration.onKey?.(
        { term, sessionId: "s1" } as unknown as TerminalExtensionContext,
        new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: true }),
      );
    expect(key("ArrowUp")).toBe(false);
    expect(top()).toBe(18);
    expect(key("ArrowDown")).toBe(false);
    expect(key("ArrowLeft")).toBeUndefined();
  });

  it("leaves the keys to the program with no prompts marked, or a full-screen program up", async () => {
    open();
    const key = () =>
      shellIntegration.onKey?.(
        { term, sessionId: "s1" } as unknown as TerminalExtensionContext,
        new KeyboardEvent("keydown", { key: "ArrowUp", ctrlKey: true, shiftKey: true }),
      );
    // No setup on the server: tmux or vim may use the key.
    expect(key()).toBeUndefined();
    await write(prompt() + "vim\r\n");
    expect(key()).toBe(false);
    await write("\x1b[?1049h");
    expect(key()).toBeUndefined();
  });

  it("keeps the last prompts only", async () => {
    open();
    for (let i = 0; i < PROMPTS_KEPT + 50; i++) await write(prompt() + "\r\n");
    expect(shellMarks.get("s1")?.prompts).toHaveLength(PROMPTS_KEPT);
  });

  it("marks a prompt drawn again on its own line once", async () => {
    open();
    await write(prompt());
    // Ctrl+L, or a shell redrawing its prompt in place.
    await write("\r" + prompt());
    expect(shellMarks.get("s1")?.prompts).toHaveLength(1);
  });
});

describe("a long command ending", () => {
  const finished = () =>
    useTerminalsStore.getState().tabs[0].panes[0].commandFinished ?? false;

  async function run(ms: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    open();
    await write(prompt() + "make\r\n" + OSC("133;C"));
    vi.setSystemTime(Date.now() + ms);
    await write("done\r\n" + prompt());
  }

  it("marks its pane when it ended in a tab not on screen", async () => {
    useTerminalsStore.setState({ activeTabId: "t2" });
    await run(LONG_COMMAND_MS);
    expect(finished()).toBe(true);
  });

  it("marks its pane when it ended while another view was showing", async () => {
    useViewStore.setState({ view: "files" });
    await run(LONG_COMMAND_MS);
    expect(finished()).toBe(true);
  });

  it("marks nothing when it ended on screen, or was short", async () => {
    await run(LONG_COMMAND_MS);
    expect(finished()).toBe(false);
    if (release) release();
    term!.dispose();
    useTerminalsStore.setState({ activeTabId: "t2" });
    await run(LONG_COMMAND_MS - 1000);
    expect(finished()).toBe(false);
  });

  it("marks nothing when the connection dropped while the command ran", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useTerminalsStore.setState({ activeTabId: "t2" });
    open();
    await write(prompt() + "make\r\n" + OSC("133;C"));
    useTerminalsStore.setState((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === "t1"
          ? { ...t, panes: [{ ...t.panes[0], reconnect: { phase: "stopped" as const, message: "gone" } }] }
          : t,
      ),
    }));
    vi.setSystemTime(Date.now() + LONG_COMMAND_MS * 2);
    // The new shell's first prompt.
    await write(prompt());
    expect(finished()).toBe(false);
  });

  it("marks nothing for a prompt with no command before it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useTerminalsStore.setState({ activeTabId: "t2" });
    open();
    await write(prompt());
    vi.setSystemTime(Date.now() + LONG_COMMAND_MS * 2);
    await write("\r\n" + prompt());
    expect(finished()).toBe(false);
  });
});
