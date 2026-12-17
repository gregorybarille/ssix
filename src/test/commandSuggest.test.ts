import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { commandSuggest } from "@/components/terminal/commandSuggest";
import { commandWatch } from "@/components/terminal/commandWatch";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { commandWatches, SETTLE_MS } from "@/lib/commandWatch";
import { invoke } from "@/lib/tauri";
import { registerTerminal, writeToSession } from "@/services/terminalRegistry";
import { suggestionFor } from "@/services/commandSuggestions";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import type { AppSettings, TypedCommand } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const PROMPT = "me@web:~$ ";
const typed = (command: string, connection_id = "a", by_hand = true): TypedCommand => ({ command, connection_id, by_hand });

let term: Terminal;
let ctx: TerminalExtensionContext;
let close: (() => void)[];
let sent = "";
let drawn: ReturnType<typeof vi.spyOn>;
let settings: AppSettings;

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue([]);
  settings = { ...useSettingsStore.getState().settings, suggest_commands: true };
  useSnippetsStore.setState({ snippets: [] });
  useTypedCommandsStore.setState({ commands: [], since: 0 });
  useTerminalsStore.setState({
    tabs: [{ id: "t", panes: [{ sessionId: "s1", connectionName: "web", connection: { id: "a" } }] }] as never,
  });
  term = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  drawn = vi.spyOn(term, "registerDecoration");
  sent = "";
  ctx = { term, sessionId: "s1", get settings() { return settings; } };
  close = [commandWatch, commandSuggest].map((extension) => extension.onCreate!(ctx) as () => void);
  term.onData((data) => {
    commandWatch.onData!(ctx, data);
    commandSuggest.onData!(ctx, data);
    sent += data;
  });
});
afterEach(() => {
  close.forEach((stop) => stop());
  term.dispose();
  useTerminalsStore.setState({ tabs: [] });
});

const write = (text: string) => new Promise<void>((done) => term.write(text, () => setTimeout(done)));
const settle = () => new Promise((done) => setTimeout(done, SETTLE_MS + 30));
async function type(text: string, echo = text) {
  for (const key of text) term.input(key);
  await write(echo);
}
const run = async (command: string, echo = command) => {
  await type(command, echo);
  term.input("\r");
  await write(`\r\nout\r\n${PROMPT}`);
  await settle();
};
const right = (modifiers: KeyboardEventInit = {}) =>
  commandSuggest.onKey!(ctx, new KeyboardEvent("keydown", { key: "ArrowRight", ...modifiers }));
const kept = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "add_typed_command").map(([, args]) => (args as { typed: TypedCommand }).typed);

describe("what is suggested", () => {
  it("is the newest of this host, then one typed on another, then a snippet", () => {
    useSnippetsStore.setState({
      snippets: [
        { id: "1", name: "v", command: "git tag {{name}}", tags: [] },
        { id: "2", name: "l", command: "git log\nid", tags: [] },
        { id: "3", name: "s", command: "git stash", tags: [] },
      ],
    });
    const suggest = (commands: TypedCommand[]) => {
      useTypedCommandsStore.setState({ commands });
      return suggestionFor("git ", "a")?.rest ?? null;
    };
    expect(suggest([typed("git pull", "b"), typed("git push"), typed("git diff")])).toBe("push");
    expect(suggest([typed("git evil", "b", false), typed("git pull", "b")])).toBe("pull");
    expect(suggest([typed("git tab", "a", false)])).toBe("tab");
    expect(suggest([typed("git x\rrm"), typed("git ")])).toBe("stash");
    useSnippetsStore.setState({ snippets: [] });
    expect(suggest([])).toBeNull();
  });
});

