/**
 * Spec 20: the terminal beyond a plain shell.
 *
 *   • it keeps its scrollback and session across views, off screen;
 *   • the terminal that stays is the same one when its tab splits or a split closes;
 *   • find in the scrollback (Ctrl+Shift+F);
 *   • copy and paste, and what a paste cannot do;
 *   • links, which come from output and so are not to be trusted;
 *   • broadcast input across the panes of a tab;
 *   • a connection's own font and colours.
 *
 * Commands print `<tag>-42` from `$((40+2))`, so the echo of the typed line
 * can never be mistaken for the shell's answer. Terminals are read through
 * `window.__ssixTerminalText`, which also reads one off screen. The suite runs
 * on Linux only, where the shortcut modifier is Ctrl.
 *
 * Exercises `src/components/terminal/Terminal.tsx`, `src/components/terminal/`,
 * `src/lib/terminalTheme.ts` and `validate_color_scheme` in
 * `src-tauri/src/commands/connections.rs`. See docs/terminal-ux.md.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import { flaggedProxy } from "../helpers/flagged-proxy.js";
import {
  click,
  clickDialogFooterButton,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  fill,
  navigateTo,
  openConnectionEditor,
  openSettingsTab,
  pickOption,
  pressPaletteShortcut,
  reveal,
  rightClick,
  saveConnectionForm,
  textContentOf,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const PROMPT_A = "server-a:~$";
const PROMPT_B = "server-b:~$";
const CREDENTIAL_A = "cred-20-a";
const CREDENTIAL_B = "cred-20-b";
const RECONNECTED = "[SSIX] Reconnected.";
const CLOSED = "Connection closed.";
/** What a terminal shows with no scheme of its own: the app's background, dark or light. */
const APP_BACKGROUNDS = ["#1e2329", "#ffffff"];
/** Long enough for a key that was going to reach somewhere to have done so. */
const SETTLE_MS = 500;

function dataDir(): string {
  const dir = currentTestDataDir();
  if (!dir) throw new Error("SSIX_DATA_DIR is not set");
  return dir;
}

const { refuseConnections, allowConnections, proxyCommand } = flaggedProxy("refuse-proxy-20");

/** A connection to server-a. */
function createConnectionA(name: string, beforeSave?: () => Promise<void>): Promise<void> {
  return createDirectConnection({
    name,
    host: TARGETS.a.host,
    port: TARGETS.a.sshPort,
    credentialName: CREDENTIAL_A,
    beforeSave,
  });
}

/**
 * A connection to server-a that `refuseConnections` can keep from coming back.
 * OpenBSD `nc` outlives a connection the server cut until something is written
 * to it, hence the short keepalive: see `15-resilience.spec.ts`.
 */
function createDroppableConnection(name: string): Promise<void> {
  return createDirectConnection({
    name,
    host: TARGETS.a.host,
    port: TARGETS.a.sshPort,
    credentialName: CREDENTIAL_A,
    proxyCommand: proxyCommand(),
    beforeSave: async () => {
      await reveal(sel.connectionFormKeepalive);
      await fill(sel.connectionFormKeepalive, "2");
    },
  });
}

const sessionIds = () =>
  browser.execute(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="terminal-container"]')].map(
      (el) => el.dataset.sessionId ?? "",
    ),
  );

/** Open a connection in a new tab, and give back its session once the shell is up. */
async function openShell(name: string, prompt = PROMPT_A): Promise<string> {
  await connectToConnection(name);
  await waitForTerminalContains(prompt);
  const ids = await sessionIds();
  expect(ids).toHaveLength(1);
  return ids[0];
}

/** Open a connection beside the shell of the active tab. */
async function splitWith(name: string, how: string = sel.terminalNewSplitRight): Promise<void> {
  await click(sel.terminalNewMenu);
  await click(how);
  await click(sel.connectPickerOption(name));
}

const textOf = (id: string) =>
  browser.execute((session: string) => window.__ssixTerminalText?.(session) ?? "", id);

async function stateOf(id: string) {
  const state = await browser.execute(
    (session: string) => window.__ssixTerminalState?.(session) ?? null,
    id,
  );
  if (!state) throw new Error(`No terminal for session ${id}`);
  return state;
}

async function waitForText(id: string, needle: string, timeout = 30_000): Promise<void> {
  await browser.waitUntil(async () => (await textOf(id)).includes(needle), {
    timeout,
    timeoutMsg: `The terminal never showed ${JSON.stringify(needle)}`,
  });
}

/** The shell of a pane split in beside `first`, once it is up. */
async function secondPane(first: string): Promise<string> {
  await browser.waitUntil(async () => (await sessionIds()).length === 2, {
    timeout: 30_000,
    timeoutMsg: "The split never opened a second terminal",
  });
  const second = (await sessionIds()).find((id) => id !== first);
  if (!second) throw new Error("No second pane");
  await waitForText(second, PROMPT_A);
  return second;
}

async function waitForFocus(id: string): Promise<void> {
  await browser.waitUntil(async () => (await stateOf(id)).focused, {
    timeout: 10_000,
    timeoutMsg: "The terminal did not get the keyboard back",
  });
}

/**
 * Press keys where the keyboard already is, one call per key: within a call
 * keys are held down together. No click first, so a test using this also proves
 * where the keyboard is.
 */
async function press(text: string): Promise<void> {
  for (const key of text) await browser.keys([key]);
}

async function typeIn(id: string, text: string): Promise<void> {
  await click(sel.terminalContainerBySession(id));
  await press(text);
}

const findShortcut = () => browser.keys(["Control", "Shift", "f"]);

/** A tab's cross shows on hover only, so it is clicked from inside the page, as `closeAllTabs` does. */
const clickTabClose = () =>
  browser.execute((target: string) => document.querySelector<HTMLElement>(target)?.click(), sel.terminalTabCloseAny);

async function expectGone(selector: string): Promise<void> {
  await browser.pause(SETTLE_MS);
  expect(await (await browser.$(selector)).isExisting()).toBe(false);
}

const lastTick = (text: string) =>
  Math.max(0, ...[...text.matchAll(/^TICK-(\d+)-/gm)].map((match) => Number(match[1])));

/**
 * Send the mouse to the line of a terminal that reads exactly `line`. Events
 * are dispatched where xterm listens for them, at the pixels of a cell in that
 * line, since its renderer draws to a canvas and leaves no element to aim at.
 * That also lets a test say outright which modifier a click carries.
 */
async function mouseOnLine(
  id: string,
  line: string,
  types: string[],
  init: MouseEventInit = {},
): Promise<void> {
  await browser.execute(
    (session: string, wanted: string, events: string[], options: MouseEventInit) => {
      const screen = document.querySelector(
        `[data-session-id="${session}"] .xterm-screen`,
      ) as HTMLElement;
      const state = window.__ssixTerminalState?.(session);
      const row = (window.__ssixTerminalText?.(session) ?? "").split("\n").indexOf(wanted);
      if (!state || row < 0) throw new Error(`No line ${wanted} in the terminal`);
      const rect = screen.getBoundingClientRect();
      const clientX = rect.left + (1.5 * rect.width) / state.cols;
      const clientY = rect.top + ((row - state.viewportY + 0.5) * rect.height) / state.rows;
      for (const type of events) {
        screen.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, ...options }),
        );
      }
    },
    id,
    line,
    types,
    init,
  );
}

const CLICK = ["mousedown", "mouseup"];

