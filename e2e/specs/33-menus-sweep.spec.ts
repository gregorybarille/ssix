/**
 * Spec 33: the menus sweep, in the real app.
 *
 * `src/test/menusSweep.test.tsx` checks every rule of "Menus and actions" in
 * AGENTS.md under jsdom. This does the part jsdom cannot vouch for, in WebKit:
 * in each view, every item of this spec's own that is on screen
 *   • opens a menu on a right-click at a point inside it, as the pointer would hit it;
 *   • opens one on Shift+F10 from the keyboard;
 *   • has in that menu what each of its buttons offers, by the words of the
 *     button's hint (shown on hover) or of its label.
 *
 * Right-clicks are dispatched in the page at `elementFromPoint`, as `rightClick`
 * in `flows.ts` explains: WebKitWebDriver's own leaves the right button held.
 * A new view is one entry of `VIEWS`.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import { goTo, panePath } from "../helpers/files.js";
import {
  buttonInRow,
  click,
  closeAllTabs,
  createDirectConnection,
  createPasswordCredential,
  fill,
  navigateTo,
  openSettingsTab,
  pickConnectionKind,
  pickOption,
  openFoldFor,
  reveal,
  saveConnectionForm,
  clickDialogFooterButton,
  waitForGone,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

/** The first of several matches, once there is one: `$` refuses a selector that matches more. */
async function firstOf(selector: string): Promise<WebdriverIO.Element> {
  await browser.waitUntil(async () => (await browser.$$(selector)).length > 0, {
    timeout: 30_000,
    timeoutMsg: `nothing matches ${selector}`,
  });
  return (await browser.$$(selector))[0];
}

const PREFIX = "e2e33-";
const CREDENTIAL = `${PREFIX}cred`;
const WEB = `${PREFIX}web`;
const LOOSE = `${PREFIX}loose`;
const FOLDER = `${PREFIX}folder`;
const FORWARD = `${PREFIX}fwd`;
const SNIPPET = `${PREFIX}snippet`;

interface SweptView {
  name: string;
  /** Shows the view with this spec's items on screen. */
  open: () => Promise<void>;
  /** What finds the items a person acts on. */
  items: string;
  /** Only items whose `data-name` or `aria-label` holds this: the data dir is shared with other specs. */
  mine?: string;
  /** At most this many items are swept. */
  max?: number;
}

async function showConnections(layout: string): Promise<void> {
  await navigateTo("connections");
  await click(layout);
  await fill(sel.connectionSearchInput, PREFIX);
  await (await browser.$(sel.connectionRowByName(WEB))).waitForExist({ timeout: 10_000 });
}

