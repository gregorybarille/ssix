/**
 * Spec 27: shell integration.
 *
 *   • a shell set up with the bash line of docs/terminal-ux.md reports its
 *     folder: Browse files in the tab's menu opens the Files view there;
 *   • New terminal here in the Files view opens a terminal at that folder;
 *   • Mod+Shift+Up and Down jump between the prompts it marks;
 *   • a command of 10 s or more that ends in a tab not on screen marks the tab;
 *   • with nothing set up (the second terminal's shell), Mod+Shift+L copies what
 *     the last command printed, and a long one that ends while another view is on
 *     screen marks its tab, the Terminals button and the connection's row;
 *   • a command typed before is suggested, Right arrow types it, and Clear… forgets it.
 *
 * The bash line is read from the docs, so the documented setup is the one
 * tested. The servers' login shell is BusyBox ash; bash is started inside it.
 *
 * Exercises `src/components/terminal/shellIntegration.ts`, `src/lib/shellMarks.ts`,
 * `src/lib/commandWatch.ts`,
 * `browseFiles` in `src/store/useSftpStore.ts`, `FilesView.tsx` and the
 * `remote_path` of `ssh_connect`. See docs/terminal-ux.md.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  navigateTo,
  rightClick,
  textContentOf,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const CONN = "conn-27";
const FOLDER = "/tmp/si27/my dir";
const AT_FOLDER = `server-a:${FOLDER}$`;

/** The bash setup line, as docs/terminal-ux.md gives it. */
function documentedBashLine(): string {
  const docs = readFileSync(resolve(process.cwd(), "docs/terminal-ux.md"), "utf8");
  const line = /## Shell integration[\s\S]*?```bash\n(.+)\n```/.exec(docs)?.[1];
  if (!line) throw new Error("docs/terminal-ux.md has no bash setup line");
  return line;
}

const textOf = (id: string) =>
  browser.execute((session: string) => window.__ssixTerminalText?.(session) ?? "", id);
const stateOf = async (id: string) =>
  (await browser.execute((session: string) => window.__ssixTerminalState?.(session) ?? null, id))!;
const viewportOf = async (id: string) => (await stateOf(id)).viewportY;

