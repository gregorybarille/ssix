import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { commandWatches, expectCommand, openCommandWatch, samePrompt, SETTLE_MS } from "@/lib/commandWatch";

const PROMPT = "me@web:~$ ";
let term: Terminal | undefined;
let close: (() => void) | undefined;
const onEnd = vi.fn();

function open(cols = 40, rows = 10, scrollback = 1000) {
  term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  close = openCommandWatch("s1", term, onEnd);
}
const write = (text: string) => new Promise<void>((done) => term!.write(text, done));
const watch = () => commandWatches.get("s1")!;
const settle = () => new Promise((done) => setTimeout(done, SETTLE_MS + 30));
/** The keys as they leave, then the shell's echo. */
async function type(text: string, echo = text) {
  for (const key of text) watch().input(key);
  await write(echo);
}
async function run(command: string, output: string, prompt = PROMPT) {
  await type(command);
  watch().input("\r");
  await write(`\r\n${output}${prompt}`);
}
const rows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => term!.buffer.normal.getLine(from + i)!.translateToString(true));
function last() {
  const found = watch().last();
  return found.state === "known" ? { command: found.command, output: [...rows(found.from, found.to), ...(found.tail === undefined ? [] : [found.tail])] } : found.state;
}

afterEach(() => {
  close?.();
  term?.dispose();
  close = term = undefined;
  onEnd.mockReset();
});

describe("samePrompt", () => {
  it.each([
    ["me@web:~$ ", "me@web:/var/log$ ", true],
    ["[me@web ~]$ ", "[me@web log]$ ", true],
    ["me@web:~$ ", "root@web:~# ", false],
    ["me@web:~$ ", "me@db:~$ ", false],
    ["Password: ", "Password: ", true],
    ["Continue? ", "Continued ", false],
    ["➜  ssix git:(main) ", "➜  src git:(main) ✗ ", true],
    ["me@web:~$ ", "➜  ssix ", false],
    ["➜  ssix ", "➜  ssix id", false],
    ["❯ ", "❯ Vue", false],
    ["me@web:~$ ", "me@web:~$ echo $", false],
  ])("%j and %j: %s", (a, b, same) => expect(samePrompt(a, b)).toBe(same));
});

