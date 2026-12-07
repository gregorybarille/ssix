/**
 * Spec 25: keyword highlighting.
 *
 *   • a word added in Settings › Terminal is coloured in terminal output;
 *   • the form refuses a word it already has, before saving;
 *   • removing the word takes its colour away again.
 *
 * Highlights are xterm decorations, one element each in the pane's DOM even
 * with the WebGL renderer, which draws the text itself to a canvas. The
 * command prints `den` and `ied` apart, so only the shell's answer holds the
 * whole word, never the echo of the typed line.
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

/** The status line is always there; only its text says a save went through. */
async function waitForSaved(): Promise<void> {
  const status = await browser.$(sel.settingsSavedStatus);
  await browser.waitUntil(async () => /settings saved/i.test(await status.getText()), {
    timeout: 10_000,
    timeoutMsg: "the highlighted words were not saved",
  });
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

  it("colours a word from Settings in terminal output, and refuses it twice", async () => {
    await addWord("denied");
    const rule = await browser.$(`${sel.settingsHighlightRule}[data-name="denied"]`);
    await rule.waitForExist({ timeout: 5_000 });

    await fill(sel.settingsHighlightWord, "DENIED");
    await click(sel.settingsHighlightAdd);
    const error = await browser.$(sel.settingsHighlightError);
    await error.waitForExist({ timeout: 5_000 });
    expect(await textContentOf(error)).toContain("already highlighted");
    await waitForSaved();

    await connectToConnection(CONNECTION);
    await waitForTerminalContains("server-a:~$", 30_000);
    expect(await highlightCount()).toBe(0);

    await typeIntoTerminal("echo access $(printf den)ied-$((40+2))\n");
    await waitForTerminalContains("access denied-42", 10_000);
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
    await closeAllTabs();
  });
});
