/**
 * Spec 22: the sidebar's order, and the screenshot shortcut.
 *
 * The default order, then every way to change it: the menu by mouse and by
 * keyboard, and a long press and drag. Everything that moves is read back from
 * `data.json` as well as from the screen. A press too short to count is timing a
 * WebDriver chain cannot promise, so only the unit tests cover it.
 *
 * This is the one spec that changes the order, and every test leaves it at the
 * default, so a failure here does not spread.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  navigateTo,
  openConnectionEditor,
  openCredentialEditor,
  openRunPanel,
  openSettingsTab,
  reveal,
  rightClick,
  textContentOf,
  waitForGone,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { brokenButtonRows } from "../helpers/layout.js";
import { sel } from "../helpers/selectors.js";

const DEFAULT_TOP = ["nav-connections", "nav-files", "nav-forwards"];
const DEFAULT_BOTTOM = ["nav-snippets", "nav-credentials", "nav-logs", "nav-git-sync"];
/** Comfortably past the sidebar's hold before a press can drag. */
const HOLD_PAUSE_MS = 700;

const mouse = () =>
  browser.action("pointer", { id: "sidebar-mouse", parameters: { pointerType: "mouse" } });

async function shown(group: "top" | "bottom"): Promise<string[]> {
  return browser.execute(
    (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(`${selector} button`)].map(
        (button) => button.dataset.testid ?? "",
      ),
    sel.sidebarGroup(group),
  );
}

async function waitForShown(top: string[], bottom: string[]): Promise<void> {
  const want = JSON.stringify([top, bottom]);
  await browser.waitUntil(
    async () => JSON.stringify([await shown("top"), await shown("bottom")]) === want,
    {
      timeout: 10_000,
      timeoutMsg: `The sidebar never showed ${want}; it shows ${JSON.stringify([
        await shown("top"),
        await shown("bottom"),
      ])}`,
    },
  );
}

function stored(): { top: string[]; bottom: string[] } {
  const dir = currentTestDataDir();
  if (!dir) throw new Error("No test data dir");
  const { settings } = JSON.parse(readFileSync(join(dir, "data.json"), "utf8"));
  return { top: settings.sidebar_top, bottom: settings.sidebar_bottom };
}

/** As stored, so without the `nav-` of the test ids and with `git_sync` as itself. */
const idsOf = (testIds: string[]) =>
  testIds.map((testId) => testId.replace("nav-", "").replace("-", "_"));

function storedHidden(): string[] {
  const dir = currentTestDataDir();
  if (!dir) throw new Error("No test data dir");
  return JSON.parse(readFileSync(join(dir, "data.json"), "utf8")).settings.sidebar_hidden ?? [];
}

async function waitForStored(top: string[], bottom: string[]): Promise<void> {
  const want = JSON.stringify({ top, bottom });
  await browser.waitUntil(() => JSON.stringify(stored()) === want, {
    timeout: 10_000,
    timeoutMsg: `data.json never held ${want}; it holds ${JSON.stringify(stored())}`,
  });
}

async function chooseFromMenu(button: string, item: string): Promise<void> {
  await rightClick(`[data-testid="${button}"]`);
  await click(sel.sidebarMenuItem(item));
  await waitForGone(sel.contextMenu);
}

async function resetOrder(): Promise<void> {
  await chooseFromMenu("nav-connections", "Reset order");
  await waitForShown(DEFAULT_TOP, DEFAULT_BOTTOM);
  await waitForStored([], []);
}

