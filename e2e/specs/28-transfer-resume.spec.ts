/**
 * Spec 28: a name already taken, and a failed transfer retried.
 *
 *   • a file whose name is taken offers Skip, Keep both and Replace; Keep both
 *     saves it as `name (1).ext`;
 *   • Do the same for the others answers every other conflict at once;
 *   • a folder also offers Add missing, which keeps the files already there, and
 *     Replace changed, which copies those of another size or date too;
 *   • a transfer cut mid-copy fails, keeps its temporary file, and Retry goes
 *     on from where it stopped.
 *
 * The connection goes through a proxy command that notes its pid, so the spec,
 * on the same machine as the app, can cut a transfer's link by killing the
 * links opened after it started; the Files view's own session is left alone.
 *
 * Exercises `OnConflict` and `PARTIALS` in `src-tauri/src/commands/sftp/transfer.rs`,
 * `ConflictDialog.tsx`, Retry in `TransferList.tsx` and `useSftpStore`. See docs/sftp.md.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  clearTransfers,
  goTo,
  nothingMatches,
  panePath,
  pick,
  refreshPane,
  rowAppears,
  rowNames,
  waitForTransfer,
} from "../helpers/files.js";
import {
  click,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  navigateTo,
  rowAction,
  textContentOf,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const CONN = "conn-28";
const FOLDER = `ssix-28-${process.pid}`;
const BIG_BYTES = 1024 * 1024 * 1024;

let workDir: string;
let files: string;
let pids: string;
let home: string;

const proxyPids = () => readFileSync(pids, "utf8").split("\n").filter(Boolean);

/** Kill the links the proxy opened since `before` pids were noted: the transfer's, not the Files view's. */
function cutLinksSince(before: number): void {
  for (const pid of proxyPids().slice(before)) {
    try {
      process.kill(Number(pid));
    } catch {
      // Already closed.
    }
  }
}

/** The progress bar of a running transfer, 0 to 100; `null` once it is not running. */
function progressOf(name: string): Promise<number | null> {
  return browser.execute(
    (row: string) => {
      const bar = document.querySelector(`${row} [role="progressbar"]`);
      return bar ? Number(bar.getAttribute("aria-valuenow")) : null;
    },
    sel.filesTransferRow(name, "running"),
  );
}

async function upload(name: string): Promise<void> {
  await pick("local", name);
  await click(sel.filesTransfer("local"));
}

async function conflictAsked(): Promise<string> {
  const dialog = await browser.$(sel.filesConflict);
  await dialog.waitForExist({
    timeout: 30_000,
    timeoutMsg: "No conflict question",
  });
  return textContentOf(dialog);
}

