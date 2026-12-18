/**
 * Spec 26: typing into many tabs at once.
 *
 *   • a tab's menu sends what is typed to the tabs of a tag, and only those;
 *   • then to every tab;
 *   • the button takes one tab out, and the menu stops it everywhere;
 *   • the list beside the button ticks the tabs of the group;
 *   • with three tabs and no group, the button lists the tabs to tick rather
 *     than turn on in one pane alone;
 *   • saved connections open as a second group beside the first, and one more
 *     opens into the group of the tab on screen: neither group reaches the other;
 *   • a group of two ends when one of them is taken out.
 *
 * Three tabs: server-a and server-b tagged `web26`, and server-a untagged.
 * Commands print `<tag>-42` from `$((40+2))`, so the echo of the typed line can
 * never be mistaken for the shell's answer. Terminals are read through
 * `window.__ssixTerminalText`, which also reads the ones off screen.
 *
 * Exercises `src/components/terminal/broadcastInput.ts`, `BroadcastToggle.tsx`,
 * the tab menu in `src/components/terminal/TerminalTabs.tsx` and `setBroadcast` in
 * `src/store/useTerminalsStore.ts`. See docs/terminal-ux.md.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  rightClick,
  textContentOf,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const TAGGED_A = "conn-26-a";
const TAGGED_B = "conn-26-b";
const OTHER = "conn-26-other";
/** Long enough for text that was going to reach a terminal to have done so. */
const SETTLE_MS = 500;

/** Each tab's session, by connection name. */
const sessions: Record<string, string> = {};

const textOf = (id: string) =>
  browser.execute((session: string) => window.__ssixTerminalText?.(session) ?? "", id);

/** Open a tab, and wait for its own prompt: another tab may show the same one. */
async function openTab(name: string, prompt: string): Promise<void> {
  const before = await sessionIdList();
  await connectToConnection(name);
  let added: string[] = [];
  await browser.waitUntil(
    async () => {
      added = (await sessionIdList()).filter((id) => !before.includes(id));
      return added.length === 1 && (await textOf(added[0])).includes(prompt);
    },
    { timeout: 30_000, timeoutMsg: `${name} never showed its prompt in a tab of its own` },
  );
  sessions[name] = added[0];
}

function sessionIdList(): Promise<string[]> {
  return browser.execute((selector: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].map((pane) => pane.dataset.sessionId ?? ""),
    sel.terminalContainer,
  );
}

async function menuOf(name: string, item: string): Promise<void> {
  await rightClick(sel.terminalTabByName(name));
  await click(item);
}

/**
 * An element's own click, without a pointer: for the first of two tabs or rows
 * of one name, and for a tab that the scrolling bar holds out of view.
 */
const showTab = (selector: string): Promise<void> =>
  browser.execute((target: string) => document.querySelector<HTMLElement>(target)?.click(), selector);

/** Show the tab of `from`, type a command in it, and see which tabs answer. */
async function echoReaches(from: string, tag: string, reached: string[], show = click): Promise<void> {
  await show(sel.terminalTabByName(from));
  await click(sel.terminalContainerBySession(sessions[from]));
  // One `keys` call per key: within a call the keys are held down together.
  for (const key of `echo ${tag}-$((40+2))\n`) await browser.keys([key]);
  for (const name of reached) {
    await browser.waitUntil(async () => (await textOf(sessions[name])).includes(`${tag}-42`), {
      timeout: 15_000,
      timeoutMsg: `${name} never showed ${tag}-42`,
    });
  }
  await browser.pause(SETTLE_MS);
  for (const name of [TAGGED_A, TAGGED_B, OTHER].filter((n) => !reached.includes(n))) {
    expect(await textOf(sessions[name])).not.toContain(`${tag}-`);
  }
}

async function broadcasting(name: string): Promise<boolean> {
  const label = await (await browser.$(sel.terminalTabByName(name))).getAttribute("aria-label");
  return (label ?? "").includes("broadcasting input");
}

