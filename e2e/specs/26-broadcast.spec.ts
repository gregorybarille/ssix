/**
 * Spec 26: typing into many tabs at once.
 *
 *   • a tab's menu sends what is typed to the tabs of a tag, and only those;
 *   • then to every tab;
 *   • the button takes one tab out, and the menu stops it everywhere.
 *
 * Three tabs: server-a and server-b tagged `web26`, and server-a untagged.
 * Commands print `<tag>-42` from `$((40+2))`, so the echo of the typed line can
 * never be mistaken for the shell's answer. Terminals are read through
 * `window.__ssixTerminalText`, which also reads the ones off screen.
 *
 * Exercises `src/components/terminal/broadcastInput.ts`, `BroadcastToggle.tsx`,
 * the tab menu in `src/components/TerminalTabs.tsx` and `setBroadcast` in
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

/** Show the tab of `from`, type a command in it, and see which tabs answer. */
async function echoReaches(from: string, tag: string, reached: string[]): Promise<void> {
  await click(sel.terminalTabByName(from));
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
  before(async () => {
    await waitForServers(["a", "b"]);
    await waitForAppReady();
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

    // "No tab" ends it everywhere.
    await click(sel.broadcastPick);
    await click(sel.broadcastPickNone);
    await browser.keys(["Escape"]);
    await (await browser.$(sel.broadcastPickNone)).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await broadcasting(TAGGED_A)).toBe(false);
    expect(await broadcasting(OTHER)).toBe(false);
  });
});
