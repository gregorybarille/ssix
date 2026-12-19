/**
 * Spec 29: more panes in a tab (L2a in docs/windows.md), and detached windows (L2b).
 *
 *   • Split right and Split down split the pane the keyboard is in, and nest:
 *     a | b, then a split down, gives a over c on the left and b on the right;
 *   • Mod+Alt+Arrow moves the keyboard to the pane that way;
 *   • closing a pane gives its room back and keeps the other terminals, with
 *     their scrollback, as they were; each pane of a split has a header with
 *     its name and a cross that closes it alone;
 *   • Move to new window (the tab bar's button, or a tab's menu) puts a tab in
 *     a window of its own and Move back returns
 *     it, with the same session, its scrollback, and typing still reaching it.
 *
 * Exercises `src/lib/paneLayout.ts`, `TabBody` in `TerminalTabs.tsx`,
 * `addSessionToActiveTab` / `closePane` in `useTerminalsStore.ts` and
 * `src/components/terminal/paneFocus.ts`.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  clickDialogFooterButton,
  closeAllTabs,
  connectToConnection,
  rightClick,
  createDirectConnection,
  createPasswordCredential,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const PROMPT_A = "server-a:~$";
const CREDENTIAL = "cred-29";
const CONN = "conn-29";
/** Refused at once: nothing listens on port 1, and no login is tried. */
const CONN_REFUSED = "conn-29-refused";
/** The same, with a name too long for a narrow pane and no place to break it (a hyphen is one). */
const CONN_REFUSED_LONG = "conn_29_refused_with_a_name_far_too_long_for_a_narrow_pane";

interface Box {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The panes on screen, in the order the tab keeps them, with their boxes. */
const panes = () =>
  browser.execute((selector: string) => {
    const shown = [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (pane) => pane.closest<HTMLElement>('[role="tabpanel"]')?.style.display !== "none",
    );
    return shown.map((pane) => {
      const box = pane.getBoundingClientRect();
      return { id: pane.dataset.sessionId ?? "", left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    });
  }, sel.terminalPane) as Promise<Box[]>;

const textOf = (id: string) =>
  browser.execute((session: string) => window.__ssixTerminalText?.(session) ?? "", id);

const focused = async (id: string) =>
  !!(await browser.execute((session: string) => window.__ssixTerminalState?.(session) ?? null, id))?.focused;

async function waitForFocus(id: string): Promise<void> {
  await browser.waitUntil(() => focused(id), { timeout: 10_000, timeoutMsg: `Pane ${id} never got the keyboard` });
}

async function waitForText(id: string, needle: string): Promise<void> {
  // A narrow pane wraps the prompt over two rows.
  await browser.waitUntil(async () => (await textOf(id)).replace(/\n/g, "").includes(needle), {
    timeout: 30_000,
    timeoutMsg: `The terminal never showed ${JSON.stringify(needle)}`,
  });
}

async function press(text: string): Promise<void> {
  for (const key of text) await browser.keys([key]);
}

/** Split the pane the keyboard is in, and give back the new pane once its shell is up. */
async function split(how: string): Promise<string> {
  const before = (await panes()).map((p) => p.id);
  await click(sel.terminalNewMenu);
  await click(how);
  await click(sel.connectPickerOption(CONN));
  // A menu opened while the picker is still closing loses the picker it asks for.
  await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });
  let added = "";
  await browser.waitUntil(
    async () => {
      const now = await panes();
      added = now.find((p) => !before.includes(p.id) && !p.id.startsWith("failed-"))?.id ?? "";
      return !!added;
    },
    { timeout: 30_000, timeoutMsg: "The split never opened a pane" },
  );
  await waitForText(added, PROMPT_A);
  return added;
}

const boxOf = async (id: string) => {
  const box = (await panes()).find((p) => p.id === id);
  if (!box) throw new Error(`No pane ${id}`);
  return box;
};
const near = (a: number, b: number) => Math.abs(a - b) <= 2;