async function centreOf(testId: string): Promise<{ x: number; y: number }> {
  const box = await browser.execute((id: string) => {
    const rect = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, testId);
  return { x: Math.round(box.x), y: Math.round(box.y) };
}

async function viewShowing(): Promise<string> {
  return browser.execute(
    () => document.querySelector<HTMLElement>('[aria-current="page"]')?.dataset.testid ?? "",
  );
}

describe("Sidebar order", () => {
  before(async () => {
    await waitForAppReady();
    await navigateTo("connections");
  });

  it("starts with daily views on top and occasional ones at the bottom", async () => {
    await waitForShown(DEFAULT_TOP, DEFAULT_BOTTOM);
    expect(await (await browser.$(sel.navSettings)).isExisting()).toBe(true);
    expect(await shown("top")).not.toContain("nav-settings");
    expect(await shown("bottom")).not.toContain("nav-settings");
    // Settings closes the column; Terminals opens it, greyed out with nothing open.
    const order = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>('nav[aria-label="Primary"] button[data-testid^="nav-"]')].map(
        (button) => button.dataset.testid ?? "",
      ),
    );
    expect(order[0]).toBe("nav-terminals");
    expect(order[order.length - 1]).toBe("nav-settings");
  });

  it("moves a button inside a group from its menu, and saves it", async () => {
    await chooseFromMenu("nav-files", "Move up");
    const top = ["nav-files", "nav-connections", "nav-forwards"];
    await waitForShown(top, DEFAULT_BOTTOM);
    await waitForStored(idsOf(top), idsOf(DEFAULT_BOTTOM));

    // The first button has nowhere higher to go.
    await rightClick('[data-testid="nav-files"]');
    await (await browser.$(sel.sidebarMenuItem("Move down"))).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.sidebarMenuItem("Move up"))).isExisting()).toBe(false);
    await browser.keys(["Escape"]);
    await waitForGone(sel.contextMenu);

    await resetOrder();
  });

  it("moves a button between groups from its menu", async () => {
    await chooseFromMenu("nav-forwards", "Move down");
    await waitForShown(DEFAULT_TOP.slice(0, -1), ["nav-forwards", ...DEFAULT_BOTTOM]);
    await chooseFromMenu("nav-forwards", "Move up");
    await waitForShown(DEFAULT_TOP, DEFAULT_BOTTOM);
    // Back at the default, so nothing is left stored to hold back a later default.
    await waitForStored([], []);
  });

  it("does the same from the keyboard, and keeps focus on the moved button", async () => {
    await browser.execute(
      () => document.querySelector<HTMLElement>('[data-testid="nav-forwards"]')?.focus(),
    );
    await browser.keys(["Shift", "F10"]);
    await (await browser.$(sel.contextMenu)).waitForExist({ timeout: 10_000 });
    await browser.keys(["ArrowDown"]);
    await browser.keys(["Enter"]);
    await waitForShown(DEFAULT_TOP.slice(0, -1), ["nav-forwards", ...DEFAULT_BOTTOM]);
    await browser.waitUntil(
      () =>
        browser.execute(() => (document.activeElement as HTMLElement | null)?.dataset.testid === "nav-forwards"),
      { timeout: 10_000, timeoutMsg: "Focus did not follow the button into the other group" },
    );
    await resetOrder();
  });

  it("moves a button by long press and drag, without opening its view", async () => {
    const before = await viewShowing();
    const from = await centreOf("nav-logs");
    const over = await centreOf("nav-files");
    await mouse()
      .move({ x: from.x, y: from.y })
      .down({ button: 0 })
      .pause(HOLD_PAUSE_MS)
      .move({ x: from.x, y: from.y - 20, duration: 100 })
      // Just above the middle of Files, so Logs lands in front of it.
      .move({ x: over.x, y: over.y - 4, duration: 200 })
      .up({ button: 0 })
      .perform();
    const top = ["nav-connections", "nav-logs", "nav-files", "nav-forwards"];
    const bottom = ["nav-snippets", "nav-credentials", "nav-git-sync"];
    await waitForShown(top, bottom);
    await waitForStored(idsOf(top), idsOf(bottom));
    expect(await viewShowing()).toBe(before);
    await resetOrder();
  });

  it("cancels a drag on Escape, and the release opens nothing", async () => {
    const before = await viewShowing();
    const from = await centreOf("nav-logs");
    const over = await centreOf("nav-files");
    await mouse()
      .move({ x: from.x, y: from.y })
      .down({ button: 0 })
      .pause(HOLD_PAUSE_MS)
      .move({ x: from.x, y: from.y - 20, duration: 100 })
      .move({ x: over.x, y: over.y - 4, duration: 200 })
      .perform(true);
    await (await browser.$(sel.sidebarDragChip)).waitForExist({ timeout: 10_000 });
    await browser.keys(["Escape"]);
    await waitForGone(sel.sidebarDragChip);
    await mouse().move({ x: from.x, y: from.y, duration: 100 }).up({ button: 0 }).perform();

    await waitForShown(DEFAULT_TOP, DEFAULT_BOTTOM);
    expect(await viewShowing()).toBe(before);
  });

  it("still opens a view on a plain click", async () => {
    await click(sel.navLogs);
    await browser.waitUntil(async () => (await viewShowing()) === "nav-logs", {
      timeout: 10_000,
      timeoutMsg: "A click on Logs did not open it",
    });
    await navigateTo("connections");
  });

  it("hides a button from its menu and shows it again from Settings", async () => {
    await chooseFromMenu("nav-logs", "Hide");
    await waitForShown(DEFAULT_TOP, ["nav-snippets", "nav-credentials", "nav-git-sync"]);
    await browser.waitUntil(() => JSON.stringify(storedHidden()) === '["logs"]', {
      timeout: 10_000,
      timeoutMsg: `data.json never hid Logs; it holds ${JSON.stringify(storedHidden())}`,
    });

    await openSettingsTab("appearance");
    const show = await browser.$(sel.settingsSidebarShow("logs"));
    await show.waitForExist({ timeout: 10_000 });
    await show.scrollIntoView({ block: "center" });
    expect(await show.getAttribute("aria-checked")).toBe("false");
    await show.click();
    await waitForShown(DEFAULT_TOP, DEFAULT_BOTTOM);
    await browser.waitUntil(() => storedHidden().length === 0, {
      timeout: 10_000,
      timeoutMsg: "Showing Logs again was not saved",
    });
    // Connections is always shown, so it has no switch.
    expect(await (await browser.$(sel.settingsSidebarShow("connections"))).isExisting()).toBe(false);
    await navigateTo("connections");
  });

  it("shows the buttons' names under their icons when asked, from Settings", async () => {
    await openSettingsTab("appearance");
    const labels = await browser.$(sel.settingsSidebarLabels);
    await labels.waitForExist({ timeout: 10_000 });
    await labels.scrollIntoView({ block: "center" });
    await labels.click();
    await browser.waitUntil(async () => (await textContentOf(await browser.$(sel.navLogs))).includes("Logs"), {
      timeout: 10_000,
      timeoutMsg: "The sidebar showed no names",
    });
    await labels.click();
    await browser.waitUntil(async () => !(await textContentOf(await browser.$(sel.navLogs))).includes("Logs"), {
      timeout: 10_000,
      timeoutMsg: "The names stayed after the switch was turned off",
    });
    await navigateTo("connections");
  });

  it("keeps every view's header on one line as narrow as beside a side panel", async () => {
    const usual = await browser.getWindowSize();
    try {
      // The view as wide as beside a form in the default window (about 575 px): icons alone;
      // then just wide enough for the buttons' words (40rem in the header), which must fit too.
      for (const width of [640, 760]) {
        await browser.setWindowSize(width, usual.height);
        for (const nav of [...DEFAULT_TOP, ...DEFAULT_BOTTOM]) {
          await click(`[data-testid="${nav}"]`);
          await (await browser.$(sel.viewHeader)).waitForDisplayed({ timeout: 10_000 });
          const header = await browser.execute((selector: string) => {
            const box = [...document.querySelectorAll<HTMLElement>(selector)].find((h) => h.offsetWidth > 0)!;
            const title = box.querySelector("h1")!;
            const line = title.getBoundingClientRect();
            return {
              titleOneLine: title.scrollWidth <= title.clientWidth && line.height < 40,
              offTheLine: [...box.querySelectorAll<HTMLElement>("button")]
                .filter((button) => {
                  const b = button.getBoundingClientRect();
                  const middle = b.top + b.height / 2;
                  return middle < line.top || middle > line.bottom || b.right > box.getBoundingClientRect().right;
                })
                .map((button) => button.getAttribute("aria-label") ?? button.textContent),
            };
          }, sel.viewHeader);
          expect({ width, nav, ...header }).toEqual({ width, nav, titleOneLine: true, offTheLine: [] });
        }
      }
    } finally {
      await browser.setWindowSize(usual.width, usual.height);
      await navigateTo("connections");
    }
  });

  it("puts Terminals first, above both groups, with no menu", async () => {
    await waitForServers(["a"]);
    await createPasswordCredential({
      name: "cred-22-a",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createDirectConnection({
      name: "conn-22-a",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-22-a",
    });
    const connectionsBefore = await centreOf("nav-connections");
    await connectToConnection("conn-22-a");
    await waitForTerminalContains("server-a:~$", 30_000);

    const terminals = await centreOf("nav-terminals");
    expect(terminals.y).toBeLessThan((await centreOf("nav-connections")).y);
    // Terminals had its place already: opening one moves no other button.
    expect((await centreOf("nav-connections")).y).toBe(connectionsBefore.y);

    await rightClick(sel.navTerminals);
    expect(await (await browser.$(sel.contextMenu)).isExisting()).toBe(false);
  });

  // Leaves the terminal above open, for the screenshot shortcut below.
  it("keeps every row of buttons on one line in a narrow window, side panels open", async () => {
    const usual = await browser.getWindowSize();
    const found: string[] = [];
    const check = async (where: string) => {
      for (const row of await brokenButtonRows()) found.push(`${where} › ${row}`);
    };
    const closePanel = async () => {
      await browser.keys(["Escape"]);
      await waitForGone(`${sel.appPanelSlot} [role="dialog"]`);
    };
    try {
      // The side panel is half of it: 320 px.
      await browser.setWindowSize(640, usual.height);
      for (const nav of [...DEFAULT_TOP, ...DEFAULT_BOTTOM, "nav-terminals"]) {
        await click(`[data-testid="${nav}"]`);
        await browser.pause(300);
        await check(nav);
      }

      await openConnectionEditor("conn-22-a");
      await check("connection form");
      await closePanel();
      await openCredentialEditor("cred-22-a");
      await check("credential form");
      await closePanel();
      await navigateTo("snippets");
      await click(sel.addSnippetButton);
      await (await browser.$(`${sel.appPanelSlot} ${sel.snippetForm}`)).waitForExist({ timeout: 10_000 });
      await check("snippet form");
      await closePanel();
      await openRunPanel("conn-22-a");
      await check("Run panel");
      await click(`${sel.runPanel} ${sel.runHistoryButton}`);
      await (await browser.$(sel.runHistory)).waitForExist({ timeout: 10_000 });
      await check("run history");
      await closePanel();
      for (const tab of ["appearance", "terminal", "sessions", "files", "sync", "security", "shortcuts", "about"] as const) {
        await openSettingsTab(tab);
        await check(`settings ${tab}`);
      }

      // A connection that fails: Dismiss, Edit and Retry on one line.
      await navigateTo("connections");
      await createDirectConnection({
        name: "conn-22-down",
        host: TARGETS.a.host,
        port: 1,
        credentialName: "cred-22-a",
      });
      await connectToConnection("conn-22-down");
      await (await browser.$(`${sel.failedTerminal}[data-error-code]`)).waitForExist({ timeout: 30_000 });
      await check("failed terminal");
      await click(sel.failedTerminalDismiss);
      await waitForGone(sel.failedTerminal);

      await navigateTo("connections");
      await ensureConnectionRowsLayout();
      await reveal(sel.connectionRowByName("conn-22-a"));
      await click(`${sel.connectionRowByName("conn-22-a")} ${sel.connectionBrowse}`);
      await (await browser.$(sel.filesPane("remote"))).waitForExist({ timeout: 15_000 });
      await check("Files, remote alone");
      if (await (await browser.$(sel.filesShowLocal)).isExisting()) await click(sel.filesShowLocal);
      await (await browser.$(sel.filesPane("local"))).waitForExist({ timeout: 10_000 });
      await check("Files, both panes");

      expect(found).toEqual([]);
    } finally {
      await browser.setWindowSize(usual.width, usual.height);
      await navigateTo("connections");
    }
  });
});

describe("Screenshot shortcut", () => {
  async function expectToastAfterShortcut(): Promise<void> {
    await browser.keys(["Control", "Shift", "p"]);
    const toast = await browser.$(sel.appToast);
    await toast.waitForExist({ timeout: 30_000 });
    expect(await textContentOf(toast)).not.toBe("");
    await waitForGone(sel.appToast);
  }

  // The terminal is the one the last test of the suite above left open.
  it("works from inside a terminal", async () => {
    await click(sel.navTerminals);
    await browser.execute(
      () => document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")?.focus(),
    );
    await expectToastAfterShortcut();
    await waitForTerminalContains("server-a:~$", 10_000);
    await closeAllTabs();
  });

  it("works from a view, where a right click no longer opens a window menu", async () => {
    await navigateTo("connections");
    await rightClick(sel.sidebar);
    expect(await (await browser.$(sel.contextMenu)).isExisting()).toBe(false);
    await expectToastAfterShortcut();
  });
});
