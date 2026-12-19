/**
 * Spec 17: the Files view (SFTP), direct and through a jump host.
 *
 * Two panes against server-a: folder and file operations, transfers both
 * ways (with overwrite, drag, cancel, a queue and folder modes), recursive
 * delete past a symlink, what may not be deleted, dialogs that end with their
 * connection, and edit in place with a change on the server. Local paths are
 * shared with the app, which runs on the same machine as this runner.
 *
 * An external editor cannot be driven from here, so the edit tests write to
 * the temporary copy the panel names, as an editor would. Files dropped from
 * the desktop cannot be simulated through WebDriver either; unit tests cover
 * that path.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  buttonInRow,
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
  navigateTo,
  openRunPanel,
  pickConnectionKind,
  pickOption,
  rightClick,
  rowAction,
  saveConnectionForm,
  textContentOf,
  waitForGone,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";
import {
  clearTransfers,
  goTo,
  nothingMatches,
  paneIs,
  panePath,
  pick,
  refreshPane,
  rowAppears,
  rowGoes,
  rowNames,
  waitForTransfer,
  type Side,
} from "../helpers/files.js";

const SPARSE_BYTES = 2 * 1024 * 1024 * 1024;
const REMOTE_DIR = `ssix-17-${process.pid}`;

let workDir: string;
let uploads: string;
let downloads: string;
/** The login folder, which the delete tests must name rather than infer. */
let remoteHome: string;

async function openFolder(side: Side, name: string): Promise<void> {
  const before = await panePath(side);
  await pick(side, name);
  await browser.keys(["Enter"]);
  await paneIs(side, `${before === "/" ? "" : before}/${name}`);
}

/** The focused row, waited for: a folder opened from the keyboard moves it there. */
async function focusIsOn(name: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        () => (document.activeElement as HTMLElement | null)?.dataset.name ?? null,
      )) === name,
    { timeout: 30_000, timeoutMsg: `The focus never reached row ${name}` },
  );
}

/** A row's field focuses itself a moment after it shows: keys pressed before go elsewhere. */
async function rowFieldFocused(selector: string): Promise<void> {
  await browser.waitUntil(
    async () => browser.execute((s: string) => document.activeElement === document.querySelector(s), selector),
    { timeout: 10_000, timeoutMsg: `${selector} never took the focus` },
  );
}

/**
 * Type over what a row's field holds, which it shows picked (a name with no extension,
 * or a mode), as a user does. Not `fill`: WebDriver's clear blurs the field, which React
 * still sees unchanged, and an unchanged field closes. Nor `browser.keys`: in the runner
 * it loses a key typed over the selection.
 */
async function typeInRowField(selector: string, text: string): Promise<void> {
  await rowFieldFocused(selector);
  await (await browser.$(selector)).addValue(text);
}

async function copyAndFinish(side: Side, name: string): Promise<void> {
  await pick(side, name);
  await click(sel.filesTransfer(side));
  await waitForTransfer(name, "done");
  await clearTransfers();
}

/** Bring a file down to a fresh folder and return its bytes. */
async function downloaded(name: string): Promise<Buffer> {
  const home = await panePath("local");
  const dir = mkdtempSync(join(downloads, "get-"));
  await goTo("local", dir);
  await copyAndFinish("remote", name);
  await goTo("local", home);
  return readFileSync(join(dir, name));
}

/** How high a row is drawn: a field opened in it must not change that, or the rows under it move. */
async function rowHeight(side: Side, name: string): Promise<number> {
  return browser.execute(
    (s: string) => document.querySelector<HTMLElement>(s)!.getBoundingClientRect().height,
    sel.fileRow(side, name),
  );
}

async function makeFolder(side: Side, name: string, { fromMenu = false } = {}): Promise<void> {
  if (fromMenu) {
    // The folder's menu, a right-click beside the rows, has New folder… too.
    await rightClick(sel.filesList(side));
    await click(sel.filesFolderMenuMkdir);
  } else {
    await click(sel.filesMkdir(side));
  }
  await fill(sel.filesNameInput, name);
  await click(sel.filesNameSubmit);
  await rowAppears(side, name);
}

async function deleteRow(side: Side, name: string): Promise<void> {
  await pick(side, name);
  await click(sel.filesDelete(side));
  await click(sel.filesDeleteConfirm);
  await rowGoes(side, name);
}

/** A new connection's form, reaching server-c through server-a. */
async function fillThroughServerA(name: string, kind: string): Promise<void> {
  await navigateTo("connections");
  await click(sel.addConnectionButton);
  await fill(sel.connectionFormName, name);
  await pickConnectionKind(kind);
  await fill(sel.connectionFormHopHost, TARGETS.a.host);
  await fill(sel.connectionFormHopPort, String(TARGETS.a.sshPort));
  await pickOption(sel.connectionFormHopCredential, "cred-17-a");
  await fill(sel.connectionFormTargetHost, "server-c");
  await fill(sel.connectionFormTargetPort, "22");
}

async function backToFiles(): Promise<void> {
  await click(sel.navFiles);
  await (await browser.$(sel.filesPane("remote"))).waitForExist({ timeout: 10_000 });
}

/**
 * Run a line of shell on server-a, in the Run panel: the Files view cannot
 * make a symlink, and the panel takes the line whole where a terminal takes it
 * one key at a time.
 */
async function onServer(line: string): Promise<void> {
  await openRunPanel("conn-17-a");
  await fill(sel.commandBody, line);
  await click(sel.runWhereResults);
  await click(sel.scriptRun);
  const done = await browser.$(`${sel.scriptResultByName("conn-17-a")}[data-status="success"]`);
  await done.waitForExist({ timeout: 30_000, timeoutMsg: `The server never ran: ${line}` });
  await browser.keys(["Escape"]);
  await waitForGone(sel.runPanel);
  await backToFiles();
}

/** Fail unless nothing but `expected` is in the folder: no partials. */
function expectExactly(dir: string, expected: string[]): void {
  expect(readdirSync(dir).sort()).toEqual([...expected].sort());
}

/** The temporary copy the open edit panel names. */
let tempPath = "";

async function changeCopy(content: string): Promise<void> {
  writeFileSync(tempPath, content);
  const save = await browser.$(sel.filesEditSave);
  await save.waitForClickable({
    timeout: 15_000,
    timeoutMsg: "Upload never became available after the copy changed",
  });
}