describe("more panes in a tab", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await createPasswordCredential({ name: CREDENTIAL, username: TARGETS.a.user, password: TARGETS.a.password });
    await createDirectConnection({
      name: CONN,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: CREDENTIAL,
    });
    await createDirectConnection({ name: CONN_REFUSED, host: TARGETS.a.host, port: 1, credentialName: CREDENTIAL });
    await createDirectConnection({ name: CONN_REFUSED_LONG, host: TARGETS.a.host, port: 1, credentialName: CREDENTIAL });
  });

  afterEach(async () => {
    await closeAllTabs();
  });

  it("nests splits, moves the keyboard between panes and folds back on close", async () => {
    await connectToConnection(CONN);
    await waitForTerminalContains(PROMPT_A);
    const [{ id: a }] = await panes();
    await click(sel.terminalContainerBySession(a));
    await press("echo kept-29\n");
    await waitForText(a, "kept-29");

    // a | b; the new pane has the keyboard.
    const b = await split(sel.terminalNewSplitRight);
    await waitForFocus(b);
    await browser.keys(["Control", "Alt", "ArrowLeft"]);
    await waitForFocus(a);

    // a split down: (a / c) | b.
    const c = await split(sel.terminalNewSplitDown);
    const [boxA, boxB, boxC] = [await boxOf(a), await boxOf(b), await boxOf(c)];
    expect(near(boxC.left, boxA.left) && near(boxC.right, boxA.right)).toBe(true);
    expect(near(boxC.top, boxA.bottom)).toBe(true);
    expect(near(boxB.left, boxA.right)).toBe(true);
    expect(near(boxB.top, boxA.top) && near(boxB.bottom, boxC.bottom)).toBe(true);

    // From c: down has no pane, so the keyboard stays; up is a, right is b.
    await waitForFocus(c);
    await browser.keys(["Control", "Alt", "ArrowDown"]);
    await browser.pause(300);
    expect(await focused(c)).toBe(true);
    await browser.keys(["Control", "Alt", "ArrowUp"]);
    await waitForFocus(a);
    await browser.keys(["Control", "Alt", "ArrowRight"]);
    await waitForFocus(b);

    // b maximized covers the tab and keeps the keyboard; the others keep their place behind it.
    await browser.keys(["Control", "Shift", "Enter"]);
    await browser.waitUntil(async () => near((await boxOf(b)).left, boxA.left), {
      timeout: 10_000,
      timeoutMsg: "The pane was not maximized",
    });
    expect(near((await boxOf(b)).right, boxB.right)).toBe(true);
    expect(near((await boxOf(a)).right, boxA.right)).toBe(true);
    expect(await focused(b)).toBe(true);
    await click(sel.terminalPaneMaximize(b));
    await browser.waitUntil(async () => near((await boxOf(b)).left, boxB.left), {
      timeout: 10_000,
      timeoutMsg: "The split did not come back",
    });
    await waitForFocus(b);
    // The header's right-click is the pane's menu, its buttons in the same words.
    await rightClick(sel.terminalPaneHeaderOf(b));
    await click(sel.terminalMenuMaximize);
    await browser.waitUntil(async () => near((await boxOf(b)).left, boxA.left), {
      timeout: 10_000,
      timeoutMsg: "The pane was not maximized from its menu",
    });
    await rightClick(sel.terminalPaneHeaderOf(b));
    await click(sel.terminalMenuMaximize);
    await browser.waitUntil(async () => near((await boxOf(b)).left, boxB.left), {
      timeout: 10_000,
      timeoutMsg: "The split did not come back from the menu",
    });

    // b ends: the left column takes the whole tab, a and c as they were.
    await press("exit\n");
    // Its pane offers to close it, and closing a shell that ended asks nothing.
    await click(sel.failedTerminalDismiss);
    await browser.waitUntil(async () => (await panes()).length === 2, {
      timeout: 10_000,
      timeoutMsg: "The pane did not close",
    });
    const [afterA, afterC] = [await boxOf(a), await boxOf(c)];
    expect(near(afterA.right, boxB.right)).toBe(true);
    expect(near(afterC.top, afterA.bottom)).toBe(true);
    // Never remounted: the same session, with what it showed before.
    expect(await textOf(a)).toContain("kept-29");

    // Each pane of the split has a header, and c's cross closes c alone.
    const headers = () =>
      browser.execute((selector: string) => document.querySelectorAll(selector).length, sel.terminalPaneHeader);
    expect(await headers()).toBe(2);
    await click(sel.terminalPaneClose(c));
    await clickDialogFooterButton(sel.confirmClosePaneConfirm);
    await browser.waitUntil(async () => (await panes()).length === 1, {
      timeout: 10_000,
      timeoutMsg: "The pane's cross did not close it",
    });
    expect((await panes())[0].id).toBe(a);
    // A tab of one pane is closed by its tab: no header.
    expect(await headers()).toBe(0);
    expect(await textOf(a)).toContain("kept-29");
  });

  /** Press at (x, y), drag by `dx`, `dy`, and let go. */
  async function drag(x: number, y: number, dx: number, dy: number): Promise<void> {
    await browser
      .action("pointer")
      .move({ x: Math.round(x), y: Math.round(y) })
      .down()
      .move({ x: Math.round(x + dx / 2), y: Math.round(y + dy / 2) })
      .move({ x: Math.round(x + dx), y: Math.round(y + dy) })
      .up()
      .perform();
    await browser.pause(300);
  }

  async function openFirst(): Promise<string> {
    await connectToConnection(CONN);
    await waitForTerminalContains(PROMPT_A);
    const [{ id }] = await panes();
    await click(sel.terminalContainerBySession(id));
    return id;
  }

  it("resizes from beside the divider, and keeps the size when a pane beside it splits", async () => {
    const a = await openFirst();
    const b = await split(sel.terminalNewSplitRight);
    const before = await boxOf(a);
    const line = await browser.execute(
      (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left,
      sel.terminalSplitSeparator,
    );
    // A few pixels left of the line, over the terminal: still the divider's.
    await drag(line - 3, (before.top + before.bottom) / 2, -80, 0);
    const resized = await boxOf(a);
    expect(Math.round(before.right - resized.right)).toBeGreaterThan(60);

    await click(sel.terminalContainerBySession(a));
    await waitForFocus(a);
    await split(sel.terminalNewSplitDown);
    expect(near((await boxOf(a)).right, resized.right)).toBe(true);
    expect(near((await boxOf(b)).left, resized.right)).toBe(true);
  });

  it("resizes a row of 8 panes", async () => {
    await openFirst();
    for (let n = 2; n <= 8; n++) await split(sel.terminalNewSplitRight);
    const [first] = await panes();
    await drag(first.right, (first.top + first.bottom) / 2, 40, 0);
    const [after] = await panes();
    expect(Math.round(after.right - first.right)).toBeGreaterThan(20);
  });

  it("keeps a failed pane's text inside its pane", async () => {
    await connectToConnection(CONN_REFUSED);
    await (await browser.$(sel.failedTerminal)).waitForDisplayed({ timeout: 30_000 });
    for (let n = 2; n <= 6; n++) await split(sel.terminalNewSplitDown);
    const spill = await browser.execute((selector: string) => {
      const failed = document.querySelector<HTMLElement>(selector)!;
      const pane = failed.closest<HTMLElement>('[data-testid="terminal-pane"]')!.getBoundingClientRect();
      const content = [...failed.querySelectorAll<HTMLElement>("*")].map((el) => el.getBoundingClientRect());
      const x = pane.left + pane.width / 2;
      // Just outside the pane, where its content would show if it were not clipped.
      // Below, past the divider's grab area, which would hide a spill there.
      const outside = [pane.top - 3, pane.bottom + 8].map((y) => document.elementFromPoint(x, y));
      return {
        pane: [pane.top, pane.bottom],
        content: [Math.min(...content.map((b) => b.top)), Math.max(...content.map((b) => b.bottom))],
        spills: outside.some((el) => !!el && failed.contains(el)),
      };
    }, sel.failedTerminal);
    expect(spill.spills).toBe(false);

    // The buttons it cut off are a wheel turn away.
    const failed = await browser.$(sel.failedTerminal);
    const at = await browser.execute((el: HTMLElement) => {
      const box = el.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    }, failed as unknown as HTMLElement);
    await browser.action("wheel").scroll({ x: at.x, y: at.y, deltaX: 0, deltaY: 400 }).perform();
    await browser.pause(300);
    const reachable = await browser.execute((selector: string) => {
      const retry = document.querySelector<HTMLElement>(selector)!;
      const box = retry.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !!hit && retry.contains(hit);
    }, sel.failedTerminalRetry);
    expect(reachable).toBe(true);

    // And its top, a wheel turn back, which centring would leave above where scrolling reaches.
    await browser.action("wheel").scroll({ x: at.x, y: at.y, deltaX: 0, deltaY: -800 }).perform();
    await browser.pause(300);
    const topReachable = await browser.execute((selector: string) => {
      const icon = document.querySelector<HTMLElement>(selector)!.querySelector("svg")!.getBoundingClientRect();
      const hit = document.elementFromPoint(icon.left + icon.width / 2, icon.top + icon.height / 2);
      return !!hit && !!hit.closest(selector);
    }, sel.failedTerminal);
    expect(topReachable).toBe(true);
  });

  it("keeps a failed pane's buttons and its title's start reachable in a narrow pane", async () => {
    await connectToConnection(CONN_REFUSED_LONG);
    await (await browser.$(sel.failedTerminal)).waitForDisplayed({ timeout: 30_000 });
    for (let n = 2; n <= 8; n++) await split(sel.terminalNewSplitRight);
    const buttons = await browser.execute((selector: string) => {
      const failed = document.querySelector<HTMLElement>(selector)!;
      const pane = failed.closest<HTMLElement>('[data-testid="terminal-pane"]')!.getBoundingClientRect();
      return [...failed.querySelectorAll<HTMLButtonElement>("button")].map((button) => {
        const box = button.getBoundingClientRect();
        // Its left edge, or the pane's when the pane cuts it (the failed pane is the leftmost).
        const hit = document.elementFromPoint(Math.max(box.left, pane.left) + 2, box.top + box.height / 2);
        return { name: button.textContent, reached: !!hit && button.contains(hit) };
      });
    }, sel.failedTerminal);
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(button).toEqual({ name: button.name, reached: true });

    // The long name runs off to the right, where the pane scrolls, not off its left edge.
    const titleStart = await browser.execute((selector: string) => {
      const title = document.querySelector<HTMLElement>(selector)!.querySelector("p")!;
      const box = title.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + 2, box.top + box.height / 2);
      return { text: title.textContent, reached: !!hit && title.contains(hit) };
    }, sel.failedTerminal);
    expect(titleStart).toEqual({ text: `Could not connect to ${CONN_REFUSED_LONG}`, reached: true });
  });
});

