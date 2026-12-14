/**
 * Spec 21: Folders.
 *
 * Connections filed from the form show in a tree of nested folders, which
 * opens and closes by click and by keyboard and remembers it, opens for a
 * search, takes a connection by drag or from the keyboard, and renames and
 * deletes a folder in one go. Port forwards stay out of the tree but keep
 * following their folder. Everything that changes is also read back from
 * `data.json`, since that is what Git Sync and backups carry.
 *
 * Other specs leave connections behind, all in no folder: this one looks at
 * its own folders and searches its own names when it needs them all on screen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  clickDialogFooterButton,
  closeAllTabs,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
  navigateTo,
  pickOption,
  rightClick,
  saveConnectionForm,
  textContentOf,
  typeIntoTerminal,
  waitForGone,
  waitForTerminalContains,
  rowAction,
  reveal,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const CREDENTIAL = "cred-21-folders";
const WEB = "conn-21-web";
const DB = "conn-21-db";
const LOOSE = "conn-21-loose";
const TUNNEL = "conn-21-tunnel";
/** All of the names above, and nothing another spec created. */
const OWN_NAMES = "conn-21-";

const PROD = "e2e21-prod";
const EU = `${PROD}/eu`;
const LIVE = "e2e21-live";

interface StoredData {
  connections: { name: string; folder?: string | null }[];
  settings: { connection_layout: string };
}

function dataFile(): string {
  const dir = currentTestDataDir();
  if (!dir) throw new Error("SSIX_DATA_DIR is not set");
  return join(dir, "data.json");
}

const readStored = () => JSON.parse(readFileSync(dataFile(), "utf8")) as StoredData;

function storedFolder(name: string): string | null {
  const found = readStored().connections.find((c) => c.name === name);
  if (!found) throw new Error(`No stored connection is named ${name}`);
  return found.folder ?? null;
}

const waitForStoredFolder = (name: string, folder: string | null) =>
  browser.waitUntil(() => storedFolder(name) === folder, {
    timeout: 10_000,
    timeoutMsg: `${name} should be stored in ${folder ?? "no folder"}`,
  });

const rowOf = (name: string) => browser.$(sel.connectionRowByName(name));
const folderOf = (path: string) => browser.$(sel.folderRow(path));

const waitForRow = async (name: string) =>
  (await rowOf(name)).waitForExist({ timeout: 10_000 });
const waitForNoRow = (name: string) => waitForGone(sel.connectionRowByName(name));

async function showTree(): Promise<void> {
  await navigateTo("connections");
  await click(sel.layoutToggleFolders);
  await (await browser.$(sel.folderTree)).waitForExist({ timeout: 10_000 });
}

const countOf = async (path: string) =>
  textContentOf(await (await folderOf(path)).$(sel.folderCount));

const levelOf = async (name: string) => (await rowOf(name)).getAttribute("aria-level");

const waitForExpanded = (path: string, expanded: boolean) =>
  browser.waitUntil(
    async () => (await (await folderOf(path)).getAttribute("aria-expanded")) === String(expanded),
    { timeout: 10_000, timeoutMsg: `${path} should be ${expanded ? "open" : "closed"}` },
  );

/** Focus a tree row, as the arrow keys or a click on it would leave it. */
const focusRow = async (selector: string) =>
  browser.execute((s: string) => document.querySelector<HTMLElement>(s)?.focus(), selector);

const waitForFocusOn = (selector: string) =>
  browser.waitUntil(
    () => browser.execute((s: string) => document.activeElement?.matches(s) ?? false, selector),
    { timeout: 10_000, timeoutMsg: `Focus should be on ${selector}` },
  );

/** A point on a row's name, clear of the buttons at its other end. */
const grabPoint = (selector: string) =>
  browser.execute((s: string) => {
    const element = document.querySelector<HTMLElement>(s);
    if (!element) throw new Error(`Nothing matches ${s}`);
    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.left + 30), y: Math.round(box.top + box.height / 2) };
  }, selector);

/** The tree with this spec's own rows on screen. Says how many terminal tabs are open. */
async function showOwnRows(): Promise<number> {
  await showTree();
  await fill(sel.connectionSearchInput, OWN_NAMES);
  await waitForRow(LOOSE);
  return browser.$$(sel.terminalTabCloseAny).length;
}