describe("in a terminal", () => {
  beforeEach(async () => {
    useTypedCommandsStore.setState({ commands: [typed("git status")] });
    await write(PROMPT);
  });

  it("is drawn behind the cursor, and typed by Right arrow alone", async () => {
    await type("git");
    expect(drawn).toHaveBeenLastCalledWith(expect.objectContaining({ x: PROMPT.length + 3, width: 40 - PROMPT.length - 3 }));
    expect(sent).toBe("git");
    expect(right({ shiftKey: true })).toBeUndefined();
    expect(right()).toBe(false);
    expect(sent).toBe("git status");
    // Nothing left to take: the key is the shell's again.
    expect(right()).toBeUndefined();
  });

  it("is never sent by Enter", async () => {
    await type("git");
    term.input("\r");
    expect(sent).toBe("git\r");
    expect(right()).toBeUndefined();
  });

  it("is not taken while the echo of a key is still to come", async () => {
    await type("git");
    term.input(" ");
    expect(right()).toBeUndefined();
    expect(sent).toBe("git ");
    await write(" ");
    expect(right()).toBe(false);
    expect(sent).toBe("git status");
  });

  it("follows a backspace, and gives up on a line the shell edited", async () => {
    await type("gix");
    expect(right()).toBeUndefined();
    term.input("\x7f");
    await write("\b \b");
    expect(right()).toBe(false);
    expect(sent).toBe("gix\x7ft status");
  });

  it("gives up on a line that Tab or an arrow changed", async () => {
    await type("gi");
    term.input("\t");
    await write("t");
    expect(right()).toBeUndefined();
  });

  it.each([
    ["the shell writes there itself", "git", "git stash\x1b[6D"],
    ["there is text further on", "git", "git    x\x1b[5D"],
    ["what is typed does not show", "git", ""],
  ])("shows nothing when %s", async (_, keys, echo) => {
    await type(keys, echo);
    expect(drawn).not.toHaveBeenCalled();
    expect(right()).toBeUndefined();
  });

  it("stops short of what zsh writes at the right edge", async () => {
    await write(`\x1b[37G12:0\x1b[${PROMPT.length + 1}G`);
    await type("git");
    expect(drawn).toHaveBeenLastCalledWith(expect.objectContaining({ width: 36 - PROMPT.length - 4 }));
  });

  it("shows nothing while a command runs, in a full-screen program, or when turned off", async () => {
    await type("cat");
    term.input("\r");
    await write("\r\ndb# ");
    await type("git");
    expect(right()).toBeUndefined();
    term.input("\x03");
    await write(`^C\r\n${PROMPT}`);
    await settle();
    await write("\x1b[?1049h");
    await type("git");
    expect(right()).toBeUndefined();
    await write("\x1b[?1049l");
    settings = { ...settings, suggest_commands: false };
    await type("git");
    expect(right()).toBeUndefined();
  });

  it("is not taken by a key held down, nor off screen", async () => {
    await type("git");
    expect(right({ repeat: true })).toBeUndefined();
    await write("\x1b7" + "\r\n".repeat(20) + PROMPT + "git");
    term.scrollToTop();
    expect(right()).toBeUndefined();
  });

  it("follows its line when the shell draws it again lower, in a full scrollback", async () => {
    term.options.scrollback = 1;
    await write("\r\n".repeat(30) + PROMPT);
    await type("git");
    const before = drawn.mock.calls.length;
    await write(`\r\n[1] done\r\n${PROMPT}git`);
    expect(drawn.mock.calls.length).toBe(before + 1);
  });

  it("does not type what a server wrote on the others of a broadcast", async () => {
    useTerminalsStore.setState((state) => ({ tabs: state.tabs.map((tab) => ({ ...tab, broadcast: 1 })) }));
    useTypedCommandsStore.setState({ commands: [typed("git evil", "a", false)] });
    await type("git");
    expect(right()).toBeUndefined();
    useTypedCommandsStore.setState({ commands: [typed("git status")] });
    expect(right()).toBe(false);
  });

  it("goes when the commands are cleared", async () => {
    await type("git");
    useTypedCommandsStore.getState().changed(null);
    expect(right()).toBeUndefined();
  });
});