/** Print `text` as an OSC 8 hyperlink to `target`, and wait for it. */
async function printHyperlink(id: string, target: string, text: string): Promise<void> {
  await typeIn(id, `printf '\\033]8;;${target}\\033\\\\${text}\\033]8;;\\033\\\\\\n'\n`);
  await waitForText(id, `\n${text}\n`);
}

async function waitForSearchInputFocus(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (input: string) => document.activeElement === document.querySelector(input),
        sel.terminalSearchInput,
      ),
    { timeout: 10_000, timeoutMsg: "The find bar did not take the keyboard" },
  );
}

/** The shortcut to the find bar, Escape out of it, and the keyboard is back in the terminal. */
async function openFindThenEscape(id: string): Promise<void> {
  await findShortcut();
  await waitForSearchInputFocus();
  await browser.keys(["Escape"]);
  await (await browser.$(sel.terminalSearch)).waitForExist({ reverse: true, timeout: 10_000 });
  await waitForFocus(id);
}

async function waitForSearchStatus(expected: RegExp): Promise<string> {
  const status = await browser.$(sel.terminalSearchStatus);
  let last = "";
  await browser.waitUntil(
    async () => {
      last = await textContentOf(status);
      return expected.test(last);
    },
    { timeout: 10_000, timeoutMsg: `The find bar never said ${expected}; it said "${last}"` },
  );
  return last;
}

/** A paste as the terminal menu's Paste makes one, with this text on the clipboard. */
const pasteInto = (id: string, text: string) =>
  browser.execute(
    (sessionId: string, pasted: string) => {
      window.dispatchEvent(
        new CustomEvent("ssix:terminal-paste", { detail: { text: pasted, sessionId } }),
      );
    },
    id,
    text,
  );

const toggleLabel = async () => textContentOf(await browser.$(sel.broadcastToggle));

async function waitForToggleLabel(expected: string): Promise<void> {
  await browser.waitUntil(async () => (await toggleLabel()).includes(expected), {
    timeout: 10_000,
    timeoutMsg: `The broadcast toggle never said "${expected}"`,
  });
}

async function waitForDrop(): Promise<void> {
  await (await browser.$(sel.reconnectStatus)).waitForExist({ timeout: 30_000 });
}