/** One mouse across calls: a new id would be another mouse, with no button down. */
const mouse = () =>
  browser.action("pointer", { id: "folders-mouse", parameters: { pointerType: "mouse" } });

async function dragRow(from: string, to: string): Promise<void> {
  const start = await grabPoint(from);
  const end = await grabPoint(to);
  await mouse()
    .move({ x: start.x, y: start.y })
    .down({ button: 0 })
    .move({ x: start.x + 20, y: start.y + 4, duration: 100 })
    .move({ x: end.x, y: end.y, duration: 200 })
    .up({ button: 0 })
    .perform();
}

/** Open a menu item that the menu has just offered, from the keyboard. */
async function chooseMenuItem(selector: string): Promise<void> {
  const item = await browser.$(selector);
  await item.waitForExist({ timeout: 10_000 });
  await browser.execute((node: HTMLElement) => node.focus(), item as unknown as HTMLElement);
  await browser.keys(["Enter"]);
}

/** Type a path into a folder field that may sit below the fold of the form. */
async function fillFolderField(path: string): Promise<void> {
  await reveal(sel.connectionFormFolder);
  await fill(sel.connectionFormFolder, path);
}

async function openFolderDialog(path: string, button: string, opens: string): Promise<void> {
  const action = await (await folderOf(path)).$(button);
  await action.waitForClickable({ timeout: 10_000 });
  await action.click();
  await (await browser.$(opens)).waitForExist({ timeout: 10_000 });
}

const openRename = (path: string) => openFolderDialog(path, sel.folderRename, sel.folderRenameInput);
const openDelete = (path: string) => openFolderDialog(path, sel.folderDelete, sel.folderDeleteDialog);

async function closeRenameWithEscape(): Promise<void> {
  await browser.keys(["Escape"]);
  await waitForGone(sel.folderRenameDialog);
}

const waitForTextIn = (selector: string, needle: string) =>
  browser.waitUntil(
    async () => {
      const element = await browser.$(selector);
      return (await element.isExisting()) && (await textContentOf(element)).includes(needle);
    },
    { timeout: 10_000, timeoutMsg: `${selector} should say ${needle}` },
  );

const createInFolder = (name: string, beforeSave?: () => Promise<void>) =>
  createDirectConnection({
    name,
    host: TARGETS.a.host,
    port: TARGETS.a.sshPort,
    credentialName: CREDENTIAL,
    beforeSave,
  });