const VIEWS: SweptView[] = [
  {
    name: "Connections (list)",
    open: () => showConnections(sel.layoutToggleList),
    items: '[data-testid^="connection-row-"]',
    mine: PREFIX,
  },
  {
    name: "Connections (tiles)",
    open: () => showConnections(sel.layoutToggleTile),
    items: '[data-testid^="connection-row-"]',
    mine: PREFIX,
  },
  {
    name: "Connections (folders)",
    open: () => showConnections(sel.layoutToggleFolders),
    items: '[data-testid^="connection-row-"], [data-testid="folder-row"]',
    mine: PREFIX,
  },
  {
    name: "Port forwards",
    open: async () => {
      await navigateTo("forwards");
      await (await browser.$(sel.forwardRowByName(FORWARD))).waitForExist({ timeout: 10_000 });
    },
    items: '[data-testid^="forward-row-"]',
    mine: PREFIX,
  },
  {
    name: "Credentials",
    open: async () => {
      await navigateTo("credentials");
      await (await browser.$(sel.credentialRowByName(CREDENTIAL))).waitForExist({ timeout: 10_000 });
    },
    items: '[data-testid^="credential-row-"]',
    mine: PREFIX,
  },
  {
    name: "Snippets",
    open: async () => {
      await navigateTo("snippets");
      await (await browser.$(sel.snippetRowByName(SNIPPET))).waitForExist({ timeout: 10_000 });
    },
    items: '[data-testid="snippet-row"]',
    mine: PREFIX,
  },
  {
    name: "Settings › Highlighted words",
    open: async () => {
      await openSettingsTab("terminal");
      // Several rules: the first one, brought into view.
      await openFoldFor(sel.settingsHighlightWord);
      await (await firstOf(sel.settingsHighlightRule)).scrollIntoView({ block: "center" });
    },
    items: sel.settingsHighlightRule,
    max: 2,
  },
  {
    name: "Settings › Backups",
    open: async () => {
      await openSettingsTab("sync");
      await openFoldFor(sel.backupCreate);
      await (await firstOf(sel.backupRow)).scrollIntoView({ block: "center" });
    },
    items: sel.backupRow,
    max: 2,
  },
  {
    name: "Files",
    open: async () => {
      await (await browser.$(sel.navFiles)).click();
      // The root is never empty, whatever other specs left in the home folder.
      await goTo("remote", "/");
      await firstOf(`${sel.filesPane("remote")} [data-testid="file-row"]`);
    },
    items: '[data-testid="file-row"]',
    max: 4,
  },
  {
    name: "Terminal tabs and panes",
    open: async () => {
      await click(sel.navTerminals);
      await firstOf(sel.terminalPaneHeader);
      // The shown terminal takes the keyboard 50 ms after it shows: a tab focused
      // before then loses it, and Shift+F10 opens the pane's menu instead.
      await browser.waitUntil(() => browser.execute(() => !!document.activeElement?.closest(".xterm")), {
        timeout: 5_000,
        timeoutMsg: "The terminal never took the keyboard",
      });
    },
    items: `[role="tab"][aria-label^="Terminal"], ${sel.terminalPaneHeader}`,
    mine: PREFIX,
  },
];

/** Marks the items swept with `data-sweep="<n>"`, and says how many there are. */
function markItems(view: SweptView): Promise<number> {
  return browser.execute(
    (items: string, mine: string | null, max: number) => {
      document.querySelectorAll("[data-sweep]").forEach((el) => el.removeAttribute("data-sweep"));
      const found = [...document.querySelectorAll<HTMLElement>(items)].filter((el) => {
        if (el.getClientRects().length === 0) return false;
        if (!mine) return true;
        const named = el.getAttribute("data-name") ?? el.getAttribute("aria-label") ?? el.textContent ?? "";
        return named.includes(mine);
      });
      found.slice(0, max).forEach((el, i) => el.setAttribute("data-sweep", String(i)));
      return Math.min(found.length, max);
    },
    view.items,
    view.mine ?? null,
    view.max ?? 10,
  );
}

interface ButtonInfo {
  /** The button's words, when it shows them or has a `title`; else its hint is read on hover. */
  words: string | null;
  /** `data-sweep-button` of a button to hover. */
  key: string;
}

/** The buttons of item `n` that act on it: not its ⋯, a disclosure, a picker or a greyed one. */
function buttonsOf(view: SweptView, n: number): Promise<ButtonInfo[]> {
  return browser.execute(
    (items: string, index: number) => {
      const item = document.querySelector<HTMLElement>(`[data-sweep="${index}"]`)!;
      const buttons = [...item.querySelectorAll<HTMLElement>('button, [data-testid^="close-tab-"]')].filter(
        (b) =>
          b.closest(items) === item &&
          b.getAttribute("aria-haspopup") !== "menu" &&
          !(b.hasAttribute("aria-expanded") && !b.hasAttribute("aria-haspopup")) &&
          !["combobox", "checkbox"].includes(b.getAttribute("role") ?? "") &&
          !(b as HTMLButtonElement).disabled,
      );
      return buttons.map((b, k) => {
        b.setAttribute("data-sweep-button", `${index}-${k}`);
        const text = b.textContent?.trim();
        return { words: b.getAttribute("title") ?? (text ? text : null), key: `${index}-${k}` };
      });
    },
    view.items,
    n,
  );
}

