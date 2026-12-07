/**
 * Spec 25: keyword highlighting.
 *
 *   • a new list holds the default words, and timestamps are on;
 *   • a word added in Settings › Terminal is coloured in terminal output;
 *   • the form refuses a word it already has, before saving;
 *   • removing the word takes its colour away again;
 *   • the default words come back with one button, and timestamps are coloured.
 *
 * Highlights are xterm decorations, one element each in the pane's DOM even
 * with the WebGL renderer, which draws the text itself to a canvas. Commands
 * print a word or a time in pieces (`$(printf lo)st`), so only the shell's
 * answer holds the whole of it, never the echo of the typed line.
 *
 * Exercises `src/components/terminal/keywordHighlight.ts`,
 * `src/components/settings/HighlightRules.tsx` and `check_highlight_rules`
 * in `src-tauri/src/models.rs`. See docs/terminal-ux.md.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  fill,
  navigateTo,
  reveal,
  textContentOf,
  typeIntoTerminal,
  waitForGone,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const CREDENTIAL = "cred-25";
const CONNECTION = "conn-25";

/** Highlights drawn in the terminal on screen. */
function highlightCount(): Promise<number> {
  return browser.execute(
    (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((pane) => pane.style.display !== "none")
        .reduce((n, pane) => n + pane.querySelectorAll(".xterm-decoration").length, 0),
    sel.terminalContainer,
  );
}

/**
 * The status line is always there; only its text says a save went through.
 * Then wait for the text to go, so the next wait cannot pass on this save's.
 */
async function waitForSaved(): Promise<void> {
  const status = await browser.$(sel.settingsSavedStatus);
  await browser.waitUntil(async () => /settings saved/i.test(await status.getText()), {
    timeout: 10_000,
    timeoutMsg: "the highlighted words were not saved",
  });
  await browser.waitUntil(async () => !/settings saved/i.test(await status.getText()), { timeout: 10_000 });
}

async function setTimestamps(on: boolean): Promise<void> {
  const toggle = await browser.$(sel.settingsHighlightTimestamps);
  await reveal(sel.settingsHighlightTimestamps);
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await click(sel.settingsHighlightTimestamps);
}

async function addWord(word: string): Promise<void> {
  await navigateTo("settings");
  await reveal(sel.settingsHighlightWord);
  await fill(sel.settingsHighlightWord, word);
  await click(sel.settingsHighlightAdd);
}

describe("Keyword highlighting", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await closeAllTabs();
    await createPasswordCredential({
      name: CREDENTIAL,
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createDirectConnection({
      name: CONNECTION,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: CREDENTIAL,
    });
  });

  it("starts with the default words and timestamps on", async () => {
    await navigateTo("settings");
    for (const word of ["error", "denied", "warn"]) {
      await browser.$(`${sel.settingsHighlightRule}[data-name="${word}"]`).waitForExist({ timeout: 5_000 });
    }
    expect(await browser.$(sel.settingsHighlightDefaults).isExisting()).toBe(false);
    expect(await (await browser.$(sel.settingsHighlightTimestamps)).getAttribute("aria-checked")).toBe("true");

    // The rest of the spec counts its own highlights only.
    // One row at a time: the selector helpers refuse a match of several.
    const firstRemove = `${sel.settingsHighlightRule}:first-child ${sel.settingsHighlightRemove}`;
    while (await browser.execute((s: string) => document.querySelector(s) !== null, firstRemove)) {
      await reveal(firstRemove);
      await click(firstRemove);
    }
    await waitForGone(sel.settingsHighlightRule);
    await waitForSaved();
    await setTimestamps(false);
    await waitForSaved();
  });

  it("colours a word from Settings in terminal output, and refuses it twice", async () => {
    await addWord("lost");
    const rule = await browser.$(`${sel.settingsHighlightRule}[data-name="lost"]`);
    await rule.waitForExist({ timeout: 5_000 });
    await waitForSaved();

    await fill(sel.settingsHighlightWord, "LOST");
    await click(sel.settingsHighlightAdd);
    const error = await browser.$(sel.settingsHighlightError);
    await error.waitForExist({ timeout: 5_000 });
    expect(await textContentOf(error)).toContain("already highlighted");

    await connectToConnection(CONNECTION);
    await waitForTerminalContains("server-a:~$", 30_000);
    expect(await highlightCount()).toBe(0);

    await typeIntoTerminal("echo link $(printf lo)st-$((40+2))\n");
    await waitForTerminalContains("link lost-42", 10_000);
    await browser.waitUntil(async () => (await highlightCount()) === 1, {
      timeout: 5_000,
      timeoutMsg: "the word was not highlighted, or the typed line was too",
    });
  });

  it("takes the colour away when the word is removed", async () => {
    await navigateTo("settings");
    await reveal(sel.settingsHighlightRemove);
    await click(sel.settingsHighlightRemove);
    await waitForGone(sel.settingsHighlightRule);
    await waitForSaved();

    await click(sel.navTerminals);
    await browser.waitUntil(async () => (await highlightCount()) === 0, {
      timeout: 5_000,
      timeoutMsg: "the highlight stayed after its word was removed",
    });
  });

  it("brings the default words back, and colours timestamps", async () => {
    await navigateTo("settings");
    await reveal(sel.settingsHighlightDefaults);
    await click(sel.settingsHighlightDefaults);
    await browser.$(`${sel.settingsHighlightRule}[data-name="error"]`).waitForExist({ timeout: 5_000 });
    await waitForGone(sel.settingsHighlightDefaults);
    await setTimestamps(true);
    await waitForSaved();

    await click(sel.navTerminals);
    const before = await highlightCount();
    await typeIntoTerminal("echo $(printf err)or at $(printf 10:1)5:00-$((40+2))\n");
    await waitForTerminalContains("error at 10:15:00-42", 10_000);
    await browser.waitUntil(async () => (await highlightCount()) === before + 2, {
      timeout: 5_000,
      timeoutMsg: "the default word and the time were not both highlighted",
    });
    await closeAllTabs();
  });
});
