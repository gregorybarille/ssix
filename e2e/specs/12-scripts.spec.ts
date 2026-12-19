/**
 * Spec 12: run a snippet that has an interpreter, and commands typed once.
 *
 * Snippets are saved in the side panel editor of their view, which only
 * manages them; each run starts from a connection's menu, in the Run panel.
 * The first prints the user on stdout and a line on stderr, then exits 0 only
 * on server-a, so one card must show success and the other the failure with
 * its exit code; both show their own output.
 *
 * Another test cancels one mid-run: the card must come back cancelled with the
 * output printed so far, and its `sleep` must be gone from the server (the
 * cancel sends SIGTERM, not just a hang-up). While it runs, another snippet
 * picked in the panel must offer no Cancel and no Run.
 *
 * A Windows one is saved too. The servers are Linux, so it can only check that
 * the editor swaps in PowerShell and that the run starts PowerShell rather
 * than `sh`: the host answers "not found", exit 127.
 *
 * Then a command typed in the panel, with the shell working out part of what
 * it prints. On one host it runs in a terminal, which stays open, or closes on
 * a success when asked to, and never on a failure. It is then saved as a
 * snippet. With those terminals open, two commands run with Results must come
 * from one connection: the login a terminal has open, not one each.
 *
 * The run history then lists those runs: one shows its output again, one in a
 * terminal has none, one is asked for again, one is deleted, then all are.
 *
 * The last test leaves the view with unsaved changes in the editor: the
 * app must ask first, stay on "keep editing", and only switch on discard.
 * It starts from the sidebar's Snippets button, whose tooltip must say
 * what the view is for.
 *
 * Exercises `run_script` and `run_command` (exec of `sh -s` with the body on
 * stdin, both streams collected) and `cancel_script_run` against real
 * OpenSSH servers.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import { sel } from "../helpers/selectors.js";
import {
  click,
  clickDialogFooterButton,
  createDirectConnection,
  createPasswordCredential,
  fill,
  navigateTo,
  openRunPanel,
  pickOption,
  rightClick,
  textContentOf,
  waitForGone,
  waitForTerminalContains,
} from "../helpers/flows.js";

/** The shell must run it for the output to read `hello-42`. */
const COMMAND = "echo hello-$((40+2))";

const SCRIPT_LINES = [
  "whoami",
  "echo to-stderr >&2",
  `[ "$(whoami)" = ${TARGETS.a.user} ] || exit 4`,
];

/** WebKit's WebDriver drops "\n" from typed text, so press Enter between lines. */
async function typeLines(selector: string, lines: string[]): Promise<void> {
  await fill(selector, lines[0]);
  const el = await browser.$(selector);
  for (const line of lines.slice(1)) {
    await browser.keys(["Enter"]);
    await el.addValue(line);
  }
  const typed = await browser.execute((node: HTMLTextAreaElement) => node.value, el as unknown as HTMLTextAreaElement);
  expect(typed).toBe(lines.join("\n"));
}

/** Save a snippet that an interpreter reads, from the side panel editor. */
async function createScript(name: string, lines: string[], { windows = false, tag = "" } = {}): Promise<void> {
  await navigateTo("snippets");
  await click(sel.addSnippetButton);
  const form = await browser.$(sel.snippetForm);
  await form.waitForExist({ timeout: 10_000 });
  await fill(sel.snippetFormName, name);
  await pickOption(sel.snippetFormRunsWith, "An interpreter");
  if (windows) {
    await click(sel.snippetFormPlatformWindows);
    const interpreter = await browser.$(sel.snippetFormInterpreter);
    expect(await interpreter.getValue()).toBe("powershell");
  }
  await typeLines(sel.snippetFormCommand, lines);
  if (tag) {
    await fill(sel.snippetFormTags, tag);
    await browser.keys(["Enter"]);
  }
  await clickDialogFooterButton(sel.snippetFormSubmit);
  await waitForGone(sel.snippetForm);
  await (await browser.$(sel.snippetRowByName(name))).waitForExist({ timeout: 10_000 });
}