const OPEN_HINT = `${sel.buttonHint}[data-state$="open"]`;

/** A button's hint, as hovering it shows it. Moving onto the next button closes it. */
async function hintOf(key: string): Promise<string> {
  const button = await browser.$(`[data-sweep-button="${key}"]`);
  await button.scrollIntoView({ block: "center" });
  await button.moveTo();
  // The last button's hint closes as the pointer leaves it: only this one's stays open.
  await browser.waitUntil(() => browser.execute((open: string) => document.querySelectorAll(open).length === 1, OPEN_HINT), {
    timeout: 5_000,
    timeoutMsg: `No hint, or more than one, shows on hover of button ${key}`,
  });
  const hint = await browser.$(OPEN_HINT);
  return browser.execute((h: HTMLElement) => h.textContent ?? "", hint as unknown as HTMLElement);
}

/** The pointer onto item `n`'s left edge, off its buttons, so no hint stays open. */
async function leaveButtons(n: number): Promise<void> {
  const item = await browser.$(`[data-sweep="${n}"]`);
  const { width } = await item.getSize();
  await item.moveTo({ xOffset: -Math.floor(width / 2) + 4, yOffset: 0 });
  await browser.waitUntil(() => browser.execute((open: string) => !document.querySelector(open), OPEN_HINT), {
    timeout: 5_000,
    timeoutMsg: "A button's hint stays open",
  });
}

/** The words of a menu item that a button's hint names: no shortcut, no explanation. */
const wordsOf = (hint: string) => hint.replace(/ \((?:⌘|⌃|⌥|⇧|Ctrl|Alt|Shift)[^)]*\)$/, "").split(": ")[0];

/** The labels of the menu open now; null when none opened. */
async function openMenuLabels(): Promise<string[] | null> {
  const menu = await browser.$(sel.contextMenu);
  if (!(await menu.waitForExist({ timeout: 3_000 }).catch(() => false))) return null;
  return browser.execute(() => {
    const menus = document.querySelectorAll('[role="menu"]');
    return [...menus[menus.length - 1].querySelectorAll('[role^="menuitem"]')].map((m) => m.textContent ?? "");
  });
}

async function closeMenu(): Promise<void> {
  await browser.keys(["Escape"]);
  await waitForGone(sel.contextMenu);
}

/** Right-click item `n` where the pointer would: a point inside it, on whatever lies there. */
function rightClickItem(n: number): Promise<boolean> {
  return browser.execute((index: number) => {
    const item = document.querySelector<HTMLElement>(`[data-sweep="${index}"]`)!;
    item.scrollIntoView({ block: "center" });
    const box = item.getBoundingClientRect();
    const x = box.left + Math.min(24, box.width / 4);
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !item.contains(hit)) return false;
    hit.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y }));
    return true;
  }, n);
}

/** Focus item `n`, or what in it takes the keyboard. */
function focusItem(n: number): Promise<void> {
  return browser.execute((index: number) => {
    const item = document.querySelector<HTMLElement>(`[data-sweep="${index}"]`)!;
    const target = item.matches("button, [tabindex]") ? item : item.querySelector<HTMLElement>("button, [tabindex]");
    target?.focus();
  }, n);
}