function sessionIdList(): Promise<string[]> {
  return browser.execute(
    (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((pane) => pane.dataset.sessionId ?? ""),
    sel.terminalContainer,
  );
}

async function waitForText(id: string, needle: string, timeout = 30_000): Promise<void> {
  await browser.waitUntil(async () => (await textOf(id)).includes(needle), {
    timeout,
    timeoutMsg: `The terminal never showed ${JSON.stringify(needle)}`,
  });
}

/** Type a line in a session; one `keys` call per key, as a repeated key held in one call types once. */
async function typeLine(id: string, line: string): Promise<void> {
  await click(sel.terminalContainerBySession(id));
  for (const key of `${line}\n`) await browser.keys([key]);
}

async function showTab(index: number): Promise<void> {
  const tabs = await browser.$$('[role="tab"]');
  await tabs[index].click();
}

describe("Shell integration", () => {
  let first = "";
  let second = "";

  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await closeAllTabs();
    await createPasswordCredential({ name: "cred-27", username: TARGETS.a.user, password: TARGETS.a.password });
    await createDirectConnection({
      name: CONN,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-27",
    });
    await connectToConnection(CONN);
    await browser.waitUntil(async () => (await sessionIdList()).length === 1, { timeout: 30_000 });
    [first] = await sessionIdList();
    await waitForText(first, "server-a:~$");
    await typeLine(first, "bash");
    await typeLine(first, "PS1='\\h:\\w\\$ '");
    await typeLine(first, documentedBashLine());
    await typeLine(first, `mkdir -p "${FOLDER}" && cd "${FOLDER}"`);
    await waitForText(first, AT_FOLDER);
  });

  after(async () => {
    await closeAllTabs();
  });

  it("opens the Files view at the shell's folder from the tab's menu", async () => {
    await rightClick('[role="tab"]');
    await click(sel.terminalTabBrowse);
    await browser.waitUntil(
      async () => (await (await browser.$(sel.filesPane("remote"))).getAttribute("data-path")) === FOLDER,
      { timeout: 20_000, timeoutMsg: "the Files view did not open at the shell's folder" },
    );
  });

  it("opens a shell at the folder on screen from the Files view", async () => {
    await click(sel.filesOpenShell);
    await browser.waitUntil(async () => (await sessionIdList()).length === 2, {
      timeout: 30_000,
      timeoutMsg: "no second terminal opened",
    });
    second = (await sessionIdList()).find((id) => id !== first)!;
    // The new shell is ash, with no setup: the folder came from the Files view.
    await waitForText(second, AT_FOLDER);
  });

  it("jumps between prompts with Mod+Shift+Up and Down", async () => {
    await showTab(0);
    await typeLine(first, "seq 1 100");
    await waitForText(first, "\n100\n");
    const bottom = await viewportOf(first);
    expect(bottom).toBeGreaterThan(0);

    await browser.keys(["Control", "Shift", "ArrowUp"]);
    await browser.waitUntil(async () => (await viewportOf(first)) < bottom, {
      timeout: 5_000,
      timeoutMsg: "Mod+Shift+Up did not scroll",
    });
    const top = await viewportOf(first);
    expect((await textOf(first)).split("\n")[top]).toBe(`${AT_FOLDER} seq 1 100`);

    await browser.keys(["Control", "Shift", "ArrowDown"]);
    await browser.waitUntil(async () => (await viewportOf(first)) === bottom, {
      timeout: 5_000,
      timeoutMsg: "Mod+Shift+Down did not go back to the bottom",
    });
    // Neither reached the shell: its line is still empty.
    expect((await textOf(first)).trimEnd().endsWith(AT_FOLDER)).toBe(true);
  });

  it("marks the tab of a long command that ended while another tab was on screen", async () => {
    await typeLine(first, "sleep 11");
    await showTab(1);
    const mark = await browser.$(sel.terminalTabCommandFinished);
    await mark.waitForExist({ timeout: 25_000, timeoutMsg: "the tab was not marked" });
    expect(await (await browser.$$('[role="tab"]'))[0].getAttribute("aria-label")).toContain("command finished");
    await showTab(0);
    await mark.waitForExist({ reverse: true, timeout: 5_000, timeoutMsg: "the mark stayed once the tab showed" });
  });

  it("copies what the last command printed, with nothing set up on the server", async () => {
    // What reaches the clipboard, kept where the test can read it.
    await browser.execute(() => {
      const copied: string[] = [];
      (window as unknown as { __copied: string[] }).__copied = copied;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text: string) => void copied.push(text), readText: async () => "" },
      });
    });
    await showTab(1);
    await typeLine(second, "seq 41 43");
    await waitForText(second, "\n43\n");
    await browser.waitUntil(async () => (await textOf(second)).trimEnd().endsWith(AT_FOLDER), { timeout: 10_000 });
    // The app counts the command as ended once the prompt has stayed still a moment.
    await browser.waitUntil(async () => (await stateOf(second)).lastCommand === "known", {
      timeout: 10_000,
      timeoutMsg: "the app never counted seq as ended",
    });
    await browser.keys(["Control", "Shift", "l"]);
    await browser.waitUntil(
      async () => (await textContentOf(await browser.$(sel.appToast))).includes("Copied 3 lines of: seq 41 43"),
      { timeout: 10_000, timeoutMsg: "no toast said what was copied" },
    );
    const copied = await browser.execute(() => (window as unknown as { __copied: string[] }).__copied);
    expect(copied).toEqual(["41\n42\n43"]);
  });

  it("suggests a command typed before, typed by Right arrow alone, until they are cleared", async () => {
    const lineOf = async () => (await textOf(second)).trimEnd().split("\n").pop()!;
    await click(sel.terminalContainerBySession(second));
    for (const key of "seq 4") await browser.keys([key]);
    const suggestion = await browser.$(sel.terminalSuggestion);
    await suggestion.waitForExist({ timeout: 10_000, timeoutMsg: "nothing was suggested" });
    expect(await textContentOf(suggestion)).toBe("1 43");
    expect(await lineOf()).toBe(`${AT_FOLDER} seq 4`);
    await browser.keys(["ArrowRight"]);
    await browser.waitUntil(async () => (await lineOf()) === `${AT_FOLDER} seq 41 43`, {
      timeout: 5_000,
      timeoutMsg: "Right arrow did not take the suggestion",
    });
    await browser.keys(["Control", "c"]);

    await navigateTo("settings");
    await click(sel.settingsTab("terminal"));
    await click(sel.settingsTypedCommandsClear);
    await click(sel.typedCommandsClearConfirm);
    await (await browser.$(`${sel.settingsTypedCommandsClear}:disabled`)).waitForExist({ timeout: 10_000 });
    await click(sel.navTerminals);
    await click(sel.terminalContainerBySession(second));
    for (const key of "seq 4") await browser.keys([key]);
    await browser.waitUntil(async () => (await lineOf()).endsWith("seq 4"), { timeout: 5_000 });
    expect(await suggestion.isExisting()).toBe(false);
    await browser.keys(["Control", "c"]);
  });

  it("colors the connection's row when a long command ends behind another view", async () => {
    await typeLine(second, "sleep 11");
    await navigateTo("connections");
    const row = await browser.$(sel.connectionRowByName(CONN));
    const mark = await row.$(sel.connectionCommandFinished);
    await mark.waitForExist({ timeout: 25_000, timeoutMsg: "the connection's row was not marked" });
    expect(await (await browser.$(sel.navTerminals)).getAttribute("aria-label")).toContain("command finished");
    await click(sel.navTerminals);
    await navigateTo("connections");
    await mark.waitForExist({ reverse: true, timeout: 5_000, timeoutMsg: "the mark stayed once the terminal showed" });
  });
});