describe("the last command", () => {
  it("has its text and its output, with nothing set up on the server", async () => {
    open();
    await write(`Welcome\r\n${PROMPT}`);
    expect(last()).toBe("none");
    await run("ls", "a\r\nb\r\n");
    await settle();
    expect(last()).toEqual({ command: "ls", output: ["a", "b"] });
    expect(onEnd).toHaveBeenCalledOnce();
    await run("true", "");
    expect(last()).toEqual({ command: "true", output: [] });
  });

  it("is read by lastState without ending a command whose prompt is still settling", async () => {
    open();
    await write(PROMPT);
    await run("ls", "a\r\n");
    expect(watch().lastState()).toBe("running");
    expect(onEnd).not.toHaveBeenCalled();
    await settle();
    expect(watch().lastState()).toBe("known");
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it("is still the one before while the next is typed, and after an empty line", async () => {
    open();
    await write(PROMPT);
    await run("ls", "a\r\n");
    await type("mak");
    expect(last()).toEqual({ command: "ls", output: ["a"] });
    watch().input("\x03");
    await write(`^C\r\n${PROMPT}`);
    watch().input("\r");
    await write(`\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "ls", output: ["a"] });
  });

  it("is running until the prompt is back for good", async () => {
    open();
    await write(PROMPT);
    await type("make");
    watch().input("\r");
    await write("\r\nstep 1\r\n");
    await settle();
    expect(last()).toBe("running");
    // A chunk that ends on the prompt's text, with more to come.
    await write(PROMPT);
    await write("is my prompt\r\n");
    await settle();
    expect(onEnd).not.toHaveBeenCalled();
    await write(PROMPT);
    await settle();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(last()).toEqual({ command: "make", output: ["step 1", `${PROMPT}is my prompt`] });
  });

  it("follows the prompt into another folder", async () => {
    open();
    await write(PROMPT);
    await run("cd /var", "", "me@web:/var$ ");
    await run("ls", "log\r\n", "me@web:/var$ ");
    expect(last()).toEqual({ command: "ls", output: ["log"] });
  });

  it("follows a prompt that is a path into a folder of the same name elsewhere", async () => {
    open(80);
    await write("~/src $ ");
    await run("cd ~/proj/src", "", "~/proj/src $ ");
    await run("ls", "a\r\n", "~/proj/src $ ");
    await settle();
    expect(last()).toEqual({ command: "ls", output: ["a"] });
  });

  it.each([
    // psql in a container's shell, whose prompt ends as the shell's does.
    ["# ", [["psql -U postgres", "", "postgres=# "], ["select 1;", "1\r\n", "postgres=# "], ["\\q", "", "# "]]],
    // ssh from a bare prompt to a host with no `@` in its own.
    ["$ ", [["ssh other", "", "other:~$ "], ["uptime", "up\r\n", "other:~$ "], ["exit", "logout\r\n", "$ "]]],
  ])("takes no line typed in a program whose prompt ends like the shell's %j for the command", async (shell, lines) => {
    open(80);
    await write(shell);
    await run("ls", "a\r\n", shell);
    for (const [command, output, prompt] of lines) await run(command, output, prompt);
    await settle();
    expect(last()).toBe("unsure");
  });

  it("learns no output with no line break as part of a path prompt", async () => {
    open(80);
    await write("/var/log $ ");
    await run("cd /var/tmp && printf done", "done", "/var/tmp $ ");
    await run("ls", "a\r\n", "/var/tmp $ ");
    await settle();
    expect(watch()["prompts"]).not.toContain("done/var/tmp $ ");
  });

  it("learns a prompt it could not tell, from the next command on", async () => {
    open();
    await write(PROMPT);
    await run("sudo -i", "", "root@web:~# ");
    await settle();
    expect(last()).toBe("running");
    await run("id", "uid=0\r\n", "root@web:~# ");
    expect(last()).toEqual({ command: "id", output: ["uid=0"] });
  });

  it("goes back to the command, not to the answers it was given", async () => {
    open();
    await write(PROMPT);
    await type("sudo id");
    watch().input("\r");
    await write("\r\nPassword: ");
    await type("secret", "");
    watch().input("\r");
    await write(`\r\nuid=0\r\n${PROMPT}`);
    expect(last()).toEqual({ command: "sudo id", output: ["Password: ", "uid=0"] });
  });

  /** A line entered while the shell shows `at`, which ends what was on the screen. */
  async function enter(line: string, at: string) {
    await write(at);
    await type(line);
    watch().input("\r");
    await write("\r\n");
  }

  it.each<[string, () => Promise<void>]>([
    ["a question answered in sight", async () => {
      await enter("rm -i a b", "");
      await enter("y", "Delete a? ");
      await enter("y", "Delete b? ");
    }],
    ["a command that goes on over several lines", async () => {
      await enter("for i in 1 2; do", "");
      await enter("echo n$i", "> ");
      await enter("done", "> ");
      await write("n1\r\nn2\r\n");
    }],
    ["a command typed ahead of the prompt", async () => {
      await enter("make", "");
      await enter("ls", "step 1\r\n");
      await write(`step 2\r\n${PROMPT}ls\r\na\r\n`);
    }],
    ["a prompt in between that it could not tell", async () => {
      await enter("touch x", "");
      await enter("git stash", "(dirty) ");
      await write("Saved\r\n");
    }],
    ["several lines at once", async () => {
      watch().input("echo a\recho b\r");
      await write(`echo a\r\na\r\n${PROMPT}echo b\r\nb\r\n`);
    }],
  ])("is unsure after %s, and sure of the next one", async (_, lines) => {
    open();
    await write(PROMPT);
    await run("ls", "old\r\n");
    await lines();
    await write(PROMPT);
    await settle();
    expect(last()).toBe("unsure");
    await run("id", "uid=1\r\n");
    await settle();
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it("goes on through a password asked twice", async () => {
    open();
    await write(PROMPT);
    await enter("sudo id", "");
    for (const answer of ["Password: ", "Sorry, try again.\r\nPassword: "]) {
      await write(answer);
      await settle();
      await type("secret", "");
      watch().input("\r");
      await write("\r\n");
    }
    expect(onEnd).not.toHaveBeenCalled();
    await write(`uid=0\r\n${PROMPT}`);
    await settle();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(last()).toEqual({ command: "sudo id", output: ["Password: ", "Sorry, try again.", "Password: ", "uid=0"] });
  });

  it("ends behind output with no line break, and leaves the prompt out of it", async () => {
    open();
    await write(PROMPT);
    await run("curl web", "a\r\n{}");
    await settle();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(last()).toEqual({ command: "curl web", output: ["a", "{}"] });
    // It can be a new prompt as well: the end is known, the text is not.
    await run("printf foo", "foo");
    await settle();
    expect(onEnd).toHaveBeenCalledTimes(2);
    expect(last()).toBe("unsure");
    await run("id", "uid=1\r\n");
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it("has the whole of a last line longer than any prompt", async () => {
    open(20, 5, 5000);
    await write(PROMPT);
    const json = `{${"x".repeat(1000)}}`;
    await run("curl web", json);
    expect(last()).toEqual({ command: "curl web", output: [json] });
  });

  it("takes the name of a Python environment for a part of the prompt", async () => {
    open();
    await write(PROMPT);
    await run("activate", "", `(venv) ${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "activate", output: [] });
    await run("cd lib", "", "(venv) me@web:~/lib$ ");
    await settle();
    expect(onEnd).toHaveBeenCalledTimes(2);
    expect(last()).toEqual({ command: "cd lib", output: [] });
  });

  it("believes another longer prompt once Enter on an empty line shows it again", async () => {
    open();
    await write(PROMPT);
    const longer = `db-${PROMPT}`;
    await run("ssh db", "", longer);
    await run("echo hi", "hi\r\n", longer);
    expect(last()).toBe("unsure");
    await run("", "", longer);
    await run("echo hi", "hi\r\n", longer);
    expect(last()).toEqual({ command: "echo hi", output: ["hi"] });
  });

  it.each([
    ["$ ", "$ "],
    ["/ # ", "/ # "],
    ["12:30:05 me@web:~$ ", "12:31:17 me@web:~$ "],
    ["me@web:~$ ", "me@web:~/lib$ "],
    ["~ $ ", "~/lib $ "],
  ])("never learns output and the prompt as one: %j, then %j", async (before, after) => {
    open();
    await write(before);
    await run("printf 1.2.3", "1.2.3", after);
    for (const command of ["printf 1.2.3", "printf 1.2.3"]) {
      await run(command, "1.2.3", after);
      await settle();
      expect(last()).not.toHaveProperty("command");
    }
    await run("id", "uid=1\r\n", after);
    await run("id", "uid=1\r\n", after);
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it.each([
    ["$ ", "root@web:~# "],
    ["$ ", "me@web:~$ "],
    ["$ ", "bash-5.1$ "],
    ["/ # ", "root@web:/etc # "],
    ["web:~$ ", "me@web01:~$ "],
    ["me@web:~$ ", "me@db-web:~$ "],
    ["~ $ ", "~/lib $ "],
    ["9:59 me@web:~$ ", "10:00 me@web:~$ "],
  ])("learns the prompt of another shell: %j, then %j", async (before, after) => {
    open();
    await write(before);
    await run("ssh there", "", after);
    await run("id", "uid=1\r\n", after);
    await settle();
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it("learns any prompt that Enter on an empty line shows again", async () => {
    open();
    await write("$ ");
    await run("sh", "", "box$ ");
    await run("", "", "box$ ");
    await run("id", "uid=1\r\n", "box$ ");
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it("never takes the same answer of two commands for a prompt", async () => {
    open();
    await write(PROMPT);
    for (const host of ["web1", "web2", "web3"]) {
      await run(`curl ${host}`, "OK");
      expect(last()).toBe("unsure");
    }
    await run("", "");
    await run("curl web4", "OK");
    expect(last()).toBe("unsure");
  });

  it("takes no command typed before the server answered for a password", async () => {
    open();
    await write(PROMPT);
    await type("make");
    watch().input("\r");
    for (const key of "ls\r") watch().input(key);
    await write(`\r\ndone\r\n${PROMPT}ls\r\na\r\n${PROMPT}`);
    await settle();
    expect(last()).toBe("unsure");
  });

  it("is unsure when what it reads is not what was typed", async () => {
    open();
    await write("➜  ssix ");
    await run("ls", "a\r\n", "➜  ssix ");
    await type("make");
    watch().input("\r");
    await write("\r\n");
    await type("id");
    await write("\r\n➜  ssix id");
    await settle();
    watch().input("\r");
    await write("\r\nuid=1\r\n➜  ssix ");
    await settle();
    expect(last()).toBe("unsure");
  });

  it("keeps to the line when Ctrl+D deletes a character of it", async () => {
    open();
    await write(PROMPT);
    await type("echo fooo");
    watch().input("\x1b[D");
    await write("\x1b[D");
    watch().input("\x04");
    await write("\x1b[K");
    watch().input("\r");
    await write(`\r\nfoo\r\n${PROMPT}`);
    expect(last()).toEqual({ command: "echo foo", output: ["foo"] });
  });

  it("learns no percentage as a prompt", async () => {
    open();
    await write(PROMPT);
    await enter("fetch", "");
    await enter("", "Fetched 10%");
    await write("Fetched 30%");
    await settle();
    expect(last()).toBe("running");
  });

  it("follows a pager that stays on the screen, and what comes after it", async () => {
    open();
    await write(PROMPT);
    for (const command of ["git log", "ls", "git log"]) {
      await type(command);
      watch().input("\r");
      await write("\r\npage 1\r\n");
      if (command === "git log") {
        await write(":");
        await settle();
        expect(last()).toBe("running");
        watch().input(" ");
        await write("\r\x1b[Kpage 2\r\n:");
        await settle();
        watch().input("q");
        await write("\r\x1b[K");
      }
      await write(PROMPT);
      await settle();
      expect(last()).toEqual({ command, output: command === "ls" ? ["page 1"] : ["page 1", "page 2"] });
    }
  });

  it("never loses the last line of a command run again", async () => {
    open();
    await write(PROMPT);
    for (let i = 0; i < 3; i++) {
      // From where the last one left the prompt, then from a clean one.
      await run("cat version", "a\r\n1.2.3");
      await settle();
      expect(last()).toBe("unsure");
    }
    await run("id", "uid=1\r\n");
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
    await run("cat version", "1.2.3");
    expect(last()).toBe("unsure");
  });

  it("has an array with no line break, behind a prompt with a prefix too", async () => {
    open();
    await write(PROMPT);
    await run("curl web", "[1,2]");
    expect(last()).toEqual({ command: "curl web", output: ["[1,2]"] });
    await run("activate", "", `(venv) ${PROMPT}`);
    await run("id", "uid=1\r\n", `(venv) ${PROMPT}`);
    await run("curl web", "{}", `(venv) ${PROMPT}`);
    expect(last()).toEqual({ command: "curl web", output: ["{}"] });
  });

  it("is unsure of a command the shell filled in", async () => {
    open();
    await write(PROMPT);
    await run("!!", "echo old\r\nold\r\n");
    expect(last()).toBe("unsure");
    await run("^old^new", "echo new\r\nnew\r\n");
    expect(last()).toBe("unsure");
  });

  it("has a command whose `!` the shell leaves alone, in single quotes or escaped", async () => {
    open(80);
    await write(PROMPT);
    await run("awk '!seen[$0]++' f", "a\r\n");
    expect(last()).toEqual({ command: "awk '!seen[$0]++' f", output: ["a"] });
    await run("echo \\!x", "!x\r\n");
    expect(last()).toEqual({ command: "echo \\!x", output: ["!x"] });
    // In double quotes the shell still reads it.
    await run('echo "!x"', "echo \"xyz\"\r\nxyz\r\n");
    expect(last()).toBe("unsure");
    await run(`echo "it's" !x`, "echo \"it's\" xyz\r\nit's xyz\r\n");
    expect(last()).toBe("unsure");
  });

  it("is still the one before after a line typed, erased and entered empty", async () => {
    open();
    await write(PROMPT);
    await run("ls", "a\r\n");
    await type("xy");
    for (const _ of "xy") {
      watch().input("\x7f");
      await write("\b \b");
    }
    watch().input("\r");
    await write(`\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "ls", output: ["a"] });
  });

  it("learns the prompt of a host whose name ends in a digit", async () => {
    open();
    await write(PROMPT);
    await run("ssh db1", "", "db1% ");
    await run("id", "uid=1\r\n", "db1% ");
    expect(last()).toEqual({ command: "id", output: ["uid=1"] });
  });

  it("leaves out the sign zsh puts after output with no line break", async () => {
    open(20);
    await write("web% ");
    // As zsh 5.9 sends it: the sign in reverse, spaces to the edge, then its prompt.
    const mark = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${" ".repeat(19)}\r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[J`;
    await run("printf foo", `foo${mark}`, "web% ");
    expect(last()).toEqual({ command: "printf foo", output: ["foo"] });
    await run("echo 50%", `50%\r\n${mark}`, "web% ");
    expect(last()).toEqual({ command: "echo 50%", output: ["50%"] });
    // Under it, a prompt of two lines.
    await run("printf {}", `{}${mark}~/code\r\n`, "web% ");
    expect(last()).toEqual({ command: "printf {}", output: ["{}"] });
    // fish 4.
    await run("printf bar", `bar\x1b[2m⏎\x1b[m${" ".repeat(19)}\r⏎ \r\x1b[K`, "web% ");
    expect(last()).toEqual({ command: "printf bar", output: ["bar"] });
  });

  it("reads no more than a prompt's length of one endless line", async () => {
    open(20, 5, 5000);
    await write(PROMPT);
    await enter("cat min.json", "");
    const read = vi.spyOn(term!.buffer.normal, "getLine");
    await write("x".repeat(20 * 3000));
    read.mockClear();
    await write("y");
    expect(read.mock.calls.length).toBeLessThan(100);
  });

  it("does not stall on typing after an endless line the server chose", async () => {
    open(200, 10, 10_000);
    await write(PROMPT);
    await enter("cat trap", "");
    await write(`:${" ".repeat(200 * 500)}xy`);
    const start = performance.now();
    await type("ls");
    watch().input("\r");
    expect(performance.now() - start).toBeLessThan(1_000);
    await write(`\r\n${PROMPT}`);
    await settle();
    expect(last()).toBe("unsure");
  });

  it("leaves out the rows a long command is wrapped on", async () => {
    open(20);
    await write(PROMPT);
    await run("echo 0123456789 0123456789", "done\r\n");
    expect(last()).toEqual({ command: "echo 0123456789 0123456789", output: ["done"] });
  });

  it("reads a command wrapped at a wide character as typed", async () => {
    open(20);
    await write(PROMPT);
    // The fifth 漢 does not fit in the row's last cell, which stays empty.
    await run("echo 漢字漢字漢字漢字", "x\r\n");
    expect(last()).toEqual({ command: "echo 漢字漢字漢字漢字", output: ["x"] });
  });

  it("keeps a wide character that fills a row's end, before a row that starts with one", async () => {
    open(20);
    await write(PROMPT);
    // `cat 漢字漢` ends exactly on the row's last column; `字` starts the next row.
    await run("cat 漢字漢字", "x\r\n");
    expect(last()).toEqual({ command: "cat 漢字漢字", output: ["x"] });
  });

  it("keeps a wide character that fills a row's end, with a Tab completion after it", async () => {
    open(20);
    await write(PROMPT);
    await type("cat 漢字漢");
    watch().input("\t");
    await write("字");
    watch().input("\r");
    await write(`\r\nx\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "cat 漢字漢字", output: ["x"] });
  });

  it("still has a wrapped command once the window is wider", async () => {
    open(20);
    await write(PROMPT);
    await run("echo 0123456789 0123456789", "done\r\n");
    term!.resize(60, 10);
    expect(last()).toEqual({ command: "echo 0123456789 0123456789", output: ["done"] });
  });

  it("leaves out what zsh writes at the right edge", async () => {
    open(30);
    await write("web% ");
    await type("ls", "ls                 12:30");
    watch().input("\r");
    await write("\r\na\r\nweb% ");
    expect(last()).toEqual({ command: "ls", output: ["a"] });
  });

  it("says its start is gone, rather than give a wrong text, once the screen was cleared", async () => {
    open();
    await write(PROMPT);
    await run("ls", "a\r\n");
    await run("clear; ls", `\x1b[H\x1b[2J\x1b[3Ja\r\nb\r\nc\r\n`);
    expect(last()).toBe("gone");
    await run("ls", "a\r\n");
    expect(last()).toEqual({ command: "ls", output: ["a"] });
    await write(`\x1b[H\x1b[2J${PROMPT}`);
    expect(last()).toBe("gone");
  });

  it("says when its start left the scrollback", async () => {
    open(40, 5, 10);
    await write(PROMPT);
    await run("seq 50", Array.from({ length: 50 }, (_, i) => `${i}\r\n`).join(""));
    await settle();
    expect(last()).toBe("gone");
    expect(onEnd).toHaveBeenCalledOnce();
    await run("ls", "a\r\n");
    expect(last()).toEqual({ command: "ls", output: ["a"] });
    watch().input("x");
    await write("\r\n".repeat(30));
    expect(last()).toBe("gone");
  });

  it("is unsure when the line no longer starts with its prompt", async () => {
    open();
    await write(`path\r\n${PROMPT}`);
    await type("ls");
    watch().input("\r");
    // A shell that draws the prompt it leaves behind in a short form.
    await write(`\r\x1b[K> ls\r\na\r\n${PROMPT}`);
    expect(last()).toBe("unsure");
  });

  it("takes no line break of a paste for Enter", async () => {
    open();
    await write(PROMPT);
    watch().input("\x1b[200~echo a\necho b\x1b[201~");
    await write("echo a");
    expect(last()).toBe("none");
  });

  it("does not look into a full-screen program", async () => {
    open();
    await write(PROMPT);
    await type("vim");
    watch().input("\r");
    await write(`\r\n\x1b[?1049h${PROMPT}`);
    watch().input(":");
    watch().input("\r");
    await settle();
    expect(last()).toBe("running");
    await write(`\x1b[?1049l${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "vim", output: [] });
  });

  it("finds a command SSIX typed before the first prompt", async () => {
    expectCommand("s1", "uptime\r");
    open();
    // Echoed by the terminal first, then by the shell behind its prompt.
    await write("Welcome\r\nuptime\r\n");
    expect(last()).toBe("none");
    await write(`${PROMPT}uptime\r\nup 3 days\r\n${PROMPT}`);
    await settle();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(last()).toEqual({ command: "uptime", output: ["up 3 days"] });
  });

  it("finds a command SSIX typed for the user to press Enter", async () => {
    expectCommand("s1", "uptime");
    open();
    await write("uptime\r\n");
    await write(`${PROMPT}uptime`);
    await settle();
    expect(last()).toBe("none");
    expect(onEnd).not.toHaveBeenCalled();
    watch().input("\r");
    await write(`\r\nup 3 days\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "uptime", output: ["up 3 days"] });
    // Enter pressed before the prompt shows.
    expectCommand("s1", "id");
    await write("\x1b[2J\x1b[Hid");
    watch().input("\r");
    await write(`\r\n${PROMPT}id\r\nme\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "id", output: ["me"] });
    // A shell that suggests the rest in grey behind the cursor.
    expectCommand("s1", "df");
    await write("df\x1b[90m -h /\x1b[39m\x1b[5D");
    watch().input("\r");
    await write(`\x1b[K\r\n/dev\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "df", output: ["/dev"] });
    // Gone on with before Enter.
    expectCommand("s1", "echo ");
    await write("echo ");
    await type("hi");
    watch().input("\r");
    await write(`\r\nhi\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "echo hi", output: ["hi"] });
    // Shortened with backspaces before Enter.
    expectCommand("s1", "ls -la /tmp");
    await write("ls -la /tmp");
    for (let i = 0; i < 5; i++) {
      watch().input("\x7f");
      await write("\b \b");
    }
    watch().input("\r");
    await write(`\r\ntotal 0\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "ls -la", output: ["total 0"] });
  });

  it("gives up on what SSIX typed once something else is typed first", async () => {
    expectCommand("s1", "uptime");
    open();
    await write("[sudo] password: ");
    watch().input("secret");
    watch().input("\r");
    await write(`\r\n${PROMPT}`);
    await type("ls");
    watch().input("\r");
    await write(`\r\na\r\n${PROMPT}`);
    await settle();
    await type("man uptime");
    watch().input("\r");
    await write(`\r\npage\r\n${PROMPT}`);
    await settle();
    expect(last()).toEqual({ command: "man uptime", output: ["page"] });
  });

  it("is unsure of several lines SSIX typed", async () => {
    expectCommand("s1", "cd /x\rls\r");
    open();
    await write(`${PROMPT}cd /x\r\nme@web:/x$ ls\r\na\r\nme@web:/x$ `);
    await settle();
    expect(last()).toBe("unsure");
  });

  it("forgets what was running when the connection drops", async () => {
    open();
    await write(PROMPT);
    await type("make");
    watch().input("\r");
    watch().reset();
    await write(`\r\n${PROMPT}`);
    await settle();
    expect(onEnd).not.toHaveBeenCalled();
    expect(last()).toBe("none");
  });

  it("counts the time from the last Enter", async () => {
    open();
    await write(PROMPT);
    vi.useFakeTimers({ toFake: ["Date"] });
    await type("make");
    watch().input("\r");
    vi.setSystemTime(Date.now() + 12_000);
    await write(`\r\n${PROMPT}`);
    await settle();
    vi.useRealTimers();
    expect(onEnd).toHaveBeenCalledWith(12_000, { command: "make", byHand: true, at: expect.any(Number) });
  });
});