async function sweep(view: SweptView): Promise<string[]> {
  await view.open();
  const count = await markItems(view);
  const problems: string[] = count === 0 ? [`${view.name}: none of its items is on screen`] : [];
  for (let n = 0; n < count; n++) {
    const at = `${view.name} › item ${n}`;
    const expected: string[] = [];
    const buttons = await buttonsOf(view, n);
    for (const button of buttons) expected.push(wordsOf(button.words ?? (await hintOf(button.key))));
    if (buttons.some((button) => !button.words)) await leaveButtons(n);

    if (!(await rightClickItem(n))) {
      problems.push(`${at}: the point to right-click is not inside it`);
      continue;
    }
    const labels = await openMenuLabels();
    if (!labels) {
      problems.push(`${at}: a right-click opens no menu`);
      continue;
    }
    await closeMenu();
    for (const words of expected)
      if (!labels.includes(words)) problems.push(`${at}: its button "${words}" is not in its menu (${labels.join(" / ")})`);

    await focusItem(n);
    await browser.keys(["Shift", "F10"]);
    const byKey = await openMenuLabels();
    if (!byKey) problems.push(`${at}: Shift+F10 opens no menu`);
    else {
      await closeMenu();
      if (byKey.join(" / ") !== labels.join(" / ")) problems.push(`${at}: Shift+F10 opens another list than a right-click`);
    }
  }
  return problems;
}

describe("Menus sweep", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await closeAllTabs();
    await createPasswordCredential({ name: CREDENTIAL, username: TARGETS.a.user, password: TARGETS.a.password });
    await createDirectConnection({
      name: WEB,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: CREDENTIAL,
      beforeSave: async () => {
        await reveal(sel.connectionFormFolder);
        await fill(sel.connectionFormFolder, FOLDER);
      },
    });
    await createDirectConnection({ name: LOOSE, host: TARGETS.a.host, port: TARGETS.a.sshPort, credentialName: CREDENTIAL });
    // A local port forward through server-a, never started.
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, FORWARD);
    await pickConnectionKind(sel.connectionFormKindLocalForward);
    await fill(sel.connectionFormHopHost, TARGETS.a.host);
    await fill(sel.connectionFormHopPort, String(TARGETS.a.sshPort));
    await pickOption(sel.connectionFormHopCredential, CREDENTIAL);
    await fill(sel.connectionFormTargetHost, "127.0.0.1");
    await fill(sel.connectionFormTargetPort, "80");
    await fill(sel.connectionFormLocalPort, "18933");
    await saveConnectionForm();
    // A snippet.
    await navigateTo("snippets");
    await click(sel.addSnippetButton);
    await fill(sel.snippetFormName, SNIPPET);
    await fill(sel.snippetFormCommand, "uptime");
    await clickDialogFooterButton(sel.snippetFormSubmit);
    await waitForGone(sel.snippetForm);
    // A backup to list.
    await openSettingsTab("sync");
    await click(sel.backupCreate);
    await firstOf(sel.backupRow);
  });

  after(async () => {
    await closeAllTabs();
  });

  for (const view of VIEWS.filter((v) => !["Files", "Terminal tabs and panes"].includes(v.name))) {
    it(`offers every item's actions in its menu: ${view.name}`, async () => {
      expect(await sweep(view)).toEqual([]);
    });
  }

  describe("with a session open", () => {
    before(async () => {
      // Files, from the row's Browse files.
      await showConnections(sel.layoutToggleList);
      const row = await browser.$(sel.connectionRowByName(WEB));
      await (await buttonInRow(row, sel.connectionBrowse)).click();
      await panePath("remote");
      // A terminal tab split in two, for a pane's header.
      await showConnections(sel.layoutToggleList);
      await (await buttonInRow(row, sel.connectionRowConnectButton)).click();
      await (await browser.$(sel.terminalTabByName(WEB))).waitForExist({ timeout: 30_000 });
      await showConnections(sel.layoutToggleList);
      await (await buttonInRow(row, sel.connectionRowMoreButton)).click();
      await (await browser.$(`${sel.contextMenu} ${sel.connectionRowOpenInSplit}`)).click();
      await firstOf(sel.terminalPaneHeader);
    });

    for (const view of VIEWS.filter((v) => ["Files", "Terminal tabs and panes"].includes(v.name))) {
      it(`offers every item's actions in its menu: ${view.name}`, async () => {
        expect(await sweep(view)).toEqual([]);
      });
    }
  });
});