describe("Folders", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await createPasswordCredential({
      name: CREDENTIAL,
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
  });

  after(async () => {
    await closeAllTabs();
    await navigateTo("connections");
    await click(sel.layoutToggleList);
  });

  describe("the form", () => {
    it("refuses a bad path inline and stores a good one in its one written form", async () => {
      await createInFolder(WEB, async () => {
        await fillFolderField("a/..");
        await waitForTextIn(sel.connectionFormFolderError, "cannot be named");
        await clickDialogFooterButton(sel.connectionFormSubmit);
        await waitForTextIn(sel.connectionFormError, "highlighted fields");

        await fillFolderField(` /${PROD}//eu/ `);
        await waitForGone(sel.connectionFormFolderError);
      });
      expect(storedFolder(WEB)).toBe(EU);
    });

    it("offers the folders that exist", async () => {
      await createInFolder(DB, async () => {
        await fillFolderField("e2e21");
        await click(sel.folderPickerOption(PROD));
        expect(await (await browser.$(sel.connectionFormFolder)).getValue()).toBe(PROD);
      });
      expect(storedFolder(DB)).toBe(PROD);
    });

    it("leaves a connection in no folder by default", async () => {
      await createInFolder(LOOSE);
      expect(storedFolder(LOOSE)).toBeNull();
    });

    it("does not offer the field for a forward, which keeps a folder it has", async () => {
      await navigateTo("connections");
      await click(sel.addConnectionButton);
      await fill(sel.connectionFormName, TUNNEL);
      await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
      await fillFolderField(EU);

      await pickOption(sel.connectionFormType, sel.connectionFormKindLocalForward);
      await waitForGone(sel.connectionFormFolder);
      await fill(sel.connectionFormHopHost, TARGETS.a.host);
      await fill(sel.connectionFormHopPort, String(TARGETS.a.sshPort));
      await pickOption(sel.connectionFormHopCredential, CREDENTIAL);
      await fill(sel.connectionFormTargetHost, "127.0.0.1");
      await fill(sel.connectionFormTargetPort, "22");
      await fill(sel.connectionFormLocalPort, "38921");
      await saveConnectionForm();
      expect(storedFolder(TUNNEL)).toBe(EU);
    });
  });

  describe("the tree", () => {
    it("is a stored layout that nests rows under counted folders", async () => {
      await showTree();
      await browser.waitUntil(() => readStored().settings.connection_layout === "folders", {
        timeout: 10_000,
        timeoutMsg: "save_settings should accept the folders layout for connections",
      });

      await waitForRow(WEB);
      // The forward filed under eu is neither a row nor counted.
      expect(await countOf(PROD)).toBe("2");
      expect(await countOf(EU)).toBe("1");
      expect(await levelOf(WEB)).toBe("3");
      expect(await levelOf(DB)).toBe("2");
      expect(await levelOf(LOOSE)).toBe("2");
      await (await browser.$(sel.folderNoFolder)).waitForExist({ timeout: 10_000 });
      expect(await (await rowOf(TUNNEL)).isExisting()).toBe(false);

      const more = await (await rowOf(DB)).$(sel.connectionRowMoreButton);
      expect(await more.isExisting()).toBe(true);
    });

    it("leaves the button of the row above under the pointer, though a row button's hint lies over it", async () => {
      await showTree();
      await waitForRow(WEB);
      await (await (await browser.$(sel.folderRow(EU))).$(sel.folderRename)).moveTo();
      await (await browser.$(sel.buttonHint)).waitForExist({ timeout: 5_000 });
      const through = await browser.execute(
        (hint: string, row: string, button: string) => {
          const box = document.querySelector(hint)?.parentElement;
          const upper = document.querySelector(row)?.querySelector<HTMLElement>(button);
          if (!box || !upper) return null;
          const at = upper.getBoundingClientRect();
          const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
          return { box: getComputedStyle(box).pointerEvents, hitsButton: !!hit && upper.contains(hit) };
        },
        sel.buttonHint,
        sel.folderRow(PROD),
        sel.folderRename,
      );
      expect(through).toEqual({ box: "none", hitsButton: true });
      // Away from the button, the hint goes.
      await (await browser.$(sel.folderRow(EU))).moveTo({ xOffset: -200, yOffset: 0 });
      await (await browser.$(sel.buttonHint)).waitForExist({ reverse: true, timeout: 5_000 });
    });

    it("closes and opens by click, and remembers it", async () => {
      await showTree();
      await click(sel.folderRow(EU));
      await waitForExpanded(EU, false);
      await waitForNoRow(WEB);

      await click(sel.layoutToggleList);
      await (await browser.$(sel.connectionList)).waitForExist({ timeout: 10_000 });
      await waitForRow(WEB);
      await click(sel.layoutToggleFolders);
      await waitForExpanded(EU, false);
      await waitForNoRow(WEB);

      // The layout saves after the UI switches, so a reload can land before it does.
      await browser.refresh();
      await waitForAppReady();
      await showTree();
      await waitForExpanded(EU, false);

      await click(sel.folderRow(EU));
      await waitForExpanded(EU, true);
      await waitForRow(WEB);
    });

    it("walks by keyboard", async () => {
      await showTree();
      await focusRow(sel.folderRow(PROD));

      await browser.keys(["ArrowRight"]);
      await waitForFocusOn(sel.folderRow(EU));
      await browser.keys(["ArrowLeft"]);
      await waitForExpanded(EU, false);
      await waitForNoRow(WEB);
      await browser.keys(["ArrowRight"]);
      await waitForExpanded(EU, true);
      await browser.keys(["ArrowDown"]);
      await waitForFocusOn(sel.connectionRowByName(WEB));
      await browser.keys(["ArrowLeft"]);
      await waitForFocusOn(sel.folderRow(EU));
      await browser.keys(["Enter"]);
      await waitForExpanded(EU, false);
      await browser.keys(["Enter"]);
      await waitForExpanded(EU, true);
      await browser.keys(["Home"]);
      await waitForFocusOn(sel.folderRow(PROD));

      // One tab stop: Tab leaves the tree, past every button on its rows.
      await browser.keys(["Tab"]);
      await browser.waitUntil(
        () =>
          browser.execute((tree: string) => !document.activeElement?.closest(tree), sel.folderTree),
        { timeout: 10_000, timeoutMsg: "Tab should leave the tree" },
      );
    });

    it("opens a closed folder for a search, then gives its state back", async () => {
      await showTree();
      await click(sel.folderRow(PROD));
      await waitForExpanded(PROD, false);
      await waitForNoRow(WEB);

      await fill(sel.connectionSearchInput, WEB);
      await waitForRow(WEB);
      await waitForNoRow(DB);
      await waitForGone(sel.folderNoFolder);
      expect(await countOf(PROD)).toBe("1");

      await click(sel.connectionSearchClear);
      await waitForExpanded(PROD, false);
      await waitForNoRow(WEB);
      expect(await countOf(PROD)).toBe("2");

      await click(sel.folderRow(PROD));
      await waitForExpanded(PROD, true);
    });

    it("connects from a row", async () => {
      await showTree();
      const connect = await (await rowOf(WEB)).$(sel.connectionRowConnectButton);
      await connect.waitForClickable({ timeout: 10_000 });
      await connect.click();
      await waitForTerminalContains("server-a:~$", 30_000);
      await typeIntoTerminal("whoami\n");
      await waitForTerminalContains(TARGETS.a.user, 10_000);
      await closeAllTabs();
    });

    it("gives way to the list for whoever needs a row that is folded away", async () => {
      await showTree();
      await click(sel.folderRow(PROD));
      await waitForExpanded(PROD, false);
      await waitForNoRow(DB);

      // What spec 02 does to reach a row.
      await ensureConnectionRowsLayout();
      await (await rowAction(await rowOf(DB), sel.connectionRowCloneButton)).click();
      await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
      await click(sel.connectionFormCancel);
      await waitForGone(sel.connectionForm);

      await showTree();
      await click(sel.folderRow(PROD));
      await waitForExpanded(PROD, true);
    });
  });

  describe("moving a connection", () => {
    it("drags a row onto a folder without opening a session", async () => {
      const tabs = await showOwnRows();

      await dragRow(sel.connectionRowByName(LOOSE), sel.folderRow(EU));
      await waitForStoredFolder(LOOSE, EU);
      await browser.waitUntil(async () => (await levelOf(LOOSE)) === "3", {
        timeout: 10_000,
        timeoutMsg: "The row should sit under the folder it was dropped on",
      });

      expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(tabs);
      await (await browser.$(sel.folderTree)).waitForDisplayed({ timeout: 10_000 });
      expect(await (await browser.$(sel.folderMoveError)).isExisting()).toBe(false);
      await click(sel.connectionSearchClear);
    });

    it("does not connect when a drag comes back to its own row", async () => {
      const tabs = await showOwnRows();

      await dragRow(sel.connectionRowByName(LOOSE), sel.connectionRowByName(LOOSE));
      await (await browser.$(sel.folderTree)).waitForDisplayed({ timeout: 10_000 });
      expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(tabs);
      expect(storedFolder(LOOSE)).toBe(EU);
      await click(sel.connectionSearchClear);
    });

    it("cancels a drag with Escape, which goes no further than the drag", async () => {
      const tabs = await showOwnRows();
      // A side panel to close, should Escape get that far.
      await (await rowAction(await rowOf(DB), sel.connectionRowEditButton)).click();
      await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });

      const start = await grabPoint(sel.connectionRowByName(LOOSE));
      const over = await grabPoint(sel.folderRow(PROD));
      await mouse()
        .move({ x: start.x, y: start.y })
        .down({ button: 0 })
        .move({ x: start.x + 20, y: start.y + 4, duration: 100 })
        .move({ x: over.x, y: over.y, duration: 200 })
        .perform(true);
      await (await browser.$(sel.folderDragChip)).waitForExist({ timeout: 10_000 });
      expect(await (await folderOf(PROD)).getAttribute("data-drop-target")).toBe("true");
      // Left to itself, this press would run a selection up into the search box.
      expect(await browser.execute(() => document.getSelection()?.type)).not.toBe("Range");

      await browser.keys(["Escape"]);
      await waitForGone(sel.folderDragChip);
      // Back on the row, where the release is also a click on it.
      await mouse().move({ x: start.x, y: start.y, duration: 100 }).up({ button: 0 }).perform();

      await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
      expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(tabs);
      expect(storedFolder(LOOSE)).toBe(EU);
      await click(sel.connectionFormCancel);
      await waitForGone(sel.connectionForm);
      await click(sel.connectionSearchClear);
    });

    it("drags a row out of its folder", async () => {
      await showTree();
      await waitForRow(LOOSE);
      await dragRow(sel.connectionRowByName(LOOSE), sel.folderNoFolder);
      await waitForStoredFolder(LOOSE, null);
      await browser.waitUntil(async () => (await levelOf(LOOSE)) === "2", {
        timeout: 10_000,
        timeoutMsg: "The row should sit in the no-folder section",
      });
    });

    it("moves with the picker, from the row's menu", async () => {
      await showOwnRows();
      await rightClick(sel.connectionRowByName(LOOSE));
      await click(sel.folderMoveMenuItem);

      await click(sel.folderPickerToggle);
      await click(sel.folderPickerOption(EU));
      expect(await (await browser.$(sel.folderMoveInput)).getValue()).toBe(EU);
      await clickDialogFooterButton(sel.folderMoveSubmit);
      await waitForGone(sel.folderMoveDialog);
      await waitForStoredFolder(LOOSE, EU);
      await click(sel.connectionSearchClear);
    });

    it("changes nothing when a drag ends back in the folder it started in", async () => {
      await showTree();
      await dragRow(sel.connectionRowByName(DB), sel.folderRow(PROD));
      await (await browser.$(sel.folderTree)).waitForDisplayed({ timeout: 10_000 });
      expect(storedFolder(DB)).toBe(PROD);
    });

    it("moves from the keyboard, and gives focus back", async () => {
      await showOwnRows();
      await focusRow(sel.connectionRowByName(LOOSE));
      await browser.keys(["Shift", "F10"]);
      await chooseMenuItem(sel.folderMoveMenuItem);

      await waitForFocusOn(sel.folderMoveInput);
      await fill(sel.folderMoveInput, PROD);
      await browser.keys(["Enter"]);
      await waitForGone(sel.folderMoveDialog);
      await waitForStoredFolder(LOOSE, PROD);
      await waitForFocusOn(sel.connectionRowByName(LOOSE));
      await click(sel.connectionSearchClear);
    });
  });

  describe("a folder", () => {
    it("is renamed from the keyboard through its menu", async () => {
      await showTree();
      await focusRow(sel.folderRow(PROD));
      await browser.keys(["Shift", "F10"]);
      await chooseMenuItem(sel.folderRenameMenuItem);
      await waitForFocusOn(sel.folderRenameInput);
      await closeRenameWithEscape();
    });

    it("refuses a rename into itself, and warns of a merge", async () => {
      await showTree();
      await openRename(PROD);
      await fill(sel.folderRenameInput, `${PROD}/inner`);
      await clickDialogFooterButton(sel.folderRenameSubmit);
      await waitForTextIn(sel.folderRenameError, "cannot move inside itself");
      expect(storedFolder(DB)).toBe(PROD);
      await closeRenameWithEscape();

      await openRename(EU);
      await fill(sel.folderRenameInput, PROD);
      await waitForTextIn(sel.folderRenamePreview, "merge");
      await closeRenameWithEscape();
    });

    it("renames in one go, subfolders and forwards included", async () => {
      await showTree();
      await openRename(PROD);
      await fill(sel.folderRenameInput, LIVE);
      await clickDialogFooterButton(sel.folderRenameSubmit);
      await (await folderOf(LIVE)).waitForExist({ timeout: 10_000 });
      await waitForGone(sel.folderRow(PROD));

      expect(storedFolder(WEB)).toBe(`${LIVE}/eu`);
      expect(storedFolder(DB)).toBe(LIVE);
      expect(storedFolder(LOOSE)).toBe(LIVE);
      expect(storedFolder(TUNNEL)).toBe(`${LIVE}/eu`);
      await waitForRow(WEB);
    });

    it("deletes after saying how many it moves, and keeps every connection", async () => {
      await showTree();
      await openDelete(`${LIVE}/eu`);
      await waitForTextIn(sel.folderDeleteContents, "1 connection and 1 port forward");
      await waitForTextIn(sel.folderDeleteDialog, `to ${LIVE}.`);
      await clickDialogFooterButton(sel.folderDeleteConfirm);
      await waitForGone(sel.folderRow(`${LIVE}/eu`));

      expect(storedFolder(WEB)).toBe(LIVE);
      expect(storedFolder(TUNNEL)).toBe(LIVE);
      await waitForRow(WEB);

      await openDelete(LIVE);
      await waitForTextIn(sel.folderDeleteContents, "3 connections and 1 port forward");
      await waitForTextIn(sel.folderDeleteDialog, "out of any folder");
      await clickDialogFooterButton(sel.folderDeleteConfirm);
      await waitForGone(sel.folderRow(LIVE));

      for (const name of [WEB, DB, LOOSE, TUNNEL]) expect(storedFolder(name)).toBeNull();
      await waitForRow(DB);
    });

    it("leaves the forward in the Port Forwards view throughout", async () => {
      await navigateTo("forwards");
      await (await browser.$(sel.forwardRowByName(TUNNEL))).waitForExist({ timeout: 10_000 });
    });
  });

  describe("in a small window, beside a panel", () => {
    let usual: { width: number; height: number };

    before(async () => {
      usual = await browser.getWindowSize();
      await browser.setWindowSize(800, 600);
    });

    after(async () => {
      await browser.setWindowSize(usual.width, usual.height);
    });

    const listLayouts = [
      { layout: "list", toggle: sel.layoutToggleList },
      { layout: "folders", toggle: sel.layoutToggleFolders },
    ];

    for (const { layout, toggle } of listLayouts) {
      it(`keeps the header's buttons in view and a name readable in the ${layout} layout`, async () => {
        await navigateTo("connections");
        await click(toggle);
        await waitForRow(LOOSE);
        await click(sel.addConnectionButton);
        await (await browser.$(sel.connectionFormCancel)).waitForExist({ timeout: 10_000 });

        const fit = await browser.execute(
          (buttons: string[], row: string) => {
            const view = document.querySelector("main")!.getBoundingClientRect();
            const name = document.querySelector(row)!.querySelector("span.truncate")!;
            return {
              cutOff: buttons.filter((button) => {
                const box = document.querySelector(button)!.getBoundingClientRect();
                return box.left < view.left || box.right > view.right;
              }),
              nameCut: name.scrollWidth > name.clientWidth,
            };
          },
          [sel.importConfigButton, sel.addConnectionButton, sel.addConnectionMore],
          sel.connectionRowByName(LOOSE),
        );
        expect(fit).toEqual({ cutOff: [], nameCut: false });

        await click(sel.connectionFormCancel);
        await waitForGone(sel.connectionFormCancel);
      });
    }
  });

  describe("stored data from elsewhere", () => {
    it("repairs a path outside the rules instead of refusing to load", async () => {
      const data = readStored();
      const db = data.connections.find((c) => c.name === DB);
      if (!db) throw new Error(`No stored connection is named ${DB}`);
      db.folder = "e2e21-synced/../repaired";
      writeFileSync(dataFile(), JSON.stringify(data, null, 2));

      await browser.refresh();
      await waitForAppReady();
      await showTree();
      await (await folderOf("e2e21-synced/repaired")).waitForExist({ timeout: 10_000 });
      await waitForRow(DB);
      await waitForGone(sel.connectionsLoadError);
    });
  });
});
