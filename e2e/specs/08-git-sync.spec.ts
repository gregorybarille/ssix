/**
 * Spec 08: Git Sync, against real repositories.
 *
 * The repository is chosen in Settings, as writing it into `data.json` would
 * leave the running app's settings store behind. Then: the first Sync into an
 * empty remote, what the page lists as changed, hand edits under `.ssix-sync/`
 * (Sync asks before it loses one), another computer's changes reviewed and
 * brought in, two computers that both committed, Undo and Restore from the
 * history, and a remote that wants a login.
 */
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import {
  buttonInRow,
  click,
  createPasswordCredential,
  createDirectConnection,
  ensureConnectionRowsLayout,
  navigateTo,
  openSettingsTab,
  textContentOf,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

let repo: string;
let remote: string;

/** A hand edit made while a Sync still runs would race its export. */
async function waitForGitSyncIdle() {
  const button = await browser.$(sel.gitSyncRunButton);
  if (!(await button.isExisting())) return;
  await browser.waitUntil(async () => (await button.getAttribute("aria-busy")) !== "true", {
    timeout: 30_000,
    timeoutMsg: "Git Sync stayed busy",
  });
}

async function syncUntil(says: RegExp) {
  await waitForGitSyncIdle();
  await click(sel.gitSyncRunButton);
  await browser.waitUntil(async () => says.test(await (await browser.$(sel.gitSyncStatus)).getText()), {
    timeout: 30_000,
    timeoutMsg: `the sync did not say ${says}`,
  });
  await waitForGitSyncIdle();
}

const snapshotAt = (cwd: string, rev: string) =>
  execSync(`git show ${rev}:.ssix-sync/data.json`, { cwd, encoding: "utf8" });
const names = (snapshot: string): string[] =>
  JSON.parse(snapshot).connections.map((c: { name: string }) => c.name);

/** The other computer commits what `change` does to the snapshot, and pushes it. */
function otherComputer(message: string, change: (data: { connections: Record<string, unknown>[] }) => void) {
  const other = mkdtempSync(join(tmpdir(), "ssix-gitsync-laptop-"));
  execSync(`git clone ${remote} ${other}`);
  const file = join(other, ".ssix-sync", "data.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  change(data);
  writeFileSync(file, JSON.stringify(data, null, 2));
  execSync(`git -c user.email=e2e@ssix.test -c user.name=e2e commit -am "${message}"`, { cwd: other });
  execSync("git push origin main", { cwd: other });
  rmSync(other, { recursive: true, force: true });
}

const newestCommit = async () => (await browser.$$(sel.gitSyncHistoryCommit))[0];

/** Opens a row of the page, or closes it. */
async function toggle(row: WebdriverIO.Element) {
  // Not `aria-expanded`: a commit's ⋯ has that too.
  await (await buttonInRow(row, "button[data-roving-index]")).click();
}

async function addConnection(name: string) {
  await createDirectConnection({ name, host: "server-a", port: 22, credentialName: "cred-gitsync" });
  await navigateTo("git-sync");
}

/**
 * `root`, a bare repository, over dumb HTTP from this process, to `alice:tok`
 * only: anyone else gets 401 with a Basic challenge, which makes git ask.
 */
function loginServer(root: string): Promise<{ url: string; close: () => void }> {
  const login = `Basic ${Buffer.from("alice:tok").toString("base64")}`;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== login) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="e2e"' }).end();
      return;
    }
    const path = join(root, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
    if (!path.startsWith(join(root, sep)) || !existsSync(path) || statSync(path).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(readFileSync(path));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        close: () => server.close(),
      }),
    ),
  );
}