describe("Typing into many tabs", () => {
  let usual: { width: number; height: number };

  before(async () => {
    await waitForServers(["a", "b"]);
    await waitForAppReady();
    // Narrow enough that five tabs make the bar scroll (checked below).
    usual = await browser.getWindowSize();
    await browser.setWindowSize(800, 600);
    await closeAllTabs();
    await createPasswordCredential({ name: "cred-26-a", username: TARGETS.a.user, password: TARGETS.a.password });
    await createPasswordCredential({ name: "cred-26-b", username: TARGETS.b.user, password: TARGETS.b.password });
    const direct = (name: string, target: "a" | "b", tags: string[]) =>
      createDirectConnection({
        name,
        host: TARGETS[target].host,
        port: TARGETS[target].sshPort,
        credentialName: `cred-26-${target}`,
        tags,
      });
    await direct(TAGGED_A, "a", ["web26"]);
    await direct(TAGGED_B, "b", ["web26"]);
    await direct(OTHER, "a", []);
    await openTab(TAGGED_A, "server-a:~$");
    await openTab(TAGGED_B, "server-b:~$");
    await openTab(OTHER, "server-a:~$");
  });

  after(async () => {
    await closeAllTabs();
    await browser.setWindowSize(usual.width, usual.height);
  });

  it("sends what is typed to the tabs of a tag, and only those", async () => {
    await menuOf(TAGGED_A, sel.terminalTabBroadcastTag);
    expect(await broadcasting(TAGGED_A)).toBe(true);
    expect(await broadcasting(TAGGED_B)).toBe(true);
    expect(await broadcasting(OTHER)).toBe(false);

    // The untagged tab is on screen and outside the group: its typing stays there.
    await echoReaches(OTHER, "OUTSIDE", [OTHER]);

    await click(sel.terminalTabByName(TAGGED_B));
    await browser.waitUntil(async () => (await textContentOf(await browser.$(sel.broadcastToggle))).includes("Typing in 2 of 2 panes"), {
      timeout: 5_000,
      timeoutMsg: "the toggle did not count the two tagged tabs",
    });
    await echoReaches(TAGGED_B, "TAGGED", [TAGGED_A, TAGGED_B]);
  });

  it("sends it to every tab", async () => {
    await menuOf(OTHER, sel.terminalTabBroadcastAll);
    await echoReaches(OTHER, "EVERY", [TAGGED_A, TAGGED_B, OTHER]);
  });

  it("takes one tab out with the button, and stops everywhere from the menu", async () => {
    // OTHER is on screen: the button takes it out of the group.
    await click(sel.broadcastToggle);
    expect(await broadcasting(OTHER)).toBe(false);
    await echoReaches(OTHER, "ALONE", [OTHER]);

    await menuOf(TAGGED_A, sel.terminalTabBroadcastStop);
    expect(await broadcasting(TAGGED_A)).toBe(false);
    expect(await broadcasting(TAGGED_B)).toBe(false);
    await echoReaches(TAGGED_A, "STOPPED", [TAGGED_A]);
  });

  it("picks the tabs from the list beside the button", async () => {
    await click(sel.terminalTabByName(OTHER));
    await click(sel.broadcastPick);
    // The list stays open while tabs are ticked.
    await click(sel.broadcastPickTab(TAGGED_A));
    await click(sel.broadcastPickTab(OTHER));
    await browser.keys(["Escape"]);
    await (await browser.$(sel.broadcastPickTab(OTHER))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await broadcasting(TAGGED_A)).toBe(true);
    expect(await broadcasting(OTHER)).toBe(true);
    expect(await broadcasting(TAGGED_B)).toBe(false);
    await echoReaches(OTHER, "PICKED", [TAGGED_A, OTHER]);

    // "Stop broadcasting in this group" ends it everywhere: there is one group.
    await click(sel.broadcastPick);
    await click(sel.broadcastPickNone);
    await browser.keys(["Escape"]);
    await (await browser.$(sel.broadcastPickNone)).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await broadcasting(TAGGED_A)).toBe(false);
    expect(await broadcasting(OTHER)).toBe(false);
  });

  it("opens saved connections as a group beside the one before, then adds one more to it", async () => {
    // A group before, of two tabs, to see it go on by itself. Three tabs and no group:
    // the button asks which, this tab ticked, and broadcasts nothing until a second is.
    await click(sel.terminalTabByName(OTHER));
    await click(sel.broadcastToggle);
    await (await browser.$(sel.broadcastPickHint)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.broadcastPickTab(OTHER))).getAttribute("aria-checked")).toBe("true");
    expect(await broadcasting(OTHER)).toBe(false);
    await click(sel.broadcastPickTab(TAGGED_A));
    await browser.keys(["Escape"]);
    await (await browser.$(sel.broadcastPickTab(OTHER))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await broadcasting(OTHER)).toBe(true);
    expect(await broadcasting(TAGGED_A)).toBe(true);
    const before = await sessionIdList();

    await click(sel.terminalNewMenu);
    await click(sel.terminalNewBroadcastGroup);
    const open = await browser.$(sel.connectPickerOpenGroup);
    await open.waitForExist({ timeout: 10_000 });
    expect(await open.isEnabled()).toBe(false);
    await click(sel.connectPickerOption(TAGGED_A));
    await click(sel.connectPickerOption(TAGGED_B));
    await browser.waitUntil(async () => (await open.isEnabled()) && (await textContentOf(await browser.$(sel.connectPickerTicked))) === "2 ticked", {
      timeout: 10_000,
      timeoutMsg: "The button never counted the two ticked connections",
    });
    await click(sel.connectPickerOpenGroup);
    await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });

    // One more tab, the two hosts side by side in it, each at its prompt.
    let added: string[] = [];
    await browser.waitUntil(
      async () => {
        added = (await sessionIdList()).filter((id) => !before.includes(id) && !id.startsWith("failed-"));
        if (added.length !== 2) return false;
        const texts = await Promise.all(added.map(textOf));
        return texts[0].includes("server-a:~$") && texts[1].includes("server-b:~$");
      },
      { timeout: 30_000, timeoutMsg: "The group's two panes never showed their prompts" },
    );
    // In one tab: every host typed to is on screen.
    const splitTab = await browser.execute(
      (a: string, b: string) => {
        const tabOf = (id: string) =>
          document.querySelector(`[data-testid="terminal-pane"][data-session-id="${id}"]`)?.closest('[role="tabpanel"]')?.id;
        return !!tabOf(a) && tabOf(a) === tabOf(b);
      },
      added[0],
      added[1],
    );
    expect(splitTab).toBe(true);
    // The tabs that were broadcasting still are, as group 1 now that there are two.
    const labelOf = async (name: string) =>
      (await (await browser.$(sel.terminalTabByName(name))).getAttribute("aria-label")) ?? "";
    expect(await labelOf(OTHER)).toContain("broadcasting input, group 1");
    const buttonSays = (words: string) =>
      browser.waitUntil(async () => (await textContentOf(await browser.$(sel.broadcastToggle))).includes(words), {
        timeout: 10_000,
        timeoutMsg: `The broadcast button never said "${words}"`,
      });
    await buttonSays("Group 2: 2 of 2 panes");

    // Typed in the second pane of the split tab, it shows in both, and in no older tab.
    await click(sel.terminalContainerBySession(added[1]));
    for (const key of "echo GROUP-$((40+2))\n") await browser.keys([key]);
    for (const id of added) {
      await browser.waitUntil(async () => (await textOf(id)).includes("GROUP-42"), {
        timeout: 15_000,
        timeoutMsg: "A tab of the new group never showed GROUP-42",
      });
    }
    await browser.pause(SETTLE_MS);
    for (const name of [TAGGED_A, TAGGED_B, OTHER]) {
      expect(await textOf(sessions[name])).not.toContain("GROUP-");
    }

    // One more saved connection, opened into the group of the tab on screen: a tab of its own.
    await click(sel.broadcastPick);
    await click(sel.broadcastAddSaved);
    const add = await browser.$(sel.connectPickerOpenGroup);
    await add.waitForExist({ timeout: 10_000 });
    await click(sel.connectPickerOption(OTHER));
    await browser.waitUntil(async () => (await add.isEnabled()) && (await add.getText()) === "Add", {
      timeout: 10_000,
      timeoutMsg: "The button never offered to add the one ticked connection",
    });
    await click(sel.connectPickerOpenGroup);
    await (await browser.$(sel.connectPickerInput)).waitForExist({ reverse: true, timeout: 10_000 });
    let third = "";
    await browser.waitUntil(
      async () => {
        const more = (await sessionIdList()).filter(
          (id) => !before.includes(id) && !added.includes(id) && !id.startsWith("failed-"),
        );
        if (more.length !== 1 || !(await textOf(more[0])).includes("server-a:~$")) return false;
        third = more[0];
        return true;
      },
      { timeout: 30_000, timeoutMsg: "The connection added to the group never showed its prompt" },
    );
    await buttonSays("Group 2: 3 of 3 panes");
    // Five tabs make the bar scroll: its scrollbar is under what is in the bar, not over it,
    // so the lower half of a button there is still the button, and takes a pointer.
    const hit = await browser.execute((target: string) => {
      const button = document.querySelector<HTMLElement>(target);
      const bar = button?.closest<HTMLElement>('[role="tablist"]');
      if (!button || !bar) return null;
      const box = button.getBoundingClientRect();
      const under = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2);
      return { scrolls: bar.scrollWidth > bar.clientWidth, onButton: !!under && button.contains(under) };
    }, sel.broadcastPick);
    expect(hit).toEqual({ scrolls: true, onButton: true });
    await click(sel.terminalContainerBySession(third));
    for (const key of "echo MORE-$((40+2))\n") await browser.keys([key]);
    for (const id of [...added, third]) {
      await browser.waitUntil(async () => (await textOf(id)).includes("MORE-42"), {
        timeout: 15_000,
        timeoutMsg: "A tab of group 2 never showed MORE-42",
      });
    }

    // The group before goes on among its own tabs, and reaches none of the new ones.
    await echoReaches(OTHER, "FIRST", [OTHER, TAGGED_A], showTab);
    for (const id of [...added, third]) expect(await textOf(id)).not.toContain("FIRST-");
    for (const name of [TAGGED_A, TAGGED_B, OTHER]) {
      expect(await textOf(sessions[name])).not.toContain("MORE-");
    }

    // One of the first group's two tabs out: one pane alone is no broadcast, so the other is out too.
    // Counted, not named: two tabs carry OTHER's name by now. Four were broadcasting: the first
    // group's two tabs, and the second group's split tab and the tab added to it, which stay.
    const broadcastingTabs = () =>
      browser.execute(
        () =>
          [...document.querySelectorAll('[role="tab"]')].filter((tab) =>
            (tab.getAttribute("aria-label") ?? "").includes("broadcasting input"),
          ).length,
      );
    expect(await broadcastingTabs()).toBe(4);
    await click(sel.broadcastToggle);
    await browser.waitUntil(async () => (await broadcastingTabs()) === 2, {
      timeout: 10_000,
      timeoutMsg: "The group of two did not end when one of its tabs was taken out",
    });
    expect(await textOf(sessions[TAGGED_A])).toContain("FIRST-42");

    // Pressed again, the tab is not put in the second group, whose tabs it never typed in:
    // the list opens, for it to be ticked, or to start its own group again beside that one.
    await click(sel.broadcastToggle);
    await (await browser.$(sel.broadcastPickAnother)).waitForExist({ timeout: 10_000 });
    expect(await broadcastingTabs()).toBe(2);
    await click(sel.broadcastPickAnother);
    await (await browser.$(sel.broadcastPickHint)).waitForExist({ timeout: 10_000 });
    // The split tab's name starts with this one too: the first is the one that was in the first group.
    const firstNamedBroadcasts = (name: string) =>
      browser.execute(
        (target: string) =>
          (document.querySelector(target)?.getAttribute("aria-label") ?? "").includes("broadcasting input"),
        sel.terminalTabByName(name),
      );
    expect(await firstNamedBroadcasts(TAGGED_A)).toBe(false);
    await showTab(sel.broadcastPickTab(TAGGED_A));
    await browser.waitUntil(async () => (await broadcastingTabs()) === 4 && (await firstNamedBroadcasts(TAGGED_A)), {
      timeout: 10_000,
      timeoutMsg: "The first group did not start again beside the second",
    });
    await browser.keys(["Escape"]);
    await (await browser.$(sel.broadcastPickNone)).waitForExist({ reverse: true, timeout: 10_000 });
  });
});