/** Run a saved snippet from the first host's menu, with the others ticked too. */
async function runOn(snippet: string, [first, ...others]: string[]): Promise<void> {
  await openRunPanel(first);
  await pickOption(sel.runWhat, snippet);
  for (const host of others) await click(sel.scriptHostByName(host));
  const count = others.length + 1;
  const label = `on ${count} host${count === 1 ? "" : "s"}`;
  await browser.waitUntil(async () => (await textContentOf(await browser.$(sel.scriptRunHosts))).includes(label), {
    timeout: 5_000,
    timeoutMsg: `Run never said "${label}"`,
  });
  await click(sel.scriptRun);
}

async function resultCard(name: string, status: string): Promise<WebdriverIO.Element> {
  const card = await browser.$(`${sel.scriptResultByName(name)}[data-status="${status}"]`);
  await card.waitForExist({ timeout: 30_000 });
  return card;
}

describe("Snippets run on hosts", () => {
  before(async () => {
    await waitForServers(["a", "b"]);
  });

  it("runs a script on two hosts and shows each host's output and exit code", async () => {
    await waitForAppReady();
    for (const key of ["a", "b"] as const) {
      await createPasswordCredential({
        name: `cred-12-${key}`,
        username: TARGETS[key].user,
        password: TARGETS[key].password,
      });
      await createDirectConnection({
        name: `conn-12-${key}`,
        host: TARGETS[key].host,
        port: TARGETS[key].sshPort,
        credentialName: `cred-12-${key}`,
        tags: ["scripts-12"],
      });
    }

    // The editor opens in the side panel, beside the list.
    await navigateTo("snippets");
    await click(sel.addSnippetButton);
    await (await browser.$(`${sel.appPanelSlot} ${sel.snippetForm}`)).waitForExist({ timeout: 10_000 });
    await click(sel.snippetFormCancel);
    await createScript("script-12", SCRIPT_LINES, { tag: "ops-12" });
    expect(await textContentOf(await browser.$(sel.snippetRowByName("script-12")))).toContain("ops-12");
    // The view only manages them: no host to pick there.
    expect(await (await browser.$(sel.scriptRunArea)).isExisting()).toBe(false);
    await runOn("script-12", ["conn-12-a", "conn-12-b"]);

    const a = await resultCard("conn-12-a", "success");
    expect(await a.getAttribute("data-exit-code")).toBe("0");
    expect(await textContentOf(await a.$(sel.scriptResultStdout))).toContain(TARGETS.a.user);
    expect(await textContentOf(await a.$(sel.scriptResultStderr))).toContain("to-stderr");

    const b = await resultCard("conn-12-b", "error");
    expect(await b.getAttribute("data-exit-code")).toBe("4");
    expect(await textContentOf(await b.$(sel.scriptResultStdout))).toContain(TARGETS.b.user);
    expect(await textContentOf(b)).toContain("exit 4");
  });

  it("ticks the hosts of a tag at once", async () => {
    await openRunPanel("conn-12-a");
    const checked = async (name: string) =>
      (await (await browser.$(`${sel.scriptHostByName(name)} [role="checkbox"]`)).getAttribute("data-state")) ===
      "checked";
    // From nothing ticked: All hosts twice.
    await click(sel.scriptHostsAll);
    if (await checked("conn-12-a")) await click(sel.scriptHostsAll);
    await click(sel.scriptHostsTag);
    await click(sel.scriptHostsTagItem("scripts-12"));
    await browser.waitUntil(async () => (await checked("conn-12-a")) && (await checked("conn-12-b")), {
      timeout: 5_000,
      timeoutMsg: "Tick tag did not tick the tag's two hosts",
    });
    await click(sel.scriptHostsAll);
    if (await checked("conn-12-a")) await click(sel.scriptHostsAll);
  });

  it("cancels a running script and stops it on the server", async () => {
    await createScript("script-12-slow", ["echo started", "sleep 30", "echo finished"]);
    await runOn("script-12-slow", ["conn-12-a"]);
    await resultCard("conn-12-a", "running");
    // Let the script start: a run cancelled before it starts never runs.
    await browser.pause(1_500);
    // Another snippet waits: its Run is off and it has no Cancel.
    await pickOption(sel.runWhat, "script-12");
    await (await browser.$(sel.scriptCancel)).waitForExist({ reverse: true, timeout: 5_000 });
    expect(await (await browser.$(sel.scriptRun)).isEnabled()).toBe(false);
    await pickOption(sel.runWhat, "script-12-slow");
    await click(sel.scriptCancel);

    const card = await resultCard("conn-12-a", "cancelled");
    expect(await textContentOf(card)).toContain("cancelled");
    const stdout = await textContentOf(await card.$(sel.scriptResultStdout));
    expect(stdout).toContain("started");
    expect(stdout).not.toContain("finished");
    await (await browser.$(sel.scriptCancel)).waitForExist({ reverse: true, timeout: 5_000 });

    // SIGTERM went to the whole process group, so the sleep is gone too.
    await createScript("script-12-check", ['ps | grep -q "[s]leep 30" && exit 1', "exit 0"]);
    await runOn("script-12-check", ["conn-12-a"]);
    await resultCard("conn-12-a", "success");
  });

  it("runs a Windows script through PowerShell", async () => {
    await createScript("script-12-windows", ["Get-Date"], { windows: true });
    expect(await textContentOf(await browser.$(sel.snippetRowByName("script-12-windows")))).toContain("powershell");
    await runOn("script-12-windows", ["conn-12-a"]);
    expect(await textContentOf(await browser.$(sel.scriptPlatform))).toContain("Windows");

    const card = await resultCard("conn-12-a", "error");
    expect(await card.getAttribute("data-exit-code")).toBe("127");
    expect(await textContentOf(await card.$(sel.scriptResultStderr))).toContain("powershell");
  });

  /** A selector inside the Run panel. */
  const inPanel = (selector: string) => `${sel.runPanel} ${selector}`;

  /** Run what was typed in the panel, in a terminal: the panel closes and the terminals show. */
  async function runInTerminal(command: string): Promise<void> {
    await fill(inPanel(sel.commandBody), command);
    expect(await (await browser.$(inPanel(sel.runWhereTerminal))).getAttribute("aria-checked")).toBe("true");
    await click(inPanel(sel.scriptRun));
    await waitForGone(sel.runPanel);
  }

  const tabs = async () => (await browser.$$(sel.terminalTabCloseAny)).length;

  it("starts from a connection's menu, with that connection picked as the host", async () => {
    await openRunPanel("conn-12-b");
    await pickOption(sel.runWhat, "script-12");
    const picked = async (name: string) =>
      (await browser.$(inPanel(`${sel.scriptHostByName(name)} [role="checkbox"]`))).getAttribute("aria-checked");
    expect(await picked("conn-12-b")).toBe("true");
    expect(await picked("conn-12-a")).toBe("false");

    await click(inPanel(sel.scriptRun));
    const b = await resultCard("conn-12-b", "error");
    expect(await b.getAttribute("data-exit-code")).toBe("4");
  });

  it("runs a command typed for a connection in the panel, results beside the list", async () => {
    await openRunPanel("conn-12-a");
    // Nothing to run yet.
    expect(await (await browser.$(inPanel(sel.scriptRun))).isEnabled()).toBe(false);
    await fill(inPanel(sel.commandBody), COMMAND);
    await click(inPanel(sel.runWhereResults));
    await click(inPanel(sel.scriptRun));
    const card = await resultCard("conn-12-a", "success");
    expect(await textContentOf(await card.$(sel.scriptResultStdout))).toContain("hello-42");
    // The run brought its results up: the Run row at the top of the panel, their heading under it.
    const shown = await browser.execute(
      (area: string, row: string, ran: string) => {
        const panel = document.querySelector(area)!.getBoundingClientRect();
        const runRow = document.querySelector(row)!.getBoundingClientRect();
        const line = document.querySelector(ran)!.getBoundingClientRect();
        return {
          rowFromTop: Math.round(runRow.top - panel.top),
          headingInSight: line.top >= panel.top && line.bottom <= panel.bottom,
        };
      },
      inPanel(sel.scriptRunArea),
      inPanel(sel.runRow),
      inPanel(sel.commandRan),
    );
    expect(shown.headingInSight).toBe(true);
    expect(shown.rowFromTop).toBeGreaterThanOrEqual(0);
    expect(shown.rowFromTop).toBeLessThan(40);
  });

  it("runs it in a terminal that stays open, then saves it as a snippet", async () => {
    const before = await tabs();
    await openRunPanel("conn-12-a");
    await runInTerminal(COMMAND);
    // The "Keep this command?" toast lasts 6 s: take it before waiting on the output.
    await click(sel.appToastAction);
    await waitForTerminalContains("hello-42", 30_000);
    await browser.pause(1_500);
    expect(await tabs()).toBe(before + 1);

    await fill(inPanel(sel.commandSaveName), "snippet-12-from-command");
    await click(inPanel(sel.commandSaveSubmit));
    await (await browser.$(inPanel(sel.commandSaved))).waitForExist({ timeout: 10_000 });
    await navigateTo("snippets");
    const row = await browser.$(sel.snippetRowByName("snippet-12-from-command"));
    await row.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(row)).toContain(COMMAND);
  });

  it("closes the terminal on a success when asked to, and keeps it on a failure", async () => {
    const before = await tabs();
    await openRunPanel("conn-12-a");
    await fill(inPanel(sel.commandBody), "echo closing; false");
    await click(inPanel(sel.runCloseOnSuccess));
    await runInTerminal("echo closing; false");
    await waitForTerminalContains("closing", 30_000);
    await browser.pause(2_000);
    expect(await tabs()).toBe(before + 1);

    await openRunPanel("conn-12-a");
    expect(await (await browser.$(inPanel(sel.runCloseOnSuccess))).getAttribute("aria-checked")).toBe("true");
    await runInTerminal("sleep 2");
    await browser.waitUntil(async () => (await tabs()) === before + 2, { timeout: 10_000, timeoutMsg: "no terminal opened" });
    await browser.waitUntil(async () => (await tabs()) === before + 1, {
      timeout: 30_000,
      timeoutMsg: "the terminal stayed after its command succeeded",
    });
  });

  it("runs with Results on the login a terminal has open", async () => {
    // Terminals of conn-12-a are open from the tests above. Two runs on logins of
    // their own would come from two ports.
    const connectionOf = async (word: string) => {
      await openRunPanel("conn-12-a");
      await fill(inPanel(sel.commandBody), `echo ${word} $SSH_CONNECTION`);
      await click(inPanel(sel.runWhereResults));
      await click(inPanel(sel.scriptRun));
      let out = "";
      await browser.waitUntil(
        async () => {
          const card = await resultCard("conn-12-a", "success");
          out = await textContentOf(await card.$(sel.scriptResultStdout));
          return out.includes(`${word} `);
        },
        { timeout: 30_000, timeoutMsg: `no result said "${word}"` },
      );
      return out.trim().split(/\s+/).slice(1).join(" ");
    };
    const first = await connectionOf("first");
    expect(first.split(" ").length).toBe(4);
    expect(await connectionOf("second")).toBe(first);
  });

  it("suggests a command run before while one is typed", async () => {
    await openRunPanel("conn-12-a");
    await fill(inPanel(sel.commandBody), "sleep");
    await click(inPanel(sel.commandSuggestion("sleep 2")));
    expect(await (await browser.$(inPanel(sel.commandBody))).getValue()).toBe("sleep 2");
    await waitForGone(inPanel(sel.commandSuggestion("sleep 2")));
  });

  it("keeps the runs with their output, to read, run again and clear", async () => {
    await openRunPanel("conn-12-a");
    await fill(inPanel(sel.commandBody), "not run yet");
    await click(inPanel(sel.runHistoryButton));
    const rows = async () => browser.$$(sel.runHistoryRow).length;
    // The newest of those it finds: a command can have run several times.
    const openNewest = async (selector: string) => {
      await browser.waitUntil(async () => (await browser.$$(selector).length) > 0, { timeout: 10_000, timeoutMsg: `no run listed: ${selector}` });
      await (await browser.$$(selector))[0].click();
      await (await browser.$(sel.runHistoryCommand)).waitForExist({ timeout: 10_000 });
    };
    await browser.waitUntil(async () => (await rows()) > 2, { timeout: 10_000, timeoutMsg: "no runs listed" });

    // The newest with this command ran in a terminal; an older one showed its results.
    await openNewest(sel.runHistoryRowByName(COMMAND));
    await (await browser.$(sel.runHistoryTerminal)).waitForExist({ timeout: 10_000 });

    // A command typed and not run is replaced only after asking.
    await click(sel.runHistoryAgain);
    await click(sel.runHistoryReplaceConfirm);
    const body = await browser.$(inPanel(sel.commandBody));
    await body.waitForExist({ timeout: 10_000 });
    expect(await body.getValue()).toBe(COMMAND);
    await click(inPanel(sel.runHistoryButton));
    await openNewest(sel.runHistoryRowByName("script-12"));
    // Its last run was on this host alone.
    const card = await browser.$(`${sel.runHistory} ${sel.scriptResultByName("conn-12-b")}`);
    await card.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(card)).toContain(TARGETS.b.user);
    await click(sel.runHistoryAgain);
    await (await browser.$(sel.runPanel)).waitForExist({ timeout: 10_000 });
    await waitForGone(sel.runHistory);

    await click(inPanel(sel.runHistoryButton));
    await browser.waitUntil(async () => (await rows()) > 2, { timeout: 10_000 });
    const before = await rows();
    await openNewest(sel.runHistoryRow);
    await click(sel.runHistoryDelete);
    await click(sel.runHistoryDeleteConfirm);
    await browser.waitUntil(async () => (await rows()) === before - 1, { timeout: 10_000, timeoutMsg: "the run was not deleted" });
    // A row's menu has the page's buttons.
    await rightClick(sel.runHistoryRow);
    await click(sel.runHistoryRowDelete);
    await click(sel.runHistoryDeleteConfirm);
    await browser.waitUntil(async () => (await rows()) === before - 2, { timeout: 10_000, timeoutMsg: "the run was not deleted from its menu" });
    await click(sel.runHistoryClear);
    await click(sel.runHistoryClearConfirm);
    await waitForGone(sel.runHistoryRow);
  });

  it("asks before leaving the view with unsaved changes", async () => {
    const nav = await browser.$(sel.navSnippets);
    await browser.execute((node: HTMLElement) => node.focus(), nav as unknown as HTMLElement);
    const tooltip = await browser.$(sel.navTooltip("nav-snippets"));
    await tooltip.waitForExist({ timeout: 5_000 });
    expect(await textContentOf(tooltip)).toContain("Saved commands");
    await navigateTo("snippets");
    await click(sel.addSnippetButton);
    await (await browser.$(sel.snippetForm)).waitForExist({ timeout: 10_000 });
    await fill(sel.snippetFormName, "script-12-unsaved");

    await navigateTo("connections");
    const discard = await browser.$(sel.snippetDiscardConfirm);
    await discard.waitForExist({ timeout: 5_000 });
    await click(sel.snippetDiscardCancel);
    await discard.waitForExist({ reverse: true, timeout: 5_000 });
    expect(await (await browser.$(sel.snippetFormName)).getValue()).toBe("script-12-unsaved");
    expect(await (await browser.$(sel.addConnectionButton)).isExisting()).toBe(false);

    await navigateTo("connections");
    await click(sel.snippetDiscardConfirm);
    await (await browser.$(sel.addConnectionButton)).waitForExist({ timeout: 5_000 });
    await navigateTo("snippets");
    expect(await (await browser.$(sel.snippetForm)).isExisting()).toBe(false);
    expect(await (await browser.$(sel.snippetRowByName("script-12-unsaved"))).isExisting()).toBe(false);
  });
});
