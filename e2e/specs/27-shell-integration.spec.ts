/**
 * Spec 27: shell integration.
 *
 *   • a shell set up with the bash line of docs/terminal-ux.md reports its
 *     folder: Browse files in the tab's menu opens the Files view there;
 *   • New terminal here in the Files view opens a terminal at that folder;
 *   • Mod+Shift+Up and Down jump between the prompts it marks;
 *   • a command of 10 s or more that ends in a tab not on screen marks the tab.
 *
 * The bash line is read from the docs, so the documented setup is the one
 * tested. The servers' login shell is BusyBox ash; bash is started inside it.
 *
 * Exercises `src/components/terminal/shellIntegration.ts`, `src/lib/shellMarks.ts`,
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
  rightClick,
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
const viewportOf = async (id: string) =>
  (await browser.execute((session: string) => window.__ssixTerminalState?.(session) ?? null, id))!.viewportY;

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
});