describe("detached windows", () => {
  let main = "";

  before(async () => {
    main = await browser.getWindowHandle();
  });

  afterEach(async () => {
    await browser.switchToWindow(main);
    await closeAllTabs();
  });

  /** Right-click the only tab of the window in use and pick its move item. */
  async function moveOnlyTab(): Promise<void> {
    await rightClick('[role="tab"]');
    await click(sel.terminalTabMove);
  }

  it("moves a tab to a new window and back without reconnecting", async () => {
    await connectToConnection(CONN);
    await waitForTerminalContains(PROMPT_A);
    const [{ id }] = await panes();
    await click(sel.terminalContainerBySession(id));
    await press("echo before-move-29\n");
    await waitForText(id, "before-move-29");

    // Out with the tab bar's button, back with the tab's menu.
    await click(sel.terminalMoveTab);
    let detached = "";
    await browser.waitUntil(
      async () => {
        detached = (await browser.getWindowHandles()).find((handle) => handle !== main) ?? "";
        return !!detached;
      },
      { timeout: 30_000, timeoutMsg: "No new window opened" },
    );
    await browser.switchToWindow(detached);
    // The same session, with what it showed before the move.
    await browser.waitUntil(async () => (await panes()).some((p) => p.id === id), {
      timeout: 30_000,
      timeoutMsg: "The new window never showed the tab",
    });
    await waitForText(id, "before-move-29");
    await click(sel.terminalContainerBySession(id));
    await press("echo in-window-29\n");
    await waitForText(id, "in-window-29");

    // Moved back: the new window closes, and the main one has the session again.
    await moveOnlyTab();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeout: 30_000,
      timeoutMsg: "The detached window did not close",
    });
    await browser.switchToWindow(main);
    await browser.waitUntil(async () => (await panes()).some((p) => p.id === id), {
      timeout: 30_000,
      timeoutMsg: "The main window never got the tab back",
    });
    await waitForText(id, "in-window-29");
    await click(sel.terminalContainerBySession(id));
    await press("echo back-29\n");
    await waitForText(id, "back-29");
  });

  it("opens a window in the theme saved, before its page has read it", async () => {
    const saveTheme = (theme: string) =>
      browser.execute(async (to: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const invoke = (window as any).__TAURI_INTERNALS__.invoke;
        const base = await invoke("get_settings");
        await invoke("save_settings", { settings: { ...base, theme: to }, base });
      }, theme);
    await connectToConnection(CONN);
    await waitForTerminalContains(PROMPT_A);
    await saveTheme("light");
    try {
      await click(sel.terminalMoveTab);
      let detached = "";
      await browser.waitUntil(
        async () => {
          detached = (await browser.getWindowHandles()).find((handle) => handle !== main) ?? "";
          return !!detached;
        },
        { timeout: 30_000, timeoutMsg: "No new window opened" },
      );
      await browser.switchToWindow(detached);
      await browser.waitUntil(
        () => browser.execute(() => location.search === "?theme=light" && document.documentElement.classList.contains("light")),
        { timeout: 30_000, timeoutMsg: "The new window did not start light" },
      );
      await browser.waitUntil(async () => (await panes()).length === 1, {
        timeout: 30_000,
        timeoutMsg: "The new window never showed the tab",
      });
      await moveOnlyTab();
      await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
        timeout: 30_000,
        timeoutMsg: "The detached window did not close",
      });
    } finally {
      await browser.switchToWindow(main);
      await saveTheme("dark");
    }
  });

  it("moves one pane of a split to a window of its own, and leaves the other where it is", async () => {
    await connectToConnection(CONN);
    await waitForTerminalContains(PROMPT_A);
    const [{ id: stays }] = await panes();
    await click(sel.terminalContainerBySession(stays));
    const moves = await split(sel.terminalNewSplitRight);
    await click(sel.terminalContainerBySession(moves));
    await press("echo alone-29\n");
    await waitForText(moves, "alone-29");

    await click(sel.terminalPaneMove(moves));
    let detached = "";
    await browser.waitUntil(
      async () => {
        detached = (await browser.getWindowHandles()).find((handle) => handle !== main) ?? "";
        return !!detached;
      },
      { timeout: 30_000, timeoutMsg: "No new window opened" },
    );
    // The main window keeps the other pane, now alone in its tab.
    await browser.waitUntil(async () => (await panes()).map((p) => p.id).join() === stays, {
      timeout: 30_000,
      timeoutMsg: "The main window did not keep exactly the pane that stayed",
    });
    expect(await (await browser.$(sel.terminalPaneHeader)).isExisting()).toBe(false);

    // The new window has the moved pane alone, still the same session.
    await browser.switchToWindow(detached);
    await browser.waitUntil(async () => (await panes()).map((p) => p.id).join() === moves, {
      timeout: 30_000,
      timeoutMsg: "The new window never showed the pane alone",
    });
    await waitForText(moves, "alone-29");
    await click(sel.terminalContainerBySession(moves));
    await press("echo alone-there-29\n");
    await waitForText(moves, "alone-there-29");

    // Back to the main window, as a tab of its own.
    await moveOnlyTab();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeout: 30_000,
      timeoutMsg: "The detached window did not close",
    });
    await browser.switchToWindow(main);
    await browser.waitUntil(async () => (await panes()).some((p) => p.id === moves), {
      timeout: 30_000,
      timeoutMsg: "The main window never got the pane back",
    });
    expect(await browser.$$(sel.terminalTabByName(CONN)).length).toBe(2);
  });
});

