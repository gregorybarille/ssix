import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { openCommandWatch, commandWatches } from "@/lib/commandWatch";
import { copyLast } from "@/services/copyLastOutput";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";
import { useToastStore } from "@/store/useToastStore";

const PROMPT = "me@web:~$ ";
const writeText = vi.fn();
let term: Terminal;
let close: () => void;
const write = (text: string) => new Promise<void>((done) => term.write(text, done));
const toast = () => useToastStore.getState().toast;

async function run(command: string, output: string) {
  commandWatches.get("s1")!.input(command);
  await write(command);
  commandWatches.get("s1")!.input("\r");
  await write(`\r\n${output}${PROMPT}`);
}

beforeEach(async () => {
  writeText.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  term = new Terminal({ cols: 20, rows: 10, allowProposedApi: true });
  registerTerminal("s1", term);
  close = openCommandWatch("s1", term, () => {});
  await write(PROMPT);
});
afterEach(() => {
  close();
  unregisterTerminal("s1");
  term.dispose();
  vi.unstubAllGlobals();
});

describe("copyLast", () => {
  it("copies the output alone, a wrapped line as one, and says what it was of", async () => {
    await run("ls", `${"x".repeat(30)}\r\nb\r\n`);
    await copyLast("output", "s1");
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${"x".repeat(30)}\nb`);
    expect(toast()).toMatchObject({ kind: "success", message: "Copied 2 lines of: ls" });
  });

  it("copies a last line with no line break, and the blank lines before it", async () => {
    await run("cat f", "a\r\n\r\n{}");
    await copyLast("output", "s1");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("a\n\n{}");
  });

  it("copies the command", async () => {
    await run("ls -l", "a\r\n");
    await copyLast("command", "s1");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("ls -l");
  });

  it("copies nothing, and says why, when it cannot tell", async () => {
    await copyLast("output", "s1");
    expect(toast()).toMatchObject({ kind: "error", message: "No command has ended in this terminal yet" });
    await run("true", "");
    await copyLast("output", "s1");
    expect(toast()).toMatchObject({ kind: "error", message: "true printed nothing" });
    commandWatches.get("s1")!.input("\r");
    await write("\r\nworking");
    await copyLast("output", "s1");
    expect(toast()?.message).toMatch(/still running/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("says no command has ended when the terminal has no command watch, and nothing when there is no terminal", async () => {
    close();
    await copyLast("output", "s1");
    expect(toast()).toMatchObject({ kind: "error", message: "No command has ended in this terminal yet" });
    useToastStore.setState({ toast: null });
    await copyLast("output", "nowhere");
    expect(toast()).toBeNull();
    close = openCommandWatch("s1", term, () => {});
  });
});