describe("Transfer conflicts and resume", () => {
  before(async () => {
    await waitForServers(["a"]);
    workDir = realpathSync(mkdtempSync(join(tmpdir(), "ssix-28-")));
    files = join(workDir, "files");
    pids = join(workDir, "proxy-pids");
    mkdirSync(join(workDir, FOLDER));
    mkdirSync(join(files, "tree"), { recursive: true });
    for (const name of ["notes.txt", "a.txt", "b.txt", "tree/x", "tree/y"]) {
      writeFileSync(join(files, name), `${name}\n`);
    }
    // Sparse: it takes no disk here.
    writeFileSync(join(files, "big.bin"), "");
    truncateSync(join(files, "big.bin"), BIG_BYTES);

    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-28",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createDirectConnection({
      name: CONN,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-28",
      proxyCommand: `echo $$ >> ${pids}; exec nc ${TARGETS.a.host} ${TARGETS.a.sshPort}`,
    });

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName(CONN));
    await row.waitForExist({ timeout: 10_000 });
    await (await rowAction(row, sel.browseFilesButton)).click();
    home = await panePath("remote");
    // Browse files opens the server's pane alone; these tests copy from Local.
    await click(sel.filesShowLocal);

    // A folder of the spec's own on the server, made by copying an empty one.
    await goTo("local", workDir);
    await upload(FOLDER);
    await waitForTransfer(FOLDER, "done");
    await clearTransfers();
    await goTo("remote", `${home}/${FOLDER}`);
    await goTo("local", files);
  });

  after(async () => {
    rmSync(workDir, { recursive: true, force: true });
    // The gigabyte would stay in the server's container from run to run.
    await goTo("remote", home);
    await pick("remote", FOLDER);
    await click(sel.filesDelete("remote"));
    await click(sel.filesDeleteConfirm);
    await nothingMatches(
      sel.fileRow("remote", FOLDER),
      "The spec's folder stayed on the server",
    );
  });

  it("keeps both copies of a file whose name is taken", async () => {
    await upload("notes.txt");
    await waitForTransfer("notes.txt", "done");
    await clearTransfers();

    await upload("notes.txt");
    expect(await conflictAsked()).toContain("notes.txt already exists");
    // A file has nothing to add to.
    expect(
      await (await browser.$(sel.filesConflictAddMissing)).isExisting(),
    ).toBe(false);
    await click(sel.filesConflictKeepBoth);
    await waitForTransfer("notes.txt", "done");
    await clearTransfers();
    await refreshPane("remote");
    await rowAppears("remote", "notes (1).txt");
    await rowAppears("remote", "notes.txt");
  });

  it("gives the others the same answer when asked to", async () => {
    for (const name of ["a.txt", "b.txt"]) {
      await upload(name);
      await waitForTransfer(name, "done");
    }
    await clearTransfers();

    await pick("local", "a.txt");
    await browser.keys(["Shift", "ArrowDown"]);
    await click(sel.filesTransfer("local"));
    await conflictAsked();
    await click(sel.filesConflictForOthers);
    await click(sel.filesConflictKeepBoth);
    await waitForTransfer("a.txt", "done");
    await waitForTransfer("b.txt", "done");
    // Asked once: the second was answered the same.
    await nothingMatches(sel.filesConflict, "A second question came up");
    await clearTransfers();
    await refreshPane("remote");
    await rowAppears("remote", "a (1).txt");
    await rowAppears("remote", "b (1).txt");
  });

  it("adds only what a folder lacks", async () => {
    await upload("tree");
    await waitForTransfer("tree", "done");
    await clearTransfers();
    writeFileSync(join(files, "tree", "z"), "z\n");

    await upload("tree");
    expect(await conflictAsked()).toContain(
      "Add missing copies only what is not there yet",
    );
    await click(sel.filesConflictAddMissing);
    await waitForTransfer("tree", "done");
    const status = await textContentOf(
      await browser.$(sel.filesTransferRow("tree", "done")),
    );
    expect(status).toContain("1 file");
    expect(status).toContain("2 already there");
    await clearTransfers();
  });

  it("replaces only what changed in a folder", async () => {
    writeFileSync(join(files, "tree", "z"), "another size\n");

    await upload("tree");
    await conflictAsked();
    await click(sel.filesConflictReplaceChanged);
    await waitForTransfer("tree", "done");
    const status = await textContentOf(
      await browser.$(sel.filesTransferRow("tree", "done")),
    );
    expect(status).toContain("1 file");
    expect(status).toContain("2 already there");
    await clearTransfers();
  });

  it("retries a transfer cut mid-copy from where it stopped", async () => {
    const before = proxyPids().length;
    await upload("big.bin");
    let cutAt = 0;
    await browser.waitUntil(
      async () => {
        const value = await progressOf("big.bin");
        if (
          value === null &&
          (await (
            await browser.$(sel.filesTransferRow("big.bin", "done"))
          ).isExisting())
        ) {
          throw new Error("The upload finished before it could be cut");
        }
        cutAt = value ?? 0;
        return cutAt >= 40;
      },
      {
        timeout: 120_000,
        interval: 20,
        timeoutMsg: "The upload never got to 40%",
      },
    );
    cutLinksSince(before);
    await waitForTransfer("big.bin", "failed");

    // The cut copy waits beside the target, under its hidden name.
    // Hidden files show by default; turn them on in case a spec turned them off.
    const hidden = await browser.$(sel.filesHidden("remote"));
    if ((await hidden.getAttribute("aria-pressed")) !== "true")
      await hidden.click();
    await refreshPane("remote");
    await browser.waitUntil(
      async () =>
        (await rowNames("remote")).some((n) => n.startsWith(".ssix-part-")),
      {
        timeout: 10_000,
        timeoutMsg: "No temporary file was kept",
      },
    );

    await click(sel.filesTransferRetry);
    let resumedAt = 0;
    await browser.waitUntil(
      async () => {
        resumedAt = (await progressOf("big.bin")) ?? 0;
        return resumedAt > 0;
      },
      {
        timeout: 30_000,
        interval: 20,
        timeoutMsg: "The retry never reported progress",
      },
    );
    // A copy from the start would report a few percent at first, not what was already there.
    expect(resumedAt).toBeGreaterThanOrEqual(cutAt - 5);
    await waitForTransfer("big.bin", "done");
    await clearTransfers();
    await refreshPane("remote");
    await rowAppears("remote", "big.bin");
    expect(
      (await rowNames("remote")).filter((n) => n.startsWith(".ssix-part-")),
    ).toEqual([]);
  });
});