async function waitForUploaded(): Promise<void> {
  const status = await browser.$(sel.filesEditStatus);
  await browser.waitUntil(async () => (await status.getText()).startsWith("Uploaded"), {
    timeout: 30_000,
    timeoutMsg: "The edit was never uploaded",
  });
}

describe("Files view (SFTP)", () => {
  before(async () => {
    await waitForServers(["a"]);
    workDir = realpathSync(mkdtempSync(join(tmpdir(), "ssix-17-")));
    uploads = join(workDir, "uploads");
    downloads = join(workDir, "downloads");
    mkdirSync(uploads);
    mkdirSync(downloads);

    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-17-a",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createDirectConnection({
      name: "conn-17-a",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-17-a",
    });
  });

  after(async () => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("opens a connection from its row's Browse files button", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-17-a"));
    await row.waitForExist({ timeout: 10_000 });
    // Nothing open in Files yet: its sidebar button leads nowhere.
    expect(await (await browser.$(sel.navFiles)).getAttribute("aria-disabled")).toBe("true");
    await (await buttonInRow(row, sel.connectionBrowse)).click();

    const status = await browser.$(sel.filesStatus);
    await browser.waitUntil(async () => (await status.getAttribute("data-state")) === "connected", {
      timeout: 60_000,
      timeoutMsg: "The Files view never connected",
    });
    remoteHome = await panePath("remote");
    expect(remoteHome).toBe(`/home/${TARGETS.a.user}`);
    await browser.waitUntil(
      async () => (await textContentOf(await browser.$(sel.filesSubtitle("remote")))).includes(`${TARGETS.a.user}@`),
      { timeout: 10_000, timeoutMsg: "Remote never named the server" },
    );
    // Opened for one server: its pane alone, with Download to… and Upload here… in its menus.
    await nothingMatches(sel.filesPane("local"), "Browse files showed the Local pane");
    await (await browser.$(sel.filesUploadHere)).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.filesUploadFolderHere)).waitForExist({ timeout: 10_000 });
    await click(sel.filesShowLocal);
    expect(await panePath("local")).toMatch(/^\//);
  });

  it("offers neither the row action nor the picker for a forward", async () => {
    await fillThroughServerA("forward-17", sel.connectionFormKindLocalForward);
    await fill(sel.connectionFormLocalPort, "23417");
    await saveConnectionForm();

    await navigateTo("forwards");
    const forwardRow = await browser.$(sel.forwardRowByName("forward-17"));
    await forwardRow.waitForExist({ timeout: 10_000 });
    expect(await (await forwardRow.$(sel.browseFilesButton)).isExisting()).toBe(false);

    // Wherever else a forward is listed, it has no such action either.
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const forwardInList = await browser.$(sel.connectionRowByName("forward-17"));
    expect(await (await forwardInList.$(sel.connectionBrowse)).isExisting()).toBe(false);
    await rowAction(forwardInList, sel.connectionRowEditButton);
    expect(await (await browser.$(`[role="menu"] ${sel.browseFilesButton}`)).isExisting()).toBe(false);
    await browser.keys("Escape");

    await backToFiles();
    await click(sel.filesConnectionSelect);
    const listed = await browser.$('[role="option"][data-name="conn-17-a"]');
    await listed.waitForExist({ timeout: 10_000 });
    const forward = await browser.$('[role="option"][data-name="forward-17"]');
    expect(await forward.isExisting()).toBe(false);
    await browser.keys(["Escape"]);
  });

  it("creates, renames and changes the mode of a folder", async () => {
    await makeFolder("remote", REMOTE_DIR);
    await makeFolder("remote", `${REMOTE_DIR}-old`, { fromMenu: true });

    await pick("remote", `${REMOTE_DIR}-old`);
    const high = await rowHeight("remote", `${REMOTE_DIR}-old`);
    await click(sel.filesRename("remote"));
    // In the row itself: no panel opens.
    const renaming = `${sel.fileRow("remote", `${REMOTE_DIR}-old`)} ${sel.filesRenameInput}`;
    await (await browser.$(renaming)).waitForExist({ timeout: 10_000 });
    // And the row stays as high as it was, so nothing under it moves.
    expect(await rowHeight("remote", `${REMOTE_DIR}-old`)).toBe(high);
    expect(await (await browser.$('[data-testid="files-name-dialog"]')).isExisting()).toBe(false);
    await typeInRowField(sel.filesRenameInput, `${REMOTE_DIR}-new`);
    await browser.keys(["Enter"]);
    await rowAppears("remote", `${REMOTE_DIR}-new`);
    // The keys go on from the renamed row.
    await focusIsOn(`${REMOTE_DIR}-new`);
    await rowGoes("remote", `${REMOTE_DIR}-old`);

    // Spaces at a name's ends are part of it, and an unchanged name renames nothing.
    const spaced = ` ${REMOTE_DIR}-spaced `;
    await makeFolder("remote", spaced);
    await pick("remote", spaced);
    await click(sel.filesRename("remote"));
    const unchanged = await browser.$(sel.filesRenameInput);
    await unchanged.waitForExist({ timeout: 10_000 });
    expect(await unchanged.getValue()).toBe(spaced);
    await rowFieldFocused(sel.filesRenameInput);
    await browser.keys(["Enter"]);
    await nothingMatches(sel.filesRenameInput, "Renaming to the same name stayed open");
    await rowAppears("remote", spaced);
    await deleteRow("remote", spaced);

    await pick("remote", `${REMOTE_DIR}-new`);
    await click(sel.filesChmod("remote"));
    await (await browser.$(`${sel.fileRow("remote", `${REMOTE_DIR}-new`)} ${sel.filesChmodInput}`)).waitForExist({
      timeout: 10_000,
    });
    expect(await rowHeight("remote", `${REMOTE_DIR}-new`)).toBe(high);
    await typeInRowField(sel.filesChmodInput, "750");
    await browser.keys(["Enter"]);
    await nothingMatches(sel.filesChmodInput, "The mode field stayed open");
    const row = await rowAppears("remote", `${REMOTE_DIR}-new`);
    await browser.waitUntil(async () => (await row.getAttribute("data-mode")) === "750", {
      timeout: 15_000,
      timeoutMsg: "The mode never changed",
    });
  });

  it("shows the folder still listed when a typed one does not open", async () => {
    const shown = await panePath("remote");
    await fill(sel.filesPath("remote"), `${shown}/${REMOTE_DIR}-missing`);
    await browser.keys(["Enter"]);
    await (await browser.$(sel.filesError("remote"))).waitForExist({ timeout: 30_000 });
    expect(await (await browser.$(sel.filesPath("remote"))).getValue()).toBe(shown);
    // Nothing to try again, since the folder listed is fine: the refusal is only dismissed.
    expect(await (await browser.$(sel.filesErrorRetry("remote"))).isExisting()).toBe(false);
    await click(sel.filesErrorDismiss("remote"));
    await nothingMatches(sel.filesError("remote"), "Dismiss left the refusal on screen");
    expect(await panePath("remote")).toBe(shown);
  });

  it("refuses a mode that is not octal", async () => {
    await pick("remote", `${REMOTE_DIR}-new`);
    await click(sel.filesChmod("remote"));
    await (await browser.$(sel.filesChmodInput)).waitForExist({ timeout: 10_000 });
    await typeInRowField(sel.filesChmodInput, "999");
    await browser.keys(["Enter"]);
    const refusal = await browser.$(sel.filesChmodError);
    await refusal.waitForExist({ timeout: 10_000 });
    expect(await refusal.getText()).toContain("octal");
    await browser.keys(["Escape"]);
    await nothingMatches(sel.filesChmodInput, "Escape left the mode field open");
    const row = await rowAppears("remote", `${REMOTE_DIR}-new`);
    expect(await row.getAttribute("data-mode")).toBe("750");
  });

  it("filters, hides dot names, sorts by size and renames with F2", async () => {
    writeFileSync(join(uploads, ".hidden-e2e"), "x");
    writeFileSync(join(uploads, "small-e2e.txt"), "x");
    writeFileSync(join(uploads, "large-e2e.txt"), "x".repeat(4096));
    await goTo("local", uploads);
    await rowAppears("local", ".hidden-e2e");

    // Each pane has its own: hiding them here leaves the server's pane showing its own.
    const shows = async (side: Side) =>
      (await browser.$(sel.filesHidden(side))).getAttribute("aria-pressed");
    await click(sel.filesHidden("local"));
    await rowGoes("local", ".hidden-e2e");
    expect(await shows("remote")).toBe("true");
    await click(sel.filesHidden("remote"));
    await browser.waitUntil(async () => (await shows("remote")) === "false", {
      timeout: 5_000,
      timeoutMsg: "The server's pane never hid its dot names",
    });
    expect(await shows("local")).toBe("false");
    // Each choice is a saved setting of its own.
    const savedChoices = () => {
      const { settings } = JSON.parse(readFileSync(join(currentTestDataDir() ?? "", "data.json"), "utf8"));
      return [settings.files_show_hidden, settings.files_show_hidden_remote];
    };
    await browser.waitUntil(async () => savedChoices().join() === "false,false", {
      timeout: 5_000,
      timeoutMsg: "Both panes' hidden files choices should be saved",
    });
    await click(sel.filesHidden("local"));
    await rowAppears("local", ".hidden-e2e");
    expect(await shows("remote")).toBe("false");
    await browser.waitUntil(async () => savedChoices().join() === "true,false", {
      timeout: 5_000,
      timeoutMsg: "This computer's choice should be saved without the server pane's",
    });
    await click(sel.filesHidden("remote"));

    // By name the large file comes first; smallest first puts it after, largest first back before.
    const largeFirst = async () => {
      const names = await rowNames("local");
      return names.indexOf("large-e2e.txt") < names.indexOf("small-e2e.txt");
    };
    await click(sel.filesSort("size", "local"));
    await browser.waitUntil(async () => !(await largeFirst()), {
      timeout: 10_000,
      timeoutMsg: "Smallest first never put the small file above the large one",
    });
    await click(sel.filesSort("size", "local"));
    await browser.waitUntil(largeFirst, {
      timeout: 10_000,
      timeoutMsg: "Largest first never put the large file above the small one",
    });
    await click(sel.filesSort("name", "local"));

    await fill(sel.filesFilter("local"), "small-e2e");
    await rowGoes("local", "large-e2e.txt");
    await browser.keys(["ArrowDown"]);
    await focusIsOn("small-e2e.txt");
    await browser.keys(["F2"]);
    const name = await browser.$(sel.filesRenameInput);
    await name.waitForExist({ timeout: 10_000 });
    expect(await name.getValue()).toBe("small-e2e.txt");
    await rowFieldFocused(sel.filesRenameInput);
    await browser.keys(["Escape"]);
    await nothingMatches(sel.filesRenameInput, "The rename field stayed open");
    // Back on the row, for the keys to go on from there.
    await focusIsOn("small-e2e.txt");
    // Escape in the filter clears it (a WebDriver clear may not reach React).
    await click(sel.filesFilter("local"));
    await browser.keys(["Escape"]);
    await rowAppears("local", "large-e2e.txt");
    for (const name of [".hidden-e2e", "small-e2e.txt", "large-e2e.txt"]) rmSync(join(uploads, name));
    await refreshPane("local");
    await rowGoes("local", "large-e2e.txt");
  });

  it("uploads and downloads a file byte for byte", async () => {
    await openFolder("remote", REMOTE_DIR);
    const payload = Buffer.from([0, 1, 2, 255, 10, 13, 10, 0, 7]);
    writeFileSync(join(uploads, "round.bin"), payload);
    await goTo("local", uploads);

    // A file this small is done at once: its row still shows a bar, full.
    await pick("local", "round.bin");
    await click(sel.filesTransfer("local"));
    await waitForTransfer("round.bin", "done");
    expect(await (await browser.$(sel.filesTransferProgress("round.bin"))).getAttribute("aria-valuenow")).toBe("100");
    await clearTransfers();
    await rowAppears("remote", "round.bin");
    expect((await downloaded("round.bin")).equals(payload)).toBe(true);
  });

  it("creates an empty file, and refuses a name already there", async () => {
    await click(sel.filesMkfile("remote"));
    await fill(sel.filesNameInput, "round.bin");
    await click(sel.filesNameSubmit);
    const refusal = await browser.$('[data-testid="files-name-dialog"] [role="alert"]');
    await refusal.waitForExist({ timeout: 10_000 });
    expect(await refusal.getText()).toContain("already exists");
    await fill(sel.filesNameInput, "empty-e2e.txt");
    await click(sel.filesNameSubmit);
    await rowAppears("remote", "empty-e2e.txt");
    expect(await textContentOf(await browser.$(sel.fileRowSize("remote", "empty-e2e.txt")))).toBe("0 B");
    await deleteRow("remote", "empty-e2e.txt");
  });

  it("keeps a file's modification time both ways", async () => {
    // The remote pane is still in REMOTE_DIR from the step before.
    const source = join(uploads, "dated.txt");
    writeFileSync(source, "from 2001");
    // 2001-09-09T01:46:40Z, in seconds.
    utimesSync(source, 1_000_000_000, 1_000_000_000);
    await goTo("local", uploads);
    // The pane may already show this folder, listed before the file existed.
    await refreshPane("local");
    await rowAppears("local", "dated.txt");

    await copyAndFinish("local", "dated.txt");
    const row = await rowAppears("remote", "dated.txt");
    // The Modified column, in the app's locale: the year is enough.
    await browser.waitUntil(async () => (await textContentOf(row)).includes("2001"), {
      timeoutMsg: "The uploaded file did not keep its 2001 date",
    });

    const home = await panePath("local");
    const dir = mkdtempSync(join(downloads, "dated-"));
    await goTo("local", dir);
    await copyAndFinish("remote", "dated.txt");
    await goTo("local", home);
    expect(statSync(join(dir, "dated.txt")).mtimeMs).toBe(1_000_000_000_000);
  });

  it("asks before replacing, and leaves the file alone on no", async () => {
    writeFileSync(join(uploads, "round.bin"), "second version\n");
    await pick("local", "round.bin");
    await click(sel.filesTransfer("local"));
    const cancel = await browser.$(sel.filesConflictSkip);
    await cancel.waitForClickable({ timeout: 30_000 });
    const question = await textContentOf(await browser.$(sel.filesConflict));
    expect(question).toContain("is already on conn-17-a");
    await cancel.click();
    await cancel.waitForExist({ timeout: 10_000, reverse: true });
    expect((await downloaded("round.bin")).toString()).not.toContain("second version");

    await pick("local", "round.bin");
    await click(sel.filesTransfer("local"));
    await click(sel.filesConflictReplace);
    await waitForTransfer("round.bin", "done");
    await clearTransfers();
    expect((await downloaded("round.bin")).toString()).toBe("second version\n");
  });

  it("copies a folder, skipping the symlinks inside it", async () => {
    const tree = join(uploads, "tree");
    mkdirSync(join(tree, "inner"), { recursive: true });
    writeFileSync(join(tree, "inner", "deep.txt"), "deep\n");
    chmodSync(join(tree, "inner"), 0o700);
    writeFileSync(join(workDir, "outside.txt"), "outside\n");
    symlinkSync(join(workDir, "outside.txt"), join(tree, "link.txt"));
    await refreshPane("local");

    await copyAndFinish("local", "tree");
    // Added up on request: inner/deep.txt, as the link was not copied.
    await pick("remote", "tree");
    await browser.keys(["Shift", "F10"]);
    await click(sel.sidebarMenuItem("Calculate size"));
    await browser.waitUntil(
      async () => (await textContentOf(await browser.$(sel.fileRowSize("remote", "tree")))) === "5 B",
      { timeout: 30_000, timeoutMsg: "The folder's size never showed" },
    );
    await openFolder("remote", "tree");
    const inner = await rowAppears("remote", "inner");
    expect(await rowNames("remote")).toEqual(["inner"]);
    // Only the permission bits: a new folder under a setgid one gets that bit
    // from the server's file system.
    const innerMode = Number.parseInt((await inner.getAttribute("data-mode")) ?? "", 8);
    expect(innerMode & 0o777).toBe(0o700);
    // Opened with Enter, a folder keeps the focus in the list, and Backspace
    // goes back up onto the folder left.
    await openFolder("remote", "inner");
    await rowAppears("remote", "deep.txt");
    await focusIsOn("deep.txt");
    await browser.keys(["Backspace"]);
    await focusIsOn("inner");
    await browser.keys(["Backspace"]);
    await focusIsOn("tree");
    // Above the first row, the parent folder: Up, then Enter.
    await openFolder("remote", "tree");
    await focusIsOn("inner");
    await browser.keys(["ArrowUp"]);
    await browser.waitUntil(
      async () => (await browser.execute(() => document.activeElement?.getAttribute("data-testid"))) === "files-up-remote",
      { timeout: 5_000, timeoutMsg: "Up from the first row did not reach the parent folder's row" },
    );
    await browser.keys(["Enter"]);
    await focusIsOn("tree");

    // And back again: a private folder stays private on this side too.
    const home = await panePath("local");
    const dir = mkdtempSync(join(downloads, "tree-"));
    await goTo("local", dir);
    await copyAndFinish("remote", "tree");
    expect(statSync(join(dir, "tree", "inner")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(dir, "tree", "inner", "deep.txt"), "utf8")).toBe("deep\n");
    await goTo("local", home);
  });

  it("copies more files at once than run at a time", async () => {
    const names = Array.from({ length: 8 }, (_, i) => `many-${i}.txt`);
    for (const name of names) writeFileSync(join(uploads, name), `${name}\n`);
    await refreshPane("local");

    // An arrow moves the selection; with Shift it stretches it.
    await pick("local", names[0]);
    for (const _name of names.slice(1)) {
      await browser.keys(["Shift", "ArrowDown"]);
    }
    const footer = await browser.$(sel.filesFooter("local"));
    await browser.waitUntil(async () => (await footer.getText()).includes("8 selected"), {
      timeout: 5_000,
      timeoutMsg: "The files were never all selected",
    });

    await click(sel.filesTransfer("local"));
    for (const name of names) await waitForTransfer(name, "done");
    await clearTransfers();
    await refreshPane("remote");
    await browser.waitUntil(
      async () => {
        const listed = await rowNames("remote");
        return names.every((name) => listed.includes(name));
      },
      { timeout: 30_000, timeoutMsg: "Not every queued file reached the server" },
    );
    expect((await rowNames("remote")).filter((n) => n.startsWith(".ssix-part-"))).toEqual([]);
    expect((await downloaded(names[7])).toString()).toBe(`${names[7]}\n`);
  });

  it("copies by dragging a row onto the other pane", async () => {
    writeFileSync(join(uploads, "dragged.txt"), "dragged\n");
    await refreshPane("local");
    const row = await rowAppears("local", "dragged.txt");
    await row.scrollIntoView({ block: "center" });
    const target = await browser.$('[data-testid="files-list-remote"]');
    const from = await browser.execute(
      (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        // On the name: the rest of the row starts a rectangle that picks rows.
        return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) };
      },
      row as unknown as HTMLElement,
    );
    const to = await browser.execute(
      (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 10) };
      },
      target as unknown as HTMLElement,
    );
    await browser
      .action("pointer", { parameters: { pointerType: "mouse" } })
      .move({ x: from.x, y: from.y })
      .down({ button: 0 })
      .move({ x: from.x + 20, y: from.y + 4, duration: 100 })
      .move({ x: to.x, y: to.y, duration: 200 })
      .up({ button: 0 })
      .perform();

    await waitForTransfer("dragged.txt", "done");
    await clearTransfers();
    await rowAppears("remote", "dragged.txt");
    expect((await downloaded("dragged.txt")).toString()).toBe("dragged\n");
  });

  it("goes through a folder of more rows than it draws, and follows one renamed far away", async () => {
    const dir = mkdtempSync(join(uploads, "long-"));
    for (let i = 0; i < 1200; i++) writeFileSync(join(dir, `row-${String(i).padStart(4, "0")}`), "");
    await goTo("local", dir);
    await rowAppears("local", "row-0000");
    expect((await rowNames("local")).length).toBeLessThan(500);
    await click(sel.fileRow("local", "row-0000"));
    await browser.keys(["End"]);
    await focusIsOn("row-1199");
    await browser.keys(["Home"]);
    await focusIsOn("row-0000");
    await browser.keys(["F2"]);
    await typeInRowField(sel.filesRenameInput, "zzz-far");
    await browser.keys(["Enter"]);
    await focusIsOn("zzz-far");
    await goTo("local", uploads);
    rmSync(dir, { recursive: true });
  });

  it("picks the rows under a rectangle dragged from a row's empty part", async () => {
    const dir = mkdtempSync(join(uploads, "band-"));
    for (const name of ["band-1.txt", "band-2.txt", "band-3.txt"]) writeFileSync(join(dir, name), "x");
    await goTo("local", dir);
    const middleOf = (name: string) =>
      browser.execute(
        (s: string) => {
          const r = document.querySelector<HTMLElement>(s)!.getBoundingClientRect();
          return { x: Math.round(r.right - 40), y: Math.round(r.top + r.height / 2) };
        },
        sel.fileRow("local", name),
      );
    await rowAppears("local", "band-3.txt");
    const from = await middleOf("band-1.txt");
    const to = await middleOf("band-2.txt");
    // Held down: the rectangle shows, and the rows it touches are picked as it goes.
    await browser
      .action("pointer", { parameters: { pointerType: "mouse" } })
      .move({ x: from.x, y: from.y })
      .down({ button: 0 })
      .move({ x: from.x - 60, y: to.y, duration: 200 })
      .perform(true);
    expect(await (await browser.$(sel.filesBand("local"))).isDisplayed()).toBe(true);
    const selected = (name: string) =>
      browser.execute(
        (s: string) => document.querySelector<HTMLElement>(s)?.getAttribute("aria-current") === "true",
        sel.fileRow("local", name),
      );
    await browser.waitUntil(async () => (await selected("band-1.txt")) && (await selected("band-2.txt")), {
      timeout: 5_000,
      timeoutMsg: "The rectangle did not pick the two rows it covers",
    });
    expect(await selected("band-3.txt")).toBe(false);
    // Taken below and right of the list, past three short rows: the rectangle stops at
    // the list's edges, so the list has nothing more to scroll, either way.
    // The list reaches almost to the window's bottom: the pointer goes as far as the window lets it.
    const edge = await browser.execute((s: string) => {
      const box = document.querySelector<HTMLElement>(s)!.getBoundingClientRect();
      return { right: box.right, bottom: box.bottom, window: window.innerHeight };
    }, sel.filesList("local"));
    for (const step of [1, 2, 3, 4]) {
      await browser
        .action("pointer", { parameters: { pointerType: "mouse" } })
        .move({
          x: Math.round(edge.right + 10 * step),
          y: Math.round(Math.min(edge.bottom + 4 * step, edge.window - 2)),
          duration: 50,
        })
        .perform(true);
    }
    const scrolled = await browser.execute((s: string) => {
      const list = document.querySelector<HTMLElement>(s)!;
      return { top: list.scrollTop, wider: list.scrollWidth > list.clientWidth };
    }, sel.filesList("local"));
    const third = await selected("band-3.txt");
    const shown = await (await browser.$(sel.filesBand("local"))).isDisplayed();
    // Let go first, so a failure here leaves no button held for the tests after it.
    await browser.action("pointer", { parameters: { pointerType: "mouse" } }).up({ button: 0 }).perform();
    expect(scrolled).toEqual({ top: 0, wider: false });
    expect(third).toBe(true);
    expect(shown).toBe(true);
    // Let go: the rectangle goes, and the selection stays (the release is not a click on a row).
    expect(await (await browser.$(sel.filesBand("local"))).isDisplayed()).toBe(false);
    expect(await textContentOf(await browser.$(sel.filesFooter("local")))).toContain("3 selected");
    await goTo("local", uploads);
    rmSync(dir, { recursive: true });
  });

  it("completes a folder's name as its path is typed", async () => {
    mkdirSync(join(uploads, "complete-me"));
    await goTo("local", uploads);
    const field = await browser.$(sel.filesPath("local"));
    // Typed after what the field holds; the rest of the name comes by itself, selected.
    await field.addValue("/comp");
    await browser.waitUntil(async () => (await field.getValue()) === `${uploads}/complete-me/`, {
      timeout: 10_000,
      timeoutMsg: "The folder's name was never completed",
    });
    const picked = await browser.execute((s: string) => {
      const input = document.querySelector<HTMLInputElement>(s)!;
      return input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
    }, sel.filesPath("local"));
    expect(picked).toBe("lete-me/");
    await browser.keys(["Enter"]);
    await paneIs("local", `${uploads}/complete-me`);
    await goTo("local", uploads);
    rmSync(join(uploads, "complete-me"), { recursive: true });
    await refreshPane("local");
    await rowGoes("local", "complete-me");
  });

  it("hides the Size column when Settings turns it off", async () => {
    await navigateTo("settings");
    await click(sel.settingsFilesShowSize);
    await click(sel.navFiles);
    // The view mounts again: nothing missing counts before it is there.
    await (await browser.$(sel.filesSort("name", "local"))).waitForExist({ timeout: 10_000 });
    await nothingMatches(sel.filesSort("size", "local"), "The Size column stayed after it was turned off");
    await navigateTo("settings");
    await click(sel.settingsFilesShowSize);
    await click(sel.navFiles);
    await (await browser.$(sel.filesSort("size", "local"))).waitForExist({ timeout: 10_000 });
  });

  it("cancels an upload and leaves nothing on the server", async () => {
    const big = join(uploads, "big-up.bin");
    writeFileSync(big, "");
    truncateSync(big, SPARSE_BYTES);
    await refreshPane("local");

    await pick("local", "big-up.bin");
    await click(sel.filesTransfer("local"));
    const running = await browser.$(sel.filesTransferRow("big-up.bin", "running"));
    await running.waitForExist({ timeout: 30_000 });
    await click(sel.filesTransferCancel);
    await waitForTransfer("big-up.bin", "cancelled");
    await clearTransfers();

    await refreshPane("remote");
    await browser.waitUntil(
      async () => {
        const names = await rowNames("remote");
        return !names.includes("big-up.bin") && !names.some((n) => n.startsWith(".ssix-part-"));
      },
      { timeout: 15_000, timeoutMsg: "A cancelled upload left a file on the server" },
    );
    rmSync(big);
    await refreshPane("local");
  });

  it("cancels a download and leaves no partial file, keeping the old one", async () => {
    // Large enough that cancelling beats the end of the copy.
    const seed = join(uploads, "big-down.bin");
    writeFileSync(seed, "");
    truncateSync(seed, SPARSE_BYTES / 2);
    await refreshPane("local");
    await copyAndFinish("local", "big-down.bin");
    await rowAppears("remote", "big-down.bin");
    rmSync(seed);
    await refreshPane("local");

    const home = await panePath("local");
    const dir = mkdtempSync(join(downloads, "cancel-"));
    await goTo("local", dir);
    await pick("remote", "big-down.bin");
    await click(sel.filesTransfer("remote"));
    const running = await browser.$(sel.filesTransferRow("big-down.bin", "running"));
    await running.waitForExist({ timeout: 30_000 });
    await click(sel.filesTransferCancel);
    await waitForTransfer("big-down.bin", "cancelled");
    await clearTransfers();
    expectExactly(dir, []);

    // Over an existing file, which must come through a cancel unchanged.
    writeFileSync(join(dir, "big-down.bin"), "previous\n");
    await refreshPane("local");
    await pick("remote", "big-down.bin");
    await click(sel.filesTransfer("remote"));
    await click(sel.filesConflictReplace);
    const again = await browser.$(sel.filesTransferRow("big-down.bin", "running"));
    await again.waitForExist({ timeout: 30_000 });
    // From the row's menu this time: the same Cancel as its button.
    await rightClick(sel.filesTransferRow("big-down.bin", "running"));
    await click(sel.filesTransferMenuCancel);
    await waitForTransfer("big-down.bin", "cancelled");
    await clearTransfers();
    expectExactly(dir, ["big-down.bin"]);
    expect(readFileSync(join(dir, "big-down.bin"), "utf8")).toBe("previous\n");

    await goTo("local", home);
    await deleteRow("remote", "big-down.bin");
  });

  it("deletes a folder on the server without following a symlink in it", async () => {
    const remoteDir = await panePath("remote");
    await onServer(
      `mkdir -p ${remoteDir}/doomed/sub && echo keep > ${remoteDir}/keep.txt && ln -s ${remoteDir}/keep.txt ${remoteDir}/doomed/sub/link.txt && ln -s ${remoteDir} ${remoteDir}/doomed/up`,
    );
    await refreshPane("remote");
    await rowAppears("remote", "doomed");

    await deleteRow("remote", "doomed");
    await rowAppears("remote", "keep.txt");
    expect((await downloaded("keep.txt")).toString()).toBe("keep\n");
  });

  it("asks about a folder when a folder upload meets a link to one", async () => {
    const remoteDir = await panePath("remote");
    await onServer(
      `mkdir -p ${remoteDir}/linked-real && ln -s linked-real ${remoteDir}/linked`,
    );
    mkdirSync(join(uploads, "linked"));
    writeFileSync(join(uploads, "linked", "in.txt"), "in\n");
    await refreshPane("local");
    await refreshPane("remote");
    await rowAppears("remote", "linked");

    await pick("local", "linked");
    await click(sel.filesTransfer("local"));
    const confirm = await browser.$(sel.filesConflictReplace);
    await confirm.waitForClickable({ timeout: 30_000 });
    const question = await textContentOf(await browser.$(sel.filesConflict));
    expect(question).toContain(`The folder ${remoteDir}/linked is already on`);
    await confirm.click();
    await waitForTransfer("linked", "done");
    await clearTransfers();
    await openFolder("remote", "linked-real");
    await rowAppears("remote", "in.txt");
    await goTo("remote", remoteDir);
  });

  it("deletes a local folder without following a symlink in it", async () => {
    const kept = join(workDir, "kept");
    mkdirSync(kept);
    writeFileSync(join(kept, "file.txt"), "kept\n");
    mkdirSync(join(uploads, "doomed-local"));
    symlinkSync(kept, join(uploads, "doomed-local", "link"));
    await refreshPane("local");

    await deleteRow("local", "doomed-local");
    expect(existsSync(join(uploads, "doomed-local"))).toBe(false);
    expect(readFileSync(join(kept, "file.txt"), "utf8")).toBe("kept\n");
  });

  it("edit in place: downloads a private copy and uploads the changes when asked", async () => {
    writeFileSync(join(uploads, "conf.txt"), "original\n");
    chmodSync(join(uploads, "conf.txt"), 0o640);
    await refreshPane("local");
    await copyAndFinish("local", "conf.txt");
    await rowAppears("remote", "conf.txt");

    // Enter opens a file as a double-click and the Edit button do.
    const file = await rowAppears("remote", "conf.txt");
    await file.scrollIntoView({ block: "center" });
    await file.click();
    await browser.keys(["Enter"]);
    const panel = await browser.$(sel.filesEditPanel);
    await panel.waitForExist({ timeout: 30_000 });
    tempPath = (await panel.getAttribute("data-temp-path")) ?? "";
    expect(await textContentOf(panel)).toContain("conf.txt on conn-17-a");
    expect(readFileSync(tempPath, "utf8")).toBe("original\n");
    expect(statSync(tempPath).mode & 0o777).toBe(0o600);

    // Edited in the panel's own text box, by default.
    const text = await browser.$(sel.filesEditText);
    await text.waitForExist({ timeout: 10_000 });
    expect(await text.getValue()).toBe("original\n");
    await fill(sel.filesEditText, "edited in the panel");
    await click(sel.filesEditSave);
    await waitForUploaded();
    expect(readFileSync(tempPath, "utf8")).toBe("edited in the panel");
    expect(statSync(tempPath).mode & 0o777).toBe(0o600);
    expect((await downloaded("conf.txt")).toString()).toBe("edited in the panel");

    // Escape in the Filter box beside it clears the filter, and leaves the edit open.
    await click(sel.filesFilter("remote"));
    await (await browser.$(sel.filesFilter("remote"))).addValue("conf");
    await browser.keys(["Escape"]);
    await browser.waitUntil(async () => (await (await browser.$(sel.filesFilter("remote"))).getValue()) === "", {
      timeout: 5_000,
      timeoutMsg: "Escape did not clear the filter",
    });
    expect(await panel.isExisting()).toBe(true);

    // Handed to the user's own editor: the copy is what counts from here.
    await click(sel.filesEditOpenEditor);
    await nothingMatches(sel.filesEditText, "The text box stayed after Open in editor");
    expect(await textContentOf(panel)).toContain(tempPath);
    await changeCopy("edited\n");
    await click(sel.filesEditSave);
    await waitForUploaded();
  });

  it("edit in place: asks when the server's file changed, and keeps it on no", async () => {
    // Someone else changes the file: here, a copy from the other pane.
    writeFileSync(join(uploads, "conf.txt"), "from the server\n");
    await pick("local", "conf.txt");
    await click(sel.filesTransfer("local"));
    await click(sel.filesConflictReplace);
    await waitForTransfer("conf.txt", "done");
    await clearTransfers();

    await changeCopy("edited again\n");
    await click(sel.filesEditSave);
    const conflict = await browser.$(sel.filesEditConflict);
    await conflict.waitForExist({ timeout: 30_000 });
    await click(sel.filesEditConflictCancel);
    await conflict.waitForExist({ timeout: 10_000, reverse: true });
    expect(readFileSync(tempPath, "utf8")).toBe("edited again\n");
  });

  it("edit in place: overwrites only after the user says so", async () => {
    await click(sel.filesEditSave);
    await click(sel.filesEditConflictConfirm);
    await waitForUploaded();
  });

  it("edit in place: asks about a change made just before closing", async () => {
    // Too recent for any poll to have seen: closing has to look for itself.
    writeFileSync(tempPath, "changed just now\n");
    await click(sel.filesEditClose);
    await click(sel.filesEditDiscardCancel);
    await nothingMatches(sel.filesEditDiscardCancel, "The question about discarding stayed");
    expect(readFileSync(tempPath, "utf8")).toBe("changed just now\n");
    writeFileSync(tempPath, "edited again\n");
  });

  it("edit in place: removes the temporary copy on close", async () => {
    await click(sel.filesEditClose);
    await nothingMatches(sel.filesEditPanel, "The edit panel stayed open");
    await browser.waitUntil(async () => !existsSync(tempPath), {
      timeout: 10_000,
      timeoutMsg: "The temporary copy outlived the edit",
    });
    expect((await downloaded("conf.txt")).toString()).toBe("edited again\n");
  });

  it("gives one pane more room when the divider is dragged, and keeps it", async () => {
    const localWidth = () =>
      browser.execute(
        (s: string) => document.querySelector(s)?.getBoundingClientRect().width ?? 0,
        sel.filesPane("local"),
      );
    const settlesAt = async (ok: (w: number) => boolean, what: string) => {
      await browser.waitUntil(async () => ok(await localWidth()), { timeout: 5_000, timeoutMsg: what });
      return localWidth();
    };
    const focusDivider = () =>
      browser.execute((s: string) => document.querySelector<HTMLElement>(s)?.focus(), sel.filesSplitSeparator);
    const before = await localWidth();
    // The keys move it, down to the floor that keeps names readable.
    await focusDivider();
    await browser.keys(["Home"]);
    const floor = await settlesAt((w) => w >= 270 && w < before - 20, "Home did not narrow Local");
    // That narrow, the toolbar stays one line: its buttons show their icon alone, the filter keeps
    // its width, and what does not fit is reached by scrolling the line, not pushed onto a second one.
    const bar = await browser.execute((s: string) => {
      const filter = document.querySelector<HTMLElement>(s)!;
      const row = filter.closest<HTMLElement>("[data-files-toolbar]")!;
      const middles = [...row.querySelectorAll<HTMLElement>("button")].map((b) => {
        const box = b.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      });
      return {
        filter: filter.getBoundingClientRect().width,
        lines: new Set(middles).size,
        scrolls: getComputedStyle(row).overflowX,
      };
    }, sel.filesFilter("local"));
    expect(bar.filter).toBeGreaterThanOrEqual(60);
    expect(bar.lines).toBe(1);
    expect(bar.scrolls).toBe("auto");

    // A drag widens it again.
    await browser
      .action("pointer")
      .move({ origin: await browser.$(sel.filesSplitSeparator) })
      .down()
      .move({ origin: "pointer", x: 120, y: 0, duration: 200 })
      .up()
      .perform();
    const dragged = await settlesAt((w) => w > floor + 60, "Dragging the divider did not widen Local");

    // Kept when the view is left and opened again, and when Local is hidden and shown.
    await navigateTo("connections");
    await click(sel.navFiles);
    await settlesAt((w) => Math.abs(w - dragged) < 4, "Leaving the view lost the panes' widths");
    await click(sel.filesHideLocal);
    await nothingMatches(sel.filesPane("local"), "Hiding the Local pane left it");
    await click(sel.filesShowLocal);
    await settlesAt((w) => Math.abs(w - dragged) < 4, "Showing Local again lost its width");

    // A double-click puts them back half and half, as they started.
    await (await browser.$(sel.filesSplitSeparator)).doubleClick();
    await settlesAt((w) => Math.abs(w - before) < 4, "A double-click did not put the panes back half and half");
  });

  it("removes its work from the server", async () => {
    await goTo("remote", remoteHome);
    await rowAppears("remote", REMOTE_DIR);
    await deleteRow("remote", REMOTE_DIR);
    await deleteRow("remote", `${REMOTE_DIR}-new`);
  });

  it("refuses to delete the login folder and the folders that hold it", async () => {
    await goTo("remote", remoteHome);
    const kept = `${REMOTE_DIR}-kept`;
    await makeFolder("remote", kept);

    const parts = remoteHome.split("/").filter(Boolean);
    const refusals: [string, string][] = [
      [`/${parts.slice(0, -1).join("/")}`, parts[parts.length - 1]],
      ["/", parts[0]],
    ];
    for (const [folder, name] of refusals) {
      await goTo("remote", folder);
      await pick("remote", name);
      await click(sel.filesDelete("remote"));
      await click(sel.filesDeleteConfirm);
      const refusal = await browser.$(sel.filesDeleteError);
      await refusal.waitForExist({ timeout: 30_000 });
      expect(await refusal.getText()).toContain("login folder");
      await click(sel.filesDeleteCancel);
    }

    await goTo("remote", remoteHome);
    await rowAppears("remote", kept);
  });

  it("closes an open dialog when the connection closes, and deletes nothing", async () => {
    await goTo("remote", remoteHome);
    const kept = `${REMOTE_DIR}-kept`;
    await pick("remote", kept);
    await click(sel.filesDelete("remote"));
    await (await browser.$(sel.filesDeleteConfirm)).waitForClickable({ timeout: 10_000 });

    // The dialog keeps this button out of a person's reach. What is tested is the
    // session ending while the dialog is open, as a dropped connection would.
    await browser.execute((selector: string) => {
      document.querySelector<HTMLElement>(selector)!.click();
    }, sel.filesDisconnect);
    await nothingMatches(sel.filesDeleteConfirm, "The delete dialog outlived its connection");

    await pickOption(sel.filesConnectionSelect, "conn-17-a");
    const status = await browser.$(sel.filesStatus);
    await browser.waitUntil(async () => (await status.getAttribute("data-state")) === "connected", {
      timeout: 60_000,
      timeoutMsg: "The Files view never connected again",
    });
    await rowAppears("remote", kept);
    await deleteRow("remote", kept);
  });

  it("refuses a changed host key until the user trusts the new one", async () => {
    const dataDir = currentTestDataDir();
    if (!dataDir) throw new Error("SSIX_DATA_DIR is not set; cannot change a known_hosts entry");
    const knownHosts = join(dataDir, "known_hosts");
    const { host, sshPort } = TARGETS.a;
    const entry = sshPort === 22 ? host : `[${host}]:${sshPort}`;
    const before = readFileSync(knownHosts, "utf8");
    // The key this server was seen with, one bit different.
    const changed = before.split("\n").map((line) => {
      const [name, algorithm, key] = line.split(" ");
      if (name !== entry || !key) return line;
      const blob = Buffer.from(key, "base64");
      blob[blob.length - 1] ^= 1;
      return `${name} ${algorithm} ${blob.toString("base64")}`;
    });
    expect(changed.join("\n")).not.toBe(before);
    writeFileSync(knownHosts, changed.join("\n"));

    await click(sel.filesDisconnect);
    await pickOption(sel.filesConnectionSelect, "conn-17-a");
    const error = await browser.$(sel.filesConnectError);
    await error.waitForExist({ timeout: 60_000 });
    expect(await error.getText()).toContain("has changed");
    const status = await browser.$(sel.filesStatus);
    expect(await status.getAttribute("data-state")).toBe("idle");

    await click(sel.filesTrustHostKey);
    await browser.waitUntil(async () => (await status.getAttribute("data-state")) === "connected", {
      timeout: 60_000,
      timeoutMsg: "Trusting the new key never connected",
    });
    expect(await error.isExisting()).toBe(false);
  });

  it("browses and transfers through a jump host", async () => {
    await createPasswordCredential({
      name: "cred-17-c",
      username: TARGETS.c.user,
      password: TARGETS.c.password,
    });
    await fillThroughServerA("jump-17-c", sel.connectionFormKindJumpHost);
    await pickOption(sel.connectionFormTargetCredential, "cred-17-c");
    await saveConnectionForm();

    await backToFiles();
    await pickOption(sel.filesConnectionSelect, "jump-17-c");
    const status = await browser.$(sel.filesStatus);
    await browser.waitUntil(
      async () =>
        (await status.getAttribute("data-state")) === "connected" &&
        (await textContentOf(status)).includes("server-c"),
      { timeout: 60_000, timeoutMsg: "The jump host connection never opened" },
    );
    await panePath("remote");

    await makeFolder("remote", REMOTE_DIR);
    await openFolder("remote", REMOTE_DIR);
    writeFileSync(join(uploads, "via-jump.txt"), "via the jump host\n");
    await goTo("local", uploads);
    await copyAndFinish("local", "via-jump.txt");
    await rowAppears("remote", "via-jump.txt");
    expect((await downloaded("via-jump.txt")).toString()).toBe("via the jump host\n");

    await click(sel.filesUp("remote"));
    await rowAppears("remote", REMOTE_DIR);
    await deleteRow("remote", REMOTE_DIR);

    await click(sel.filesDisconnect);
    await browser.waitUntil(
      async () => (await status.getAttribute("data-state")) === "idle",
      { timeout: 10_000, timeoutMsg: "The Files view never disconnected" },
    );
  });

  it("opens the server of a terminal from its tab's menu", async () => {
    await connectToConnection("conn-17-a");
    await waitForTerminalContains("server-a:~$", 30_000);
    await rightClick(sel.terminalTabByName("conn-17-a"));
    await click(sel.sidebarMenuItem("Browse files"));

    const status = await browser.$(sel.filesStatus);
    await browser.waitUntil(
      async () =>
        (await status.getAttribute("data-state")) === "connected" &&
        (await textContentOf(status)).includes(TARGETS.a.host),
      { timeout: 60_000, timeoutMsg: "Browse files on the tab never connected" },
    );
    expect(await panePath("remote")).toBe(remoteHome);

    await click(sel.filesDisconnect);
    await closeAllTabs();
  });
});