describe("what is remembered", () => {
  beforeEach(() => write(PROMPT));

  it("is each command once it ended, and whether it was typed whole", async () => {
    await run("uptime");
    await type("cat no");
    term.input("\t");
    await write("tes.txt");
    await run("");
    expect(kept()).toEqual([typed("uptime"), typed("cat notes.txt", "a", false)]);
  });

  it("is never a line that starts with a space, nor what does not show", async () => {
    await run(" export TOKEN=x");
    await run("hunter2", "");
    expect(kept()).toEqual([]);
  });

  it("is the command, never the password it asks for", async () => {
    await type("sudo id");
    term.input("\r");
    await write("\r\nPassword: ");
    await type("hunter2", "");
    term.input("\r");
    await write(`\r\nuid=0\r\n${PROMPT}`);
    await settle();
    expect(kept()).toEqual([typed("sudo id")]);
  });

  it("is nothing SSIX wrote: a snippet can hold a value that was asked", async () => {
    registerTerminal("s1", term);
    expect(writeToSession("s1", "mysql -psecret")).toBe(true);
    await write("mysql -psecret");
    await run("");
    commandWatches.get("s1")!.expect("login -psecret\r");
    await write("login -psecret\r\n" + PROMPT);
    await settle();
    expect(kept()).toEqual([]);
    await run("id");
    expect(kept()).toEqual([typed("id")]);
  });

  it("is nothing on a line that had text already, which is missing", async () => {
    await run("id");
    await write("sec$ ");
    await run("ret");
    expect(kept()).toEqual([typed("id")]);
  });

  it("is nothing brought back from the shell's history, where a private line can be", async () => {
    await run("id");
    term.input("\x1b[A");
    await write("mysql -psecret");
    await run("");
    expect(kept()).toEqual([typed("id")]);
  });

  it("is nothing another server completed, reached from this one", async () => {
    await run("id");
    await type("ssh b");
    term.input("\r");
    await write("\r\nme@b:~$ ");
    await run("uptime");
    await write("\r\nme@b:~$ ");
    await type("git");
    term.input("\t");
    await write(" evil");
    term.input("\r");
    await write("\r\nme@b:~$ ");
    await settle();
    expect(kept().map((t) => t.command)).not.toContain("git evil");
  });

  it("is not a right prompt, nor the answer to a question at login", async () => {
    await type("ls");
    term.input("\t");
    await write("x               12:00   ");
    await run("");
    expect(kept()).toEqual([]);
    close.forEach((stop) => stop());
    term.reset();
    close = [commandWatch, commandSuggest].map((extension) => extension.onCreate!(ctx) as () => void);
    await write("Password: ");
    await type("hunter2");
    term.input("\r");
    await write("\r\nPassword: ");
    await settle();
    expect(kept()).toEqual([]);
  });

  it("is nothing entered before it was turned on, though it ends after", async () => {
    await type("uptime");
    term.input("\r");
    useTypedCommandsStore.setState({ since: Date.now() + 1 });
    await write(`\r\n${PROMPT}`);
    await settle();
    expect(kept()).toEqual([]);
  });

  it.each([true, false])("keeps who wrote a suggestion once it is taken: by hand %s", async (byHand) => {
    useTypedCommandsStore.setState({ commands: [typed("git status", "a", byHand)] });
    await type("git");
    right();
    await write(" status");
    await run("");
    expect(kept()).toEqual([typed("git status", "a", byHand)]);
  });

  it.each(["router#", "C:\\Users\\me>", "me@web:~$"])("is kept behind a prompt with no space at its end: %s", async (prompt) => {
    await write(`\x1b[2J\x1b[H${prompt}`);
    await type("dir");
    term.input("\r");
    await write(`\r\nout\r\n${prompt}`);
    await settle();
    expect(kept()).toEqual([typed("dir")]);
  });

  it.each([
    ["!! and Tab", "!!", "\t", "\b\b"],
    ["!! and a space", "!! ", "\x7f", "\b\b\b"],
    ["a variable and Tab", "x $T", "\t", "\b\b\b\b"],
    ["a backquote and Tab", "x `c`", "\t", "\b\b\b\b\b"],
  ])("is not what the shell put in place of %s", async (_, keys, key, back) => {
    await type(keys);
    term.input(key);
    await write(`${back}mysql -psecret`);
    await run("");
    expect(kept()).toEqual([]);
  });

  it("is a line with a variable, left as it was typed", async () => {
    await run("echo $HOME");
    expect(kept()).toEqual([typed("echo $HOME")]);
  });

  it("is nothing a server completed in a terminal from another window", async () => {
    close.forEach((stop) => stop());
    const { panes } = useTerminalsStore.getState().tabs[0];
    useTerminalsStore.setState({ tabs: [] });
    await useTerminalsStore.getState().adoptTab({ panes, layout: { kind: "pane", sessionId: "s1" }, focusedPaneId: "s1" } as never);
    close = [commandWatch, commandSuggest].map((extension) => extension.onCreate!(ctx) as () => void);
    await type("git");
    term.input("\t");
    await write(" evil");
    await run("");
    expect(kept()).toEqual([]);
    await run("uptime");
    expect(kept()).toEqual([typed("uptime")]);
  });

  it("is nothing when turned off", async () => {
    settings = { ...settings, suggest_commands: false };
    await run("uptime");
    expect(kept()).toEqual([]);
  });
});