describe("Git Sync", () => {
  before(() => {
    // A repo with no commits and an empty remote: the very first sync.
    repo = mkdtempSync(join(tmpdir(), "ssix-gitsync-repo-"));
    execSync("git init --initial-branch=main", { cwd: repo });
    execSync("git config user.email e2e@ssix.test", { cwd: repo });
    execSync("git config user.name e2e", { cwd: repo });
    remote = mkdtempSync(join(tmpdir(), "ssix-gitsync-remote-"));
    execSync("git init --bare --initial-branch=main", { cwd: remote });
    execSync(`git remote add origin ${remote}`, { cwd: repo });
  });
  beforeEach(waitForGitSyncIdle);
  after(async () => {
    await waitForGitSyncIdle();
    rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    rmSync(remote, { recursive: true, force: true, maxRetries: 5 });
  });

  it("is set up from its own page", async () => {
    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-gitsync",
      username: "usera",
      password: "passa",
    });
    await createDirectConnection({
      name: "conn-gitsync",
      host: "server-a",
      port: 22,
      credentialName: "cred-gitsync",
    });

    // Configure the repo path via the Settings UI. The settings panel
    // now auto-saves git-sync text fields on blur instead of exposing
    // a dedicated Save button. Saves are debounced (~300 ms), so wait
    // for the "Settings saved" confirmation before leaving the panel:
    // GitSyncView fetches status on mount and would otherwise race the
    // flush that leaving the panel triggers.
    // The page's own shortcut leads to the field.
    await navigateTo("git-sync");
    await click(sel.gitSyncConfigure);
    const repoInput = await browser.$(sel.settingsGitSyncRepoPath);
    await repoInput.waitForExist({ timeout: 10_000 });
    await repoInput.setValue(repo);
    await browser.execute((el: HTMLElement) => el.blur(), repoInput);
    const savedStatus = await browser.$(sel.settingsSavedStatus);
    await browser.waitUntil(
      async () => /settings saved/i.test(await savedStatus.getText()),
      { timeout: 10_000, timeoutMsg: "settings panel did not confirm the save" },
    );

    await navigateTo("git-sync");
    // Confirm the view picked up the configured repo path.
    const repoPath = await browser.$(sel.gitSyncRepoPath);
    await repoPath.waitForExist({ timeout: 10_000 });
    await browser.waitUntil(
      async () => (await textContentOf(repoPath)).includes(basename(repo)),
      { timeout: 10_000, timeoutMsg: "git-sync did not pick up repo path" },
    );

  });

  it("first sync commits and pushes into an empty remote", async () => {
    await syncUntil(/pushed 1 commit/i);
    const pushed = snapshotAt(remote, "main");
    expect(pushed).toContain("conn-gitsync");
    expect(pushed).not.toContain("passa");
  });

  it("lists what was added since, marks its row, and writes nothing for it", async () => {
    await addConnection("conn-gitsync-2");
    const changes = await browser.$(sel.gitSyncChange("connections"));
    await changes.waitForExist({ timeout: 10_000 });
    await toggle(changes);
    const item = await browser.$(sel.gitSyncDetailsItem("conn-gitsync-2"));
    await item.waitForExist({ timeout: 10_000 });
    expect(await item.getAttribute("data-change")).toBe("added");
    await toggle(changes);
    await item.waitForExist({ timeout: 10_000, reverse: true });
    expect(readFileSync(join(repo, ".ssix-sync", "data.json"), "utf8")).not.toContain("conn-gitsync-2");

    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-gitsync-2"));
    await browser.waitUntil(async () => /changed since the last git sync commit/i.test((await row.getAttribute("aria-label")) ?? ""), {
      timeout: 10_000,
      timeoutMsg: "the row was not marked as changed",
    });
    await navigateTo("git-sync");
  });

  it("writes the message of the commit, and shows it in the history", async () => {
    await syncUntil(/pushed 1 commit/i);
    expect(execSync("git log -1 --format=%s main", { cwd: remote, encoding: "utf8" }).trim()).toBe("sync: add conn-gitsync-2");
    await browser.waitUntil(
      async () => (await (await newestCommit()).getAttribute("data-name")) === "sync: add conn-gitsync-2",
      { timeout: 10_000, timeoutMsg: "the history does not show the new commit" },
    );
    expect(await (await browser.$(sel.gitSyncChange("connections"))).isExisting()).toBe(false);
    await syncUntil(/up to date/i);
  });

  it("asks before it overwrites a hand edit, and cancelling keeps it", async () => {
    const readme = join(repo, ".ssix-sync", "README.md");
    const exported = readFileSync(readme, "utf8");
    expect(exported.split("\n")[0]).toContain("Generated by SSIX");
    appendFileSync(readme, "edited by hand\n");

    await click(sel.gitSyncRunButton);
    const dialog = await browser.$(sel.gitSyncDiscard);
    await dialog.waitForExist({ timeout: 30_000 });
    const text = await dialog.getText();
    expect(text).toContain(".ssix-sync/README.md");
    expect(text).not.toContain(".ssix-sync/data.json");
    expect(text).toContain("as they are not committed");

    await click(sel.gitSyncDiscardCancel);
    await dialog.waitForExist({ timeout: 10_000, reverse: true });
    expect(readFileSync(readme, "utf8")).toContain("edited by hand");
    expect(await (await browser.$('[role="alert"]')).isExisting()).toBe(false);

    // Back to SSIX's output, nothing is at risk any more.
    await waitForGitSyncIdle();
    writeFileSync(readme, exported);
    await syncUntil(/up to date/i);
  });

  it("asks before discarding a hand edit to pull, and cancelling changes nothing", async () => {
    const other = mkdtempSync(join(tmpdir(), "ssix-gitsync-other-"));
    execSync(`git clone ${remote} ${other}`);
    writeFileSync(join(other, "from-other.txt"), "x");
    execSync("git add from-other.txt", { cwd: other });
    execSync("git -c user.email=e2e@ssix.test -c user.name=e2e commit -m other", { cwd: other });
    execSync("git push origin main", { cwd: other });
    rmSync(other, { recursive: true, force: true });

    const readme = join(repo, ".ssix-sync", "README.md");
    appendFileSync(readme, "edited by hand\n");
    const head = () => execSync("git rev-parse HEAD", { cwd: repo, encoding: "utf8" });
    const headBefore = head();

    await click(sel.gitSyncRunButton);
    const dialog = await browser.$(sel.gitSyncDiscard);
    await dialog.waitForExist({ timeout: 30_000 });
    const text = await dialog.getText();
    expect(text).toContain(".ssix-sync/README.md");
    // Uncommitted, but only ever written by SSIX.
    expect(text).not.toContain(".ssix-sync/data.json");

    await click(sel.gitSyncDiscardCancel);
    await dialog.waitForExist({ timeout: 10_000, reverse: true });
    expect(readFileSync(readme, "utf8")).toContain("edited by hand");
    expect(head()).toBe(headBefore);
    expect(await (await browser.$('[role="alert"]')).isExisting()).toBe(false);
  });

  it("agreeing discards the edit, pulls and pushes", async () => {
    const readme = join(repo, ".ssix-sync", "README.md");

    await click(sel.gitSyncRunButton);
    await (await browser.$(sel.gitSyncDiscard)).waitForExist({ timeout: 30_000 });
    await click(sel.gitSyncDiscardConfirm);
    await browser.waitUntil(
      async () => /pulled 1 commit/i.test(await (await browser.$(sel.gitSyncStatus)).getText()),
      { timeout: 30_000, timeoutMsg: "sync did not pull after the user agreed" },
    );

    expect(readFileSync(readme, "utf8")).not.toContain("edited by hand");
    expect(execSync("git log --format=%s main", { cwd: remote, encoding: "utf8" })).toContain("other");
  });

  it("shows another computer's changes before it brings them in, then sends the rest", async () => {
    await waitForGitSyncIdle();
    otherComputer("laptop", (data) => {
      const copied = data.connections.find((c) => c.name === "conn-gitsync");
      data.connections.push({ ...copied, id: "from-the-laptop", name: "conn-gitsync-laptop" });
      data.connections = data.connections.filter((c) => c.name !== "conn-gitsync-2");
    });

    await click(sel.gitSyncRunButton);
    const panel = await browser.$(sel.gitSyncIncoming);
    await panel.waitForExist({ timeout: 30_000 });
    const change = async (name: string) =>
      (await browser.$(sel.gitSyncIncomingItem(name))).getAttribute("data-change");
    expect(await change("conn-gitsync-laptop")).toBe("added");
    expect(await change("conn-gitsync-2")).toBe("removed");

    // Cancel changes nothing, and the page still says they wait.
    await browser.keys("Escape");
    await panel.waitForExist({ timeout: 10_000, reverse: true });
    await click(sel.gitSyncReview);
    await (await browser.$(sel.gitSyncIncoming)).waitForExist({ timeout: 10_000 });
    await click(sel.gitSyncIncomingApply);
    await (await browser.$(sel.gitSyncIncoming)).waitForExist({ timeout: 30_000, reverse: true });

    await ensureConnectionRowsLayout();
    await (await browser.$(sel.connectionRowByName("conn-gitsync-laptop"))).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.connectionRowByName("conn-gitsync-2"))).isExisting()).toBe(false);
    await navigateTo("git-sync");
    await syncUntil(/up to date|pushed/i);
    expect(snapshotAt(remote, "main")).toContain("conn-gitsync-laptop");
  });

  it("combines two computers that both committed, and asks nothing it need not", async () => {
    // A commit of this computer that never left it.
    writeFileSync(join(repo, "notes.txt"), "mine");
    execSync("git add notes.txt && git commit -m 'not pushed'", { cwd: repo });
    otherComputer("laptop again", (data) => {
      const copied = data.connections.find((c) => c.name === "conn-gitsync");
      data.connections.push({ ...copied, id: "from-the-laptop-2", name: "conn-gitsync-laptop-2" });
    });
    await addConnection("conn-gitsync-mine");

    await waitForGitSyncIdle();
    await click(sel.gitSyncRunButton);
    await (await browser.$(sel.gitSyncIncomingItem("conn-gitsync-laptop-2"))).waitForExist({ timeout: 30_000 });
    expect(await (await browser.$(sel.gitSyncIncomingThere)).isExisting()).toBe(false);
    await click(sel.gitSyncIncomingApply);
    await browser.waitUntil(async () => /pushed \d+ commits/i.test(await (await browser.$(sel.gitSyncStatus)).getText()), {
      timeout: 30_000,
      timeoutMsg: "the sync did not go on after the review",
    });
    expect(names(snapshotAt(remote, "main"))).toEqual(
      expect.arrayContaining(["conn-gitsync-laptop-2", "conn-gitsync-mine"]),
    );
    expect(execSync("git log --format=%s main", { cwd: remote, encoding: "utf8" })).toContain("not pushed");
  });

  it("undoes the last commit, then restores it, each as a new commit", async () => {
    const openNewest = async (subject: string) => {
      await waitForGitSyncIdle();
      await browser.waitUntil(async () => (await (await newestCommit()).getAttribute("data-name")) === subject, {
        timeout: 10_000,
        timeoutMsg: `the newest commit is not "${subject}"`,
      });
      const newest = await newestCommit();
      const hash = execSync("git rev-parse HEAD", { cwd: repo, encoding: "utf8" }).trim();
      await toggle(newest);
      await (await newest.$(sel.gitSyncDetailsItem("conn-gitsync-mine"))).waitForExist({ timeout: 10_000 });
      return { hash, newest };
    };
    const apply = async (change: string) => {
      const item = await browser.$(sel.gitSyncIncomingItem("conn-gitsync-mine"));
      await item.waitForExist({ timeout: 10_000 });
      expect(await item.getAttribute("data-change")).toBe(change);
      await click(sel.gitSyncIncomingApply);
      await (await browser.$(sel.gitSyncIncoming)).waitForExist({ timeout: 30_000, reverse: true });
    };

    const { hash: before, newest } = await openNewest("sync: add conn-gitsync-mine");
    await (await buttonInRow(newest, sel.gitSyncCommitMore)).click();
    await click(sel.gitSyncCommitUndo);
    await apply("removed");
    await syncUntil(/pushed 1 commit/i);
    expect(names(snapshotAt(remote, "main"))).not.toContain("conn-gitsync-mine");
    // What came before it stays, and so does the undone commit.
    expect(names(snapshotAt(remote, "main"))).toContain("conn-gitsync-laptop-2");
    expect(names(snapshotAt(remote, before))).toContain("conn-gitsync-mine");

    await openNewest("sync: remove conn-gitsync-mine");
    const older = (await browser.$$(sel.gitSyncHistoryCommit))[1];
    await (await buttonInRow(older, sel.gitSyncCommitMore)).click();
    await click(sel.gitSyncCommitRestore);
    await apply("added");
    await syncUntil(/pushed 1 commit/i);
    expect(names(snapshotAt(remote, "main")).sort()).toEqual(names(snapshotAt(remote, before)).sort());
  });

  it("asks for git's login in a panel, and remembers it when told to", async () => {
    await waitForGitSyncIdle();
    execSync("git update-server-info", { cwd: remote });
    const server = await loginServer(remote);
    execSync(`git remote set-url origin ${server.url}`, { cwd: repo });
    const prompt = async (question: string) => {
      const dialog = await browser.$(sel.gitSyncPromptDialog);
      await dialog.waitForExist({ timeout: 30_000 });
      await browser.waitUntil(async () => (await dialog.getText()).includes(question), {
        timeout: 10_000,
        timeoutMsg: `git did not ask "${question}"`,
      });
      return dialog;
    };
    try {
      // Cancel: the Sync fails, saying so.
      await click(sel.gitSyncRunButton);
      const asked = await prompt("Username for 'http://127.0.0.1:");
      await browser.keys("Escape");
      await asked.waitForExist({ timeout: 10_000, reverse: true });
      await browser.waitUntil(
        async () => /login was cancelled/i.test(await (await browser.$(sel.gitSyncError)).getText()),
        { timeout: 30_000, timeoutMsg: "the Sync did not say the login was cancelled" },
      );
      await waitForGitSyncIdle();

      // Answered, and remembered.
      await click(sel.gitSyncRunButton);
      await prompt("Username for");
      await (await browser.$(sel.gitSyncPromptInput)).setValue("alice");
      await click(sel.gitSyncPromptSubmit);
      await prompt("Password for 'http://127.0.0.1:");
      expect(await (await browser.$(sel.gitSyncPromptInput)).getAttribute("type")).toBe("password");
      await (await browser.$(sel.gitSyncPromptInput)).setValue("tok");
      await click(sel.gitSyncPromptRemember);
      await click(sel.gitSyncPromptSubmit);
      await (await browser.$(sel.gitSyncPromptDialog)).waitForExist({ timeout: 10_000, reverse: true });
      await waitForGitSyncIdle();
      expect(await (await browser.$(sel.gitSyncStatus)).getText()).toMatch(/up to date/i);

      // The next Sync asks nothing.
      await syncUntil(/up to date/i);
      expect(await (await browser.$(sel.gitSyncPromptDialog)).isExisting()).toBe(false);

      // Settings forgets it, after asking.
      await openSettingsTab("sync");
      const count = await browser.$(sel.settingsGitSyncLoginCount);
      await browser.waitUntil(async () => (await count.getText()) === "1", {
        timeout: 10_000,
        timeoutMsg: "Settings does not count the remembered login",
      });
      await click(sel.settingsGitSyncForgetLogins);
      await click(sel.settingsGitSyncForgetLoginsConfirm);
      await browser.waitUntil(async () => (await count.getText()) === "0", {
        timeout: 10_000,
        timeoutMsg: "the remembered login was not forgotten",
      });
      await navigateTo("git-sync");
    } finally {
      execSync(`git remote set-url origin ${remote}`, { cwd: repo });
      server.close();
    }
  });

  it("Settings says a typed folder does not exist, and creates the repository", async () => {
    const fresh = join(mkdtempSync(join(tmpdir(), "ssix-gitsync-new-")), "cfg");
    await openSettingsTab("sync");
    const repoInput = await browser.$(sel.settingsGitSyncRepoPath);
    await repoInput.setValue(fresh);
    await browser.execute((el: HTMLElement) => el.blur(), repoInput);
    const check = await browser.$(sel.settingsGitSyncCheck);
    await browser.waitUntil(async () => /does not exist/i.test(await check.getText()), {
      timeout: 10_000,
      timeoutMsg: "the check did not say the folder is missing",
    });
    await click(sel.settingsGitSyncCreateRepo);
    // A new repository has no remote yet: that is what it says next.
    await browser.waitUntil(async () => /no remote named/i.test(await check.getText()), {
      timeout: 10_000,
      timeoutMsg: "the folder was not made a repository",
    });
    expect(existsSync(join(fresh, ".git"))).toBe(true);

    // Leave Settings as the other specs expect it: no sync repository.
    await repoInput.clearValue();
    await browser.execute((el: HTMLElement) => el.blur(), repoInput);
    rmSync(dirname(fresh), { recursive: true, force: true, maxRetries: 5 });
  });
});