describe("Terminal UX", () => {
  before(async () => {
    await waitForServers(["a", "b"]);
    await waitForAppReady();
    await createPasswordCredential({
      name: CREDENTIAL_A,
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createPasswordCredential({
      name: CREDENTIAL_B,
      username: TARGETS.b.user,
      password: TARGETS.b.password,
    });
  });

  afterEach(async () => {
    allowConnections();
    await closeAllTabs();
  });

  describe("a terminal that just opened", () => {
    it("takes the keyboard with no click", async () => {
      await createConnectionA("conn-20-fresh");
      const id = await openShell("conn-20-fresh");
      await press("echo FRESH-$((40+2))\n");
      await waitForText(id, "FRESH-42", 10_000);
    });

    it("takes the keyboard in the new pane of a split asked for from the tab bar", async () => {
      await createConnectionA("conn-20-split-from");
      await createConnectionA("conn-20-split-to");
      const first = await openShell("conn-20-split-from");
      await splitWith("conn-20-split-to");
      const second = await secondPane(first);

      await press("echo SPLIT-$((40+2))\n");
      await waitForText(second, "SPLIT-42", 10_000);
      expect(await textOf(first)).not.toContain("SPLIT");
    });

    it("keeps the connect picker open when the pointer moves over the menu that opened it", async () => {
      await createConnectionA("conn-20-pointer");
      await openShell("conn-20-pointer");
      await click(sel.terminalNewMenu);
      const item = await browser.$(sel.terminalNewSplitRight);
      await item.waitForClickable({ timeout: 10_000 });
      const { x, y } = await item.getLocation();
      await item.click();

      const pointer = browser.action("pointer", { parameters: { pointerType: "mouse" } });
      for (let step = 0; step < 8; step++) {
        pointer.move({ x: Math.round(x + 20 + step * 3), y: Math.round(y + 8 + (step % 2) * 12), origin: "viewport" });
      }
      await pointer.perform();
      await browser.pause(800);

      expect(await (await browser.$(sel.connectPickerInput)).isExisting()).toBe(true);
      await browser.keys(["Escape"]);
      await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });
    });

    it("leaves the keyboard with someone typing when a slow connection arrives", async () => {
      await createConnectionA("conn-20-typing");
      await createDirectConnection({
        name: "conn-20-slow",
        host: TARGETS.a.host,
        port: TARGETS.a.sshPort,
        credentialName: CREDENTIAL_A,
        proxyCommand: `sleep 4; exec nc ${TARGETS.a.host} ${TARGETS.a.sshPort}`,
      });
      const first = await openShell("conn-20-typing");
      await splitWith("conn-20-slow");
      await typeIn(first, "echo TYPING-$((40+2))");
      const second = await secondPane(first);

      await press("\n");
      await waitForText(first, "TYPING-42", 10_000);
      expect(await textOf(second)).not.toContain("TYPING");
    });
  });

  describe("the tab bar from the keyboard", () => {
    const names = ["conn-20-arrow-1", "conn-20-arrow-2", "conn-20-arrow-3"];

    before(async () => {
      for (const name of names) await createConnectionA(name);
    });

    /** One tab per connection, in order, each with its shell up. */
    async function openThreeTabs(): Promise<string[]> {
      for (const [index, name] of names.entries()) {
        await navigateTo("connections");
        await connectToConnection(name);
        await browser.waitUntil(async () => (await sessionIds()).length === index + 1, {
          timeout: 30_000,
          timeoutMsg: `The tab for ${name} never opened`,
        });
        await waitForText((await sessionIds())[index], PROMPT_A);
      }
      return sessionIds();
    }

    it("keeps the keyboard on the tabs while the arrow keys move through them", async () => {
      const ids = await openThreeTabs();
      const selected = async (name: string) =>
        (await (await browser.$(sel.terminalTabByName(name))).getAttribute("aria-selected")) === "true";
      const waitForSelected = (name: string) =>
        browser.waitUntil(() => selected(name), {
          timeout: 10_000,
          timeoutMsg: `The arrow key did not select the tab of ${name}`,
        });

      await browser.execute(
        (tab: string) => document.querySelector<HTMLElement>(tab)?.focus(),
        sel.terminalTabByName(names[2]),
      );
      await browser.keys(["ArrowLeft"]);
      await waitForSelected(names[1]);
      // Longer than the moment after which a terminal coming on screen takes the keyboard.
      await browser.pause(SETTLE_MS);
      await browser.keys(["ArrowLeft"]);
      await waitForSelected(names[0]);
      await browser.pause(SETTLE_MS);
      for (const id of ids) expect((await stateOf(id)).focused).toBe(false);

      // Enter hands the keyboard to the terminal of the tab reached.
      await browser.keys(["Enter"]);
      await waitForFocus(ids[0]);
      await press("echo ARROWED-$((40+2))\n");
      await waitForText(ids[0], "ARROWED-42", 10_000);
    });

    it("steps through the tabs with Ctrl+Tab from a terminal, and + opens the picker at once", async () => {
      const ids = await openThreeTabs();
      const selected = async (name: string) =>
        (await (await browser.$(sel.terminalTabByName(name))).getAttribute("aria-selected")) === "true";
      // The last one opened is on screen, its terminal has the keyboard: round the end to the first.
      await waitForFocus(ids[2]);
      await browser.keys(["Control", "Tab"]);
      await browser.waitUntil(() => selected(names[0]), { timeout: 10_000, timeoutMsg: "Ctrl+Tab did not go round to the first tab" });
      await browser.keys(["Control", "Shift", "Tab"]);
      await browser.waitUntil(() => selected(names[2]), { timeout: 10_000, timeoutMsg: "Ctrl+Shift+Tab did not go back" });
      // One press on + is the picker, no menu first: the host opened last comes first.
      await click(sel.terminalNewTab);
      await (await browser.$(sel.connectPickerInput)).waitForDisplayed({ timeout: 10_000 });
      expect(await (await browser.$$(sel.connectPickerRecent))[0].getAttribute("data-name")).toBe(names[2]);
      await browser.keys(["Escape"]);
      await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });
    });

    it("duplicates a tab, and opens a new broadcast group from the keyboard", async () => {
      await openThreeTabs();
      await rightClick(sel.terminalTabByName(names[0]));
      await click(sel.terminalTabDuplicate);
      await browser.waitUntil(async () => (await sessionIds()).length === 4, {
        timeout: 30_000,
        timeoutMsg: "Duplicate tab opened nothing",
      });
      await browser.keys(["Control", "Shift", "b"]);
      await (await browser.$(sel.connectPickerInput)).waitForDisplayed({ timeout: 10_000 });
      await browser.keys(["Escape"]);
      await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });
    });

    it("asks once before closing the other tabs, and closes them all", async () => {
      await openThreeTabs();
      await rightClick(sel.terminalTabByName(names[0]));
      await click(sel.sidebarMenuItem("Close other tabs"));

      const question = await browser.$(sel.confirmClosePane);
      await question.waitForDisplayed({ timeout: 10_000 });
      expect(await textContentOf(question)).toContain("Close 2 tabs?");
      await click(sel.confirmClosePaneConfirm);

      await browser.waitUntil(async () => (await sessionIds()).length === 1, {
        timeout: 10_000,
        timeoutMsg: "The other tabs did not close",
      });
      await expectGone(sel.confirmClosePane);
    });
  });

  describe("a tab split and put back", () => {
    /** Tag a terminal's element. A new terminal in its place would not have the tag. */
    const tagTerminal = (id: string) =>
      browser.execute((session: string) => {
        const element = document.querySelector<HTMLElement>(`[data-session-id="${session}"] .xterm`);
        if (element) element.dataset.tagged = "yes";
      }, id);

    const isTagged = (id: string) =>
      browser.execute(
        (session: string) =>
          document.querySelector<HTMLElement>(`[data-session-id="${session}"] .xterm`)?.dataset.tagged === "yes",
        id,
      );

    /** The terminal's share of its tab, across and down. */
    const shareOfTab = (id: string) =>
      browser.execute((session: string) => {
        const container = document.querySelector(`[data-session-id="${session}"]`);
        const tab = container?.closest('[role="tabpanel"]');
        if (!container || !tab) return { across: 0, down: 0 };
        const inner = container.getBoundingClientRect();
        const outer = tab.getBoundingClientRect();
        return { across: inner.width / outer.width, down: inner.height / outer.height };
      }, id);

    async function waitForShare(id: string, across: number, down: number): Promise<void> {
      await browser.waitUntil(
        async () => {
          const share = await shareOfTab(id);
          return Math.abs(share.across - across) < 0.02 && Math.abs(share.down - down) < 0.02;
        },
        {
          timeout: 10_000,
          timeoutMsg: `The terminal never took ${across} x ${down} of its tab`,
        },
      );
    }

    /** What a program in this terminal asked for, so that a new terminal would not have it. */
    async function askForBracketedPaste(id: string): Promise<void> {
      await typeIn(id, "printf '\\033[?2004h'\n");
      await browser.waitUntil(async () => (await stateOf(id)).bracketedPaste, {
        timeout: 10_000,
        timeoutMsg: "Bracketed paste never turned on",
      });
    }

    async function waitForAltScreen(id: string, on: boolean): Promise<void> {
      await browser.waitUntil(async () => (await stateOf(id)).altScreen === on, {
        timeout: 10_000,
        timeoutMsg: `The alternate screen never went ${on ? "on" : "off"}`,
      });
    }

    /** Back at this size: the question's panel takes width from the tab until it has gone. */
    async function waitForSize(id: string, size: { cols: number; rows: number }): Promise<void> {
      await browser.waitUntil(
        async () => {
          const { cols, rows } = await stateOf(id);
          return cols === size.cols && rows === size.rows;
        },
        { timeout: 10_000, timeoutMsg: "The terminal did not take the whole tab again" },
      );
    }

    /** Close the pane of `second` by its cross, and answer the question about its live shell. */
    async function closePane(second: string): Promise<void> {
      await click(sel.terminalPaneClose(second));
      await clickDialogFooterButton(sel.confirmClosePaneConfirm);
      await browser.waitUntil(async () => (await sessionIds()).length === 1, {
        timeout: 10_000,
        timeoutMsg: "The pane did not close",
      });
    }

    it("gives the keyboard to the terminal that stays once the question is answered", async () => {
      await createConnectionA("conn-20-keys");
      await createConnectionA("conn-20-keys-beside");
      const first = await openShell("conn-20-keys");
      await splitWith("conn-20-keys-beside");
      await closePane(await secondPane(first));

      await browser.waitUntil(
        () =>
          browser.execute(
            (target: string) => !!document.activeElement?.closest(target),
            sel.terminalContainerBySession(first),
          ),
        { timeout: 10_000, timeoutMsg: "The terminal that stayed never got the keyboard" },
      );
      await press("echo KEYS-$((40+2))\n");
      await waitForText(first, "KEYS-42");
    });

    it("keeps a pane at 15% of its tab when the divider is pushed to the edge", async () => {
      await createConnectionA("conn-20-edge");
      await createConnectionA("conn-20-edge-beside");
      const first = await openShell("conn-20-edge");
      await splitWith("conn-20-edge-beside");
      await secondPane(first);
      await waitForShare(first, 0.5, 1);

      await browser.execute(
        (target: string) => document.querySelector<HTMLElement>(target)?.focus(),
        sel.terminalSplitSeparator,
      );
      await browser.keys(["Home"]);
      await waitForShare(first, 0.15, 1);
    });

    it("keeps the terminal that stays, in full, when split to the right and put back", async () => {
      await createConnectionA("conn-20-keep");
      await createConnectionA("conn-20-keep-beside");
      const first = await openShell("conn-20-keep");
      await waitForShare(first, 1, 1);
      await typeIn(first, "echo BEFORE-$((40+2))\n");
      await waitForText(first, "BEFORE-42");
      await askForBracketedPaste(first);
      await tagTerminal(first);
      const alone = await stateOf(first);

      await splitWith("conn-20-keep-beside");
      const second = await secondPane(first);
      await waitForShare(first, 0.5, 1);
      await browser.waitUntil(async () => (await stateOf(first)).cols < alone.cols * 0.6, {
        timeout: 10_000,
        timeoutMsg: "The terminal did not fit its half of the tab",
      });
      const beside = await stateOf(first);
      expect(beside.cols).toBeGreaterThan(alone.cols * 0.4);
      // A split names its panes: the header takes a line or two from each.
      expect(beside.rows).toBeLessThan(alone.rows);
      expect(beside.rows).toBeGreaterThanOrEqual(alone.rows - 2);
      expect(beside.bracketedPaste).toBe(true);
      expect(await isTagged(first)).toBe(true);
      expect(await textOf(first)).toContain("BEFORE-42");

      // A full-screen program stays one when the split closes under it.
      await typeIn(first, "printf '\\033[?1049h'; echo ALT-$((40+2))\n");
      await waitForAltScreen(first, true);
      await waitForText(first, "ALT-42");
      await closePane(second);
      await waitForShare(first, 1, 1);
      await waitForSize(first, alone);
      const back = await stateOf(first);
      expect(back.altScreen).toBe(true);
      expect(back.bracketedPaste).toBe(true);
      expect(await isTagged(first)).toBe(true);
      expect(await textOf(first)).toContain("ALT-42");

      // The server was told, and the scrollback is there behind the program.
      await typeIn(first, "printf '\\033[?1049l'; stty size\n");
      await waitForAltScreen(first, false);
      await waitForText(first, `${alone.rows} ${alone.cols}`);
      expect(await textOf(first)).toContain("BEFORE-42");
    });

    it("keeps it through a split down too", async () => {
      await createConnectionA("conn-20-down");
      await createConnectionA("conn-20-down-below");
      const first = await openShell("conn-20-down");
      await typeIn(first, "echo BEFORE-$((40+2))\n");
      await waitForText(first, "BEFORE-42");
      await askForBracketedPaste(first);
      await tagTerminal(first);
      const alone = await stateOf(first);

      await splitWith("conn-20-down-below", sel.terminalNewSplitDown);
      const second = await secondPane(first);
      await waitForShare(first, 1, 0.5);
      await browser.waitUntil(async () => (await stateOf(first)).rows < alone.rows * 0.6, {
        timeout: 10_000,
        timeoutMsg: "The terminal did not fit its half of the tab",
      });
      expect((await stateOf(first)).cols).toBe(alone.cols);
      expect(await isTagged(first)).toBe(true);

      await closePane(second);
      await waitForShare(first, 1, 1);
      await waitForSize(first, alone);
      const back = await stateOf(first);
      expect(back.bracketedPaste).toBe(true);
      expect(await isTagged(first)).toBe(true);
      expect(await textOf(first)).toContain("BEFORE-42");
    });

    it("gives the keyboard to the pane that stays when a failed one is dismissed", async () => {
      await createConnectionA("conn-20-stays");
      await createDroppableConnection("conn-20-never");
      const first = await openShell("conn-20-stays");
      refuseConnections();
      await splitWith("conn-20-never");

      await click(sel.failedTerminalDismiss);
      await browser.waitUntil(async () => (await sessionIds()).length === 1, {
        timeout: 10_000,
        timeoutMsg: "The failed pane did not close",
      });
      await waitForFocus(first);
      await press("echo STAYS-$((40+2))\n");
      await waitForText(first, "STAYS-42", 10_000);
    });
  });

  describe("off screen", () => {
    it("keeps a terminal as it was across views, taking output but no keys", async () => {
      await createConnectionA("conn-20-views");
      const id = await openShell("conn-20-views");
      await typeIn(id, "echo BEFORE-$((40+2))\n");
      await waitForText(id, "BEFORE-42");
      // A program's terminal mode: a new terminal in its place would not have it.
      await typeIn(id, "printf '\\033[?2004h'\n");
      await browser.waitUntil(async () => (await stateOf(id)).bracketedPaste, {
        timeout: 10_000,
        timeoutMsg: "Bracketed paste never turned on",
      });
      const { cols, rows } = await stateOf(id);

      await typeIn(id, "for i in $(seq 90); do echo TICK-$i-$(stty size | tr ' ' x); sleep 1; done\n");
      await waitForText(id, "TICK-1-");

      await navigateTo("connections");
      const container = await browser.$(sel.terminalContainerBySession(id));
      expect(await container.isExisting()).toBe(true);
      expect(await container.isDisplayed()).toBe(false);
      expect((await stateOf(id)).focused).toBe(false);

      // Output lands while nothing shows it.
      const ticksAtHiding = lastTick(await textOf(id));
      await browser.waitUntil(async () => lastTick(await textOf(id)) >= ticksAtHiding + 2, {
        timeout: 15_000,
        timeoutMsg: "No output reached the terminal off screen",
      });

      // Keys typed elsewhere stay there, in a field or with the focus on nothing.
      await fill(sel.connectionSearchInput, "AWAY-KEYS");
      await click(sel.connectionSearchClear);
      await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
      await press("STRAY-KEYS\n");

      // The keyboard goes back without a click.
      await click(sel.navTerminals);
      await waitForFocus(id);
      await browser.keys(["Control", "c"]);
      await press("echo AFTER-$((40+2))\n");
      await waitForText(id, "AFTER-42");

      const text = await textOf(id);
      expect(text).toContain("BEFORE-42");
      expect(text).not.toContain("AWAY-KEYS");
      expect(text).not.toContain("STRAY-KEYS");
      // The shell was never resized to nothing, nor back and forth.
      const sizes = new Set([...text.matchAll(/^TICK-\d+-(\S+)$/gm)].map((match) => match[1]));
      expect([...sizes]).toEqual([`${rows}x${cols}`]);
      const state = await stateOf(id);
      expect([state.rows, state.cols]).toEqual([rows, cols]);
      expect(state.bracketedPaste).toBe(true);
    });

    it("reconnects off screen, with its status there on return", async () => {
      await createDroppableConnection("conn-20-drop");
      const id = await openShell("conn-20-drop");
      await typeIn(id, "echo BEFORE-DROP-$((40+2))\n");
      await waitForText(id, "BEFORE-DROP-42");

      refuseConnections();
      await typeIn(id, "kill -9 $PPID\n");
      await navigateTo("connections");
      await waitForDrop();
      expect(await (await browser.$(sel.reconnectStatus)).isDisplayed()).toBe(false);
      expect(await (await browser.$(sel.confirmClosePane)).isExisting()).toBe(false);

      await click(sel.navTerminals);
      expect(await (await browser.$(sel.reconnectStatus)).isDisplayed()).toBe(true);

      await navigateTo("connections");
      allowConnections();
      await waitForText(id, RECONNECTED, 40_000);

      await click(sel.navTerminals);
      await (await browser.$(sel.reconnectStatus)).waitForExist({ reverse: true, timeout: 10_000 });
      const text = await textOf(id);
      expect(text.indexOf("BEFORE-DROP-42")).toBeGreaterThan(-1);
      expect(text.indexOf("BEFORE-DROP-42")).toBeLessThan(text.indexOf(RECONNECTED));
      await typeIn(id, "echo AFTER-DROP-$((40+2))\n");
      await waitForText(id, "AFTER-DROP-42");
    });

    it("offers Reconnect and Close in the pane of a shell that ended, and asks nothing", async () => {
      await createConnectionA("conn-20-ended");
      const id = await openShell("conn-20-ended");
      await typeIn(id, "echo OLD-$((40+2)); exit\n");
      await waitForText(id, CLOSED);
      const bar = await browser.$(sel.endedTerminal);
      await bar.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(bar)).toContain("Connection to conn-20-ended closed");
      await expectGone(sel.confirmClosePane);

      // Reconnect: a new shell in the same pane.
      await click(sel.failedTerminalRetry);
      await browser.waitUntil(
        async () => {
          const ids = await sessionIds();
          return ids.length === 1 && ids[0] !== id && !ids[0].startsWith("failed-");
        },
        { timeout: 30_000, timeoutMsg: "The pane never got a new shell" },
      );
      const [again] = await sessionIds();
      await waitForText(again, PROMPT_A);
      await expectGone(sel.endedTerminal);
      await typeIn(again, "echo NEW-$((40+2))\n");
      await waitForText(again, "NEW-42");

      // Close: at once, as nothing is left to end.
      await typeIn(again, "exit\n");
      await (await browser.$(sel.endedTerminal)).waitForExist({ timeout: 15_000 });
      await click(sel.failedTerminalDismiss);
      await browser.waitUntil(async () => (await sessionIds()).length === 0, {
        timeout: 10_000,
        timeoutMsg: "The pane did not close",
      });
      await expectGone(sel.confirmClosePane);
    });

    it("moves between the buttons of the close question with the arrow keys", async () => {
      await createConnectionA("conn-20-arrows");
      await openShell("conn-20-arrows");
      await clickTabClose();
      const hasKeyboard = (selector: string) =>
        browser.waitUntil(
          () => browser.execute((s: string) => document.activeElement === document.querySelector(s), selector),
          { timeout: 10_000, timeoutMsg: `${selector} never got the keyboard` },
        );
      await hasKeyboard(sel.confirmClosePaneCancel);
      await browser.keys(["ArrowRight"]);
      await hasKeyboard(sel.confirmClosePaneConfirm);
      await browser.keys(["ArrowLeft"]);
      await hasKeyboard(sel.confirmClosePaneCancel);
      await browser.keys(["ArrowRight"]);
      await hasKeyboard(sel.confirmClosePaneConfirm);
      await browser.keys(["Enter"]);
      await browser.waitUntil(async () => (await sessionIds()).length === 0, {
        timeout: 10_000,
        timeoutMsg: "Enter on the button the arrows reached did not close the terminal",
      });
    });

    it("keeps a split whose shells both ended off screen, a bar in each pane, and closes its tab unasked", async () => {
      await createConnectionA("conn-20-ended-one");
      await createConnectionA("conn-20-ended-two");
      const first = await openShell("conn-20-ended-one");
      await splitWith("conn-20-ended-two");
      const second = await secondPane(first);
      await typeIn(first, "exec sh -c 'sleep 10'\n");
      await typeIn(second, "exec sh -c 'sleep 10'\n");
      await navigateTo("connections");

      await waitForText(first, CLOSED);
      await waitForText(second, CLOSED);

      await click(sel.navTerminals);
      await browser.waitUntil(async () => (await browser.$$(sel.endedTerminal).length) === 2, {
        timeout: 10_000,
        timeoutMsg: "Each pane should say that its shell ended",
      });
      await expectGone(sel.confirmClosePane);
      expect(await sessionIds()).toEqual([first, second]);

      await clickTabClose();
      await browser.waitUntil(async () => (await sessionIds()).length === 0, {
        timeout: 10_000,
        timeoutMsg: "The tab did not close",
      });
      await expectGone(sel.confirmClosePane);
    });
  });

  describe("find", () => {
    it("finds in the terminal's scrollback, and hands the keyboard back", async () => {
      await createConnectionA("conn-20-find");
      const id = await openShell("conn-20-find");
      await typeIn(id, "for i in 1 2 3; do echo NEEDLE-$((40+i)); done\n");
      await waitForText(id, "NEEDLE-43");

      await findShortcut();
      await waitForSearchInputFocus();
      await press("NEEDLE-4");

      const first = await waitForSearchStatus(/^\d of 3$/);
      await browser.keys(["Enter"]);
      const second = await waitForSearchStatus(new RegExp(`^(?!${first}$)\\d of 3$`));
      await browser.keys(["Shift", "Enter"]);
      await waitForSearchStatus(new RegExp(`^${first}$`));
      await click(sel.terminalSearchNext);
      await waitForSearchStatus(new RegExp(`^${second}$`));
      await click(sel.terminalSearchPrevious);
      await waitForSearchStatus(new RegExp(`^${first}$`));

      await fill(sel.terminalSearchInput, "NO-SUCH-TEXT");
      await waitForSearchStatus(/^No matches$/);
      expect(await (await browser.$(sel.terminalSearchNext)).isEnabled()).toBe(false);

      // Asking again brings the keyboard back to a bar already open.
      await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
      await openFindThenEscape(id);
      await press("echo BACK-$((40+2))\n");
      await waitForText(id, "BACK-42");
    });

    it("keeps its shortcut from the program in the terminal, and leaves Ctrl+F to it", async () => {
      await createConnectionA("conn-20-find-key");
      const id = await openShell("conn-20-find-key");
      await typeIn(id, "cat -v\n");

      await openFindThenEscape(id);

      await press("MARK\n");
      await waitForText(id, "MARK\nMARK");
      expect(await textOf(id)).not.toContain("^F");
      expect(await textOf(id)).not.toContain("^[");

      await browser.keys(["Control", "f"]);
      await press("\n");
      await waitForText(id, "^F");
      await expectGone(sel.terminalSearch);
      await browser.keys(["Control", "d"]);
    });

    it("acts only on a terminal the user can see", async () => {
      await createConnectionA("conn-20-find-hidden");
      await openShell("conn-20-find-hidden");

      await findShortcut();
      await (await browser.$(sel.terminalSearch)).waitForExist({ timeout: 10_000 });
      await navigateTo("connections");
      await (await browser.$(sel.terminalSearch)).waitForExist({ reverse: true, timeout: 10_000 });

      await findShortcut();
      await expectGone(sel.terminalSearch);
      await click(sel.navTerminals);
      await expectGone(sel.terminalSearch);
    });
  });

  describe("copy and paste", () => {
    /** Run `sleep`, with text selected and the keyboard in the terminal. */
    async function sleepWithSelection(id: string): Promise<void> {
      await typeIn(id, "echo SELECT-ME\n");
      await waitForText(id, "\nSELECT-ME\n");
      await typeIn(id, "sleep 300\n");
      await mouseOnLine(id, "SELECT-ME", CLICK, { detail: 2 });
      await browser.waitUntil(async () => (await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "No text was selected",
      });
    }

    it("runs nothing of a paste holding the marker that ends it", async () => {
      await createConnectionA("conn-20-paste-end");
      const id = await openShell("conn-20-paste-end");
      // Unlike the server's ash, bash honours the markers, so it can be broken out of.
      await typeIn(id, "exec bash --norc --noprofile\n");
      await browser.waitUntil(async () => (await stateOf(id)).bracketedPaste, {
        timeout: 10_000,
        timeoutMsg: "bash never asked for bracketed paste",
      });

      await pasteInto(id, "echo FIRST-$((40+2))\x1b[201~\necho SECOND-$((40+2))\n");
      await waitForText(id, "echo SECOND-$((40+2))");
      await browser.pause(SETTLE_MS);
      const pasted = await textOf(id);
      expect(pasted).not.toContain("FIRST-42");
      expect(pasted).not.toContain("SECOND-42");

      // The text waited at the prompt: several lines still paste, and Enter runs them.
      await press("\n");
      await waitForText(id, "SECOND-42");
    });

    it("interrupts a program on Ctrl+C with text selected", async () => {
      await createConnectionA("conn-20-interrupt");
      const id = await openShell("conn-20-interrupt");
      await sleepWithSelection(id);

      await browser.keys(["Control", "c"]);
      await press("echo AFTER-$((40+2))\n");
      await waitForText(id, "AFTER-42", 10_000);
    });

    it("copies on Ctrl+Shift+C, which clears the selection and leaves the program running", async () => {
      await createConnectionA("conn-20-copy");
      const id = await openShell("conn-20-copy");
      await sleepWithSelection(id);

      await browser.keys(["Control", "Shift", "c"]);
      await browser.waitUntil(async () => !(await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "The selection stayed after the copy",
      });
      await press("echo AFTER-$((40+2))\n");
      await browser.pause(SETTLE_MS);
      expect(await textOf(id)).not.toContain("AFTER-42");
    });

    it("selects all on Ctrl+Shift+A and from the tab's menu, and saves the output", async () => {
      await createConnectionA("conn-20-output");
      const id = await openShell("conn-20-output");
      await typeIn(id, "echo SAVE-ME-$((40+2))\n");
      await waitForText(id, "SAVE-ME-42");
      // Half a command on the line: a Ctrl+A reaching the shell would move its
      // cursor to the start, and the rest typed below would land before it.
      await press("echo KEYS-");

      await browser.keys(["Control", "Shift", "a"]);
      await browser.waitUntil(async () => (await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "Ctrl+Shift+A selected nothing",
      });
      // The copy key takes it, as any selection, and neither key reached the shell.
      await browser.keys(["Control", "Shift", "c"]);
      await browser.waitUntil(async () => !(await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "The selection stayed after the copy",
      });
      await press("$((40+2))\n");
      await waitForText(id, "\nKEYS-42");

      await rightClick(sel.terminalTabByName("conn-20-output"));
      await click(sel.terminalTabSelectAll);
      await browser.waitUntil(async () => (await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "Select all in the tab's menu selected nothing",
      });
      await browser.waitUntil(async () => (await stateOf(id)).focused, {
        timeout: 10_000,
        timeoutMsg: "The terminal did not get the keyboard back after Select all",
      });

      // Save output… opens the system's save dialog, which WebDriver cannot reach:
      // the item is there, and the command it ends with writes what it is given.
      await rightClick(sel.terminalTabByName("conn-20-output"));
      await (await browser.$(sel.terminalTabSaveOutput)).waitForExist({ timeout: 10_000 });
      await browser.keys(["Escape"]);
      const folder = mkdtempSync(join(tmpdir(), "ssix-e2e-output-"));
      const path = join(folder, "conn-20-output.txt");
      const failed = await browser.execute(async (file: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const invoke = (window as any).__TAURI_INTERNALS__.invoke;
        try {
          await invoke("save_terminal_output", { path: file, text: "SAVE-ME-42\n" });
          return null;
        } catch (err) {
          return String(err);
        }
      }, path);
      expect(failed).toBeNull();
      expect(readFileSync(path, "utf8")).toBe("SAVE-ME-42\n");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      rmSync(folder, { recursive: true, force: true });
    });

    it("copies and pastes from a right-click in the terminal, with the real clipboard", async () => {
      await createConnectionA("conn-20-menu");
      const id = await openShell("conn-20-menu");
      await typeIn(id, "echo MENU-$((40+2))\n");
      // The prompt back: until then the last command is still running, and nothing is copied.
      await browser.waitUntil(async () => /\nMENU-42\n.*[$#]\s*$/.test(await textOf(id)), {
        timeout: 30_000,
        timeoutMsg: "The prompt never came back after the echo",
      });
      // The app counts the command as ended once the prompt has stayed still a moment.
      await browser.waitUntil(async () => (await stateOf(id)).lastCommand === "known", {
        timeout: 10_000,
        timeoutMsg: "The app never counted the echo as ended",
      });

      // Nothing selected: no Copy; the rest is there.
      await rightClick(sel.terminalScreenOf(id));
      await (await browser.$(sel.terminalMenuPaste)).waitForExist({ timeout: 10_000 });
      expect(await (await browser.$(sel.terminalMenuCopy)).isExisting()).toBe(false);
      for (const item of [sel.terminalMenuSelectAll, sel.terminalMenuCopyCommand, sel.terminalMenuSaveOutput]) {
        expect(await (await browser.$(item)).isExisting()).toBe(true);
      }
      await click(sel.terminalMenuCopyOutput);
      // The last toast seen goes in the failure, so it names its cause.
      let lastToast = "";
      await browser
        .waitUntil(
          async () => {
            const toast = await browser.$(sel.appToast);
            // A toast can go between the two reads: keep the one seen before.
            if (await toast.isExisting()) lastToast = await textContentOf(toast).catch(() => lastToast);
            return lastToast.includes("echo MENU-");
          },
          { timeout: 10_000 },
        )
        .catch(async () => {
          // WebKitGTK may refuse a clipboard write it does not count as the user's: say whether the window had focus.
          const focused = await browser.execute(() => document.hasFocus());
          throw new Error(
            `no toast said what was copied; the last toast: ${JSON.stringify(lastToast)}; window focused: ${focused}`,
          );
        });

      // A click is the user's: WebKitGTK lets the page read the clipboard on it.
      await press("printf 'PASTED:%s\\n' ");
      await rightClick(sel.terminalScreenOf(id));
      await click(sel.terminalMenuPaste);
      await waitForText(id, "printf 'PASTED:%s\\n' MENU-42");
      await press("\n");
      await waitForText(id, "\nPASTED:MENU-42");

      await rightClick(sel.terminalScreenOf(id));
      await click(sel.terminalMenuSelectAll);
      await browser.waitUntil(async () => (await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "Select all in the terminal's menu selected nothing",
      });
      await rightClick(sel.terminalScreenOf(id));
      await click(sel.terminalMenuCopy);
      await browser.waitUntil(async () => !(await stateOf(id)).hasSelection, {
        timeout: 10_000,
        timeoutMsg: "The selection stayed after Copy",
      });
    });

    it("leaves Ctrl+V to the program", async () => {
      await createConnectionA("conn-20-ctrl-v");
      const id = await openShell("conn-20-ctrl-v");
      // Out of canonical mode, or the terminal driver takes it as "next literal".
      await typeIn(id, "stty -icanon; cat -v\n");
      await browser.pause(SETTLE_MS);

      await browser.keys(["Control", "v"]);
      await waitForText(id, "^V", 10_000);
    });
  });

  describe("links", () => {
    it("shows the real target of a hyperlink and asks before opening it", async () => {
      await createConnectionA("conn-20-osc8");
      const id = await openShell("conn-20-osc8");
      await printHyperlink(id, "https://real-target.example/path", "SAFE-LOOKING-TEXT");

      await mouseOnLine(id, "SAFE-LOOKING-TEXT", ["mousemove"]);
      const hint = await browser.$(sel.terminalLinkHint);
      await hint.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(hint)).toContain("https://real-target.example/path");

      // A click alone does nothing.
      await mouseOnLine(id, "SAFE-LOOKING-TEXT", CLICK);
      await expectGone(sel.terminalLinkConfirm);

      await mouseOnLine(id, "SAFE-LOOKING-TEXT", CLICK, { ctrlKey: true });
      const confirm = await browser.$(sel.terminalLinkConfirm);
      await confirm.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(await browser.$(sel.terminalLinkConfirmHost))).toBe(
        "real-target.example",
      );
      expect(await textContentOf(await browser.$(sel.terminalLinkConfirmUrl))).toBe(
        "https://real-target.example/path",
      );
      await clickDialogFooterButton(sel.terminalLinkConfirmCancel);
      await confirm.waitForExist({ reverse: true, timeout: 10_000 });

      await mouseOnLine(id, "SAFE-LOOKING-TEXT", ["mouseleave"]);
      await hint.waitForExist({ reverse: true, timeout: 10_000 });
    });

    it("offers nothing for a hyperlink to anything but http or https", async () => {
      await createConnectionA("conn-20-file-link");
      const id = await openShell("conn-20-file-link");
      await printHyperlink(id, "file:///etc/passwd", "FILE-LINK-TEXT");

      await mouseOnLine(id, "FILE-LINK-TEXT", ["mousemove"]);
      await expectGone(sel.terminalLinkHint);
      await mouseOnLine(id, "FILE-LINK-TEXT", CLICK, { ctrlKey: true });
      await expectGone(sel.terminalLinkConfirm);
    });

    it("finds a URL in the text, and asks when its user name reads like a host", async () => {
      await createConnectionA("conn-20-url");
      const id = await openShell("conn-20-url");
      const url = "https://bank.example@evil.example/login";
      await typeIn(id, `echo ${url}\n`);
      await waitForText(id, `\n${url}\n`);

      await mouseOnLine(id, url, ["mousemove"]);
      const hint = await browser.$(sel.terminalLinkHint);
      await hint.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(hint)).toContain(url);

      await mouseOnLine(id, url, CLICK);
      await expectGone(sel.terminalLinkConfirm);

      await mouseOnLine(id, url, CLICK, { ctrlKey: true });
      await (await browser.$(sel.terminalLinkConfirm)).waitForExist({ timeout: 10_000 });
      expect(await textContentOf(await browser.$(sel.terminalLinkConfirmHost))).toBe("evil.example");
      await clickDialogFooterButton(sel.terminalLinkConfirmCancel);
    });
  });

  describe("broadcast input", () => {
    const toggle = () => click(sel.broadcastToggle);

    /** Two panes in one tab: `a` on server-a, which can be dropped, `b` on server-b. */
    async function openSplit(suffix: string): Promise<[string, string]> {
      await createDroppableConnection(`conn-20-cast-a-${suffix}`);
      await createDirectConnection({
        name: `conn-20-cast-b-${suffix}`,
        host: TARGETS.b.host,
        port: TARGETS.b.sshPort,
        credentialName: CREDENTIAL_B,
      });
      await openShell(`conn-20-cast-a-${suffix}`);
      await splitWith(`conn-20-cast-b-${suffix}`);
      await waitForTerminalContains(PROMPT_B);
      const ids = await sessionIds();
      expect(ids).toHaveLength(2);
      return [ids[0], ids[1]];
    }

    /** Lose pane `a`'s connection for good, leaving broadcast as it was. */
    async function dropPane(a: string): Promise<void> {
      refuseConnections();
      await toggle();
      await typeIn(a, "kill -9 $PPID\n");
      await waitForDrop();
      await toggle();
    }

    it("is off by default, and on sends what is typed in either pane to both", async () => {
      const [a, b] = await openSplit("both");

      /** Run a command in pane `from`, and see it answer there and in `to`, or only there. */
      async function echoFrom(from: string, tag: string, to: string, reachesTo: boolean) {
        await typeIn(from, `echo ${tag}-$((40+2))\n`);
        await waitForText(from, `${tag}-42`);
        if (reachesTo) {
          await waitForText(to, `${tag}-42`);
        } else {
          await browser.pause(SETTLE_MS);
          expect(await textOf(to)).not.toContain(`${tag}-`);
        }
      }
      const toggleState = async (pressed: string, indicator: boolean) => {
        expect(await (await browser.$(sel.broadcastToggle)).getAttribute("aria-pressed")).toBe(pressed);
        expect(await (await browser.$(sel.broadcastIndicator)).isDisplayed()).toBe(indicator);
      };

      await toggleState("false", false);
      await echoFrom(a, "SOLO", b, false);

      await toggle();
      await toggleState("true", true);
      await waitForToggleLabel("Typing in 2 of 2 panes");
      await echoFrom(a, "FROM-A", b, true);
      await echoFrom(b, "FROM-B", a, true);

      await toggle();
      await waitForToggleLabel("Broadcast");
      await toggleState("false", false);
      await echoFrom(a, "SOLO-AGAIN", b, false);
    });

    it("runs nothing of a paste in a pane that has not asked for bracketed paste", async () => {
      const [a, b] = await openSplit("paste");
      // Only `a` asks for it, and only `cat` reads there: nothing can run in `a`.
      await typeIn(a, "printf '\\033[?2004h'\n");
      await browser.waitUntil(async () => (await stateOf(a)).bracketedPaste, {
        timeout: 10_000,
        timeoutMsg: "Bracketed paste never turned on",
      });
      await typeIn(a, "cat\n");
      await toggle();
      const pasteInA = (text: string) => pasteInto(a, text);

      await pasteInA("echo FIRST-$((40+2))\necho SECOND-$((40+2))");
      await waitForText(a, "SECOND");
      const skipped = await browser.$(sel.broadcastSkipped);
      await browser.waitUntil(
        async () => (await textContentOf(skipped)).includes("conn-20-cast-b-paste"),
        { timeout: 10_000, timeoutMsg: "Nothing said the paste did not reach the other pane" },
      );
      await browser.pause(SETTLE_MS);
      expect(await textOf(b)).not.toContain("FIRST");

      // One line goes as text, with no markers, and waits for Enter.
      await pasteInA("echo ALONE-$((40+2))");
      await waitForText(b, "echo ALONE-$((40+2))");
      await browser.pause(SETTLE_MS);
      expect(await textOf(b)).not.toContain("ALONE-42");
      expect(await textOf(b)).not.toContain("200~");
      expect(await textContentOf(skipped)).toBe("");

      await typeIn(b, "\n");
      await waitForText(b, "ALONE-42");
    });

    it("does not mirror what describes one pane, such as a focus report", async () => {
      const [a, b] = await openSplit("focus");

      // `a` reports focus changes; `cat -v` in `b` would show one that arrived.
      await typeIn(a, "printf '\\033[?1004h'\n");
      await typeIn(b, "cat -v\n");

      await toggle();
      await typeIn(a, "MARK\n");
      await waitForText(b, "MARK\nMARK");
      await typeIn(b, "\n");
      const text = await textOf(b);
      expect(text).not.toContain("^[[I");
      expect(text).not.toContain("^[[O");
    });

    it("sends nothing to a pane that lost its connection, even after it returns", async () => {
      const [a, b] = await openSplit("drop");
      await toggle();
      await dropPane(a);
      await waitForToggleLabel("Typing in 1 of 2 panes");

      await typeIn(b, "echo WHILE-DROPPED-$((40+2))\n");
      await waitForText(b, "WHILE-DROPPED-42");

      allowConnections();
      await waitForText(a, RECONNECTED, 40_000);
      await (await browser.$(sel.reconnectStatus)).waitForExist({ reverse: true, timeout: 10_000 });
      await waitForToggleLabel("Typing in 2 of 2 panes");

      await typeIn(b, "echo RETURNED-$((40+2))\n");
      await waitForText(a, "RETURNED-42");
      expect(await textOf(a)).not.toContain("WHILE-DROPPED-");
    });

    it("goes off when closing a pane leaves one", async () => {
      const [a] = await openSplit("close");
      await toggle();
      await dropPane(a);

      // A pane offers to close only once it has stopped trying to reconnect.
      await click(sel.reconnectCancelButton);
      await (await browser.$(sel.reconnectStatusPhase("stopped"))).waitForExist({ timeout: 10_000 });
      await click(sel.failedTerminalDismiss);
      await browser.waitUntil(
        async () => {
          const confirm = await browser.$(sel.confirmClosePane);
          if (await confirm.isExisting()) await clickDialogFooterButton(sel.confirmClosePaneConfirm);
          return (await sessionIds()).length === 1;
        },
        { timeout: 10_000, timeoutMsg: "The pane did not close" },
      );

      // One pane left: the toggle is greyed out, and broadcast is off.
      await (await browser.$(sel.broadcastToggle)).waitForEnabled({ reverse: true, timeout: 10_000 });
      await expectGone(sel.broadcastIndicator);
    });
  });

  describe("the snippet palette beside a pane that lost its connection", () => {
    async function closePalette(): Promise<void> {
      await browser.keys(["Escape"]);
      await (await browser.$(sel.snippetPalette)).waitForExist({ reverse: true, timeout: 10_000 });
    }

    it("says why when no pane can take text", async () => {
      await createDroppableConnection("conn-20-paste-lost");
      const id = await openShell("conn-20-paste-lost");
      refuseConnections();
      await typeIn(id, "kill -9 $PPID\n");
      await waitForDrop();

      await pressPaletteShortcut();
      expect(await textContentOf(await browser.$(sel.snippetPaletteError))).toContain(
        "lost its connection",
      );
      await closePalette();
    });

    it("targets the healthy pane, though the other one had the keyboard", async () => {
      await createDroppableConnection("conn-20-paste-dropped");
      await createConnectionA("conn-20-paste-healthy");
      const first = await openShell("conn-20-paste-dropped");
      await splitWith("conn-20-paste-healthy");
      await secondPane(first);
      refuseConnections();
      await typeIn(first, "kill -9 $PPID\n");
      await waitForDrop();

      await pressPaletteShortcut();
      expect(await textContentOf(await browser.$(sel.snippetPaletteTarget))).toContain(
        "conn-20-paste-healthy",
      );
      expect(await (await browser.$(sel.snippetPaletteError)).isExisting()).toBe(false);
      await closePalette();
    });
  });

  describe("a connection's look", () => {
    it("takes the connection's font and colours, and follows an edit", async () => {
      await createConnectionA("conn-20-look", async () => {
        await reveal(sel.connectionFormColorScheme);
        await pickOption(sel.connectionFormColorScheme, "Dracula");
        await pickOption(sel.connectionFormFontSize, "18px");
      });
      const id = await openShell("conn-20-look");
      const opened = await stateOf(id);
      expect(opened.background).toBe("#282a36");
      expect(opened.fontSize).toBe(18);

      await openConnectionEditor("conn-20-look");
      await reveal(sel.connectionFormColorScheme);
      expect(await textContentOf(await browser.$(sel.connectionFormColorScheme))).toContain("Dracula");
      await pickOption(sel.connectionFormColorScheme, "Nord");
      await pickOption(sel.connectionFormFontSize, "12px");
      await saveConnectionForm();

      // Off screen, colours change at once and the font waits to be measured.
      await browser.waitUntil(async () => (await stateOf(id)).background === "#2e3440", {
        timeout: 10_000,
        timeoutMsg: "The saved scheme did not reach the open terminal",
      });
      expect((await stateOf(id)).fontSize).toBe(18);
      expect((await stateOf(id)).cols).toBe(opened.cols);

      await click(sel.navTerminals);
      await browser.waitUntil(async () => (await stateOf(id)).fontSize === 12, {
        timeout: 10_000,
        timeoutMsg: "The saved font did not reach the terminal when it came back",
      });
      // Smaller letters fit more of them, and the shell is told.
      await browser.waitUntil(async () => (await stateOf(id)).cols > opened.cols, {
        timeout: 10_000,
        timeoutMsg: "The terminal did not refit to its new font",
      });
      const { cols, rows } = await stateOf(id);
      await typeIn(id, "echo SIZE=$(stty size | tr ' ' x)\n");
      await waitForText(id, `SIZE=${rows}x${cols}`);
    });

    it("follows the terminal's look in Settings where the connection has none", async () => {
      await createConnectionA("conn-20-settings-look", async () => {
        await reveal(sel.connectionFormFontSize);
        await pickOption(sel.connectionFormFontSize, "12px");
      });
      const id = await openShell("conn-20-settings-look");
      const look = async (scheme: string, size: string) => {
        await navigateTo("settings");
        await openSettingsTab("terminal");
        await pickOption(sel.settingsTerminalColorScheme, scheme);
        await pickOption(sel.settingsTerminalFontSize, size);
      };
      try {
        await look("Dracula", "18px");
        const preview = await browser.$(sel.settingsTerminalPreview);
        expect((await preview.getCSSProperty("background-color")).parsed.hex).toBe("#282a36");
        // The open terminal takes the colours at once, and keeps its connection's own size.
        await browser.waitUntil(async () => (await stateOf(id)).background === "#282a36", {
          timeout: 10_000,
          timeoutMsg: "The scheme of Settings did not reach the open terminal",
        });
        await click(sel.navTerminals);
        expect((await stateOf(id)).fontSize).toBe(12);
      } finally {
        await look("Follow the app theme", "Same as the app");
      }
      await browser.waitUntil(async () => APP_BACKGROUNDS.includes((await stateOf(id)).background ?? ""), {
        timeout: 10_000,
        timeoutMsg: "The terminal kept the cleared scheme of Settings",
      });
    });

    it("goes back to the app's colours when the scheme is cleared", async () => {
      await createConnectionA("conn-20-clear", async () => {
        await reveal(sel.connectionFormColorScheme);
        await pickOption(sel.connectionFormColorScheme, "Nord");
      });
      const id = await openShell("conn-20-clear");
      expect((await stateOf(id)).background).toBe("#2e3440");

      await openConnectionEditor("conn-20-clear");
      await reveal(sel.connectionFormColorScheme);
      await pickOption(sel.connectionFormColorScheme, "Use app setting");
      await saveConnectionForm();

      await browser.waitUntil(
        async () => APP_BACKGROUNDS.includes((await stateOf(id)).background ?? ""),
        { timeout: 10_000, timeoutMsg: "The terminal kept the cleared scheme" },
      );
    });

    it("opens a terminal with a stored scheme it does not know, and refuses only to save it", async () => {
      const name = "conn-20-retired";
      await createConnectionA(name);

      // As left by a build that had this palette.
      const dataFile = join(dataDir(), "data.json");
      const stored = () =>
        JSON.parse(readFileSync(dataFile, "utf8")) as {
          connections: { name: string; color_scheme?: string }[];
        };
      const data = stored();
      const connection = data.connections.find((candidate) => candidate.name === name);
      if (!connection) throw new Error(`${name} is not in data.json`);
      connection.color_scheme = "retired-palette";
      writeFileSync(dataFile, JSON.stringify(data, null, 2));
      await browser.refresh();
      await waitForAppReady();

      const id = await openShell(name);
      expect(APP_BACKGROUNDS).toContain((await stateOf(id)).background);

      await openConnectionEditor(name);
      const fieldError = await browser.$(sel.connectionFormColorSchemeError);
      await fieldError.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(fieldError)).toContain("no longer available");

      await clickDialogFooterButton(sel.connectionFormSubmit);
      const formError = await browser.$(sel.connectionFormError);
      await formError.waitForExist({ timeout: 10_000 });
      expect(await textContentOf(formError)).toContain("Unknown color scheme");
      expect(await (await browser.$(sel.connectionForm)).isExisting()).toBe(true);

      await reveal(sel.connectionFormColorScheme);
      await pickOption(sel.connectionFormColorScheme, "Dracula");
      await saveConnectionForm();
      expect(stored().connections.find((candidate) => candidate.name === name)?.color_scheme).toBe(
        "dracula",
      );
    });
  });
});
