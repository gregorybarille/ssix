/**
 * Spec 08: Git-sync export.
 *
 * Initialises a local non-bare git repo (export needs a worktree to
 * stage files into), configures the SSIX app's `git_sync_repo_path`
 * setting via the Settings UI (so the in-memory store is updated and
 * the GitSyncView fetches a fresh status), then runs the export and
 * asserts the action produced visible status. An export over SSIX's own
 * output asks nothing, a hand edit asks on Export and holds back Refresh diff.
 * Then a remote commit meets a hand edit under `.ssix-sync/`: Sync asks
 * before discarding it.
 *
 * Earlier revisions of this spec wrote the path directly into
 * `data.json`, but that bypasses the Zustand settings store — the
 * GitSyncView keeps showing `status.configured === false` until the
 * store re-reads from disk, and the `git-sync-repo-path` testid never
 * mounts. An even earlier revision used `git init --bare` which the
 * Rust `ensure_repo_exists` check rejects (no `.git` subdir on a bare
 * repo); export also requires a worktree.
 */
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import {
  click,
  createPasswordCredential,
  createDirectConnection,
  ensureConnectionRowsLayout,
  navigateTo,
  openSettingsTab,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

let repo: string;
let remote: string;

/**
 * Every Git Sync action ends with a diff refresh that writes the export again.
 * Wait for it before touching the files, or a hand edit races that write.
 */
async function waitForGitSyncIdle() {
  const button = await browser.$(sel.gitSyncExportButton);
  if (!(await button.isExisting())) return;
  await browser.waitUntil(async () => (await button.getAttribute("aria-busy")) !== "true", {
    timeout: 30_000,
    timeoutMsg: "Git Sync stayed busy",
  });
}

describe("Git sync export", () => {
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
  // Each test starts after the last one's export has finished writing.
  beforeEach(waitForGitSyncIdle);
  after(async () => {
    await waitForGitSyncIdle();
    rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    rmSync(remote, { recursive: true, force: true, maxRetries: 5 });
  });

  it("exports the catalogue to a local repo", async () => {
    await waitForAppReady();
    // Need at least one connection so the export has content.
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
    await openSettingsTab("sync");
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
      async () => (await repoPath.getText()).includes(repo),
      { timeout: 10_000, timeoutMsg: "git-sync did not pick up repo path" },
    );

    await (await browser.$(sel.gitSyncExportButton)).click();
    await browser.waitUntil(
      async () =>
        /done|success|exported|snapshot/i.test(
          await (await browser.$(sel.gitSyncStatus)).getText(),
        ),
      { timeout: 30_000, timeoutMsg: "git-sync export did not complete" },
    );

    // Export only writes locally; the next test covers the push.
    const statusText = await (await browser.$(sel.gitSyncStatus)).getText();
    expect(statusText.length).toBeGreaterThan(0);
  });

  it("first sync commits and pushes into an empty remote", async () => {
    await (await browser.$(sel.gitSyncRunButton)).click();
    await browser.waitUntil(
      async () =>
        /pushed 1 commit/i.test(
          await (await browser.$(sel.gitSyncStatus)).getText(),
        ),
      { timeout: 30_000, timeoutMsg: "first sync did not push" },
    );

    const pushed = execSync("git show main:.ssix-sync/data.json", {
      cwd: remote,
      encoding: "utf8",
    });
    expect(pushed).toContain("conn-gitsync");
    expect(pushed).not.toContain("passa");
  });

  it("shows a connection added after the sync as a change, before any export", async () => {
    const dataFile = join(repo, ".ssix-sync", "data.json");
    await createDirectConnection({
      name: "conn-gitsync-unexported",
      host: "server-a",
      port: 22,
      credentialName: "cred-gitsync",
    });
    await navigateTo("git-sync");
    const unexported = await browser.$(sel.gitSyncUnexported);
    await unexported.waitForExist({ timeout: 10_000 });
    expect(await unexported.getText()).toContain(".ssix-sync/data.json");
    // The status only compares: the snapshot on disk is unchanged.
    expect(readFileSync(dataFile, "utf8")).not.toContain("conn-gitsync-unexported");
  });

  it("names the added connection among the changes since the last commit, and marks its row", async () => {
    const change = await browser.$(sel.gitSyncChange("conn-gitsync-unexported"));
    await change.waitForExist({ timeout: 10_000 });
    expect(await change.getAttribute("data-change")).toBe("added");
    // The first sync's commit is in the history.
    expect(await (await browser.$(sel.gitSyncHistoryCommit)).getText()).toContain("sync ssix config snapshot");
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-gitsync-unexported"));
    await browser.waitUntil(async () => /changed since the last git sync commit/i.test((await row.getAttribute("aria-label")) ?? ""), {
      timeout: 10_000,
      timeoutMsg: "the row was not marked as changed",
    });
    await navigateTo("git-sync");
  });

  it("exports over SSIX's own uncommitted output without asking", async () => {
    const dataFile = join(repo, ".ssix-sync", "data.json");
    for (const name of ["conn-gitsync-2", "conn-gitsync-3"]) {
      await createDirectConnection({
        name,
        host: "server-a",
        port: 22,
        credentialName: "cred-gitsync",
      });
      await navigateTo("git-sync");
      await click(sel.gitSyncExportButton);
      await browser.waitUntil(async () => readFileSync(dataFile, "utf8").includes(name), {
        timeout: 30_000,
        timeoutMsg: "the export did not write the new connection",
      });
      await waitForGitSyncIdle();
      expect(await (await browser.$(sel.gitSyncDiscard)).isExisting()).toBe(false);
    }
  });

  it("asks before an export overwrites a hand edit, and cancelling keeps it", async () => {
    const readme = join(repo, ".ssix-sync", "README.md");
    const exported = readFileSync(readme, "utf8");
    expect(exported.split("\n")[0]).toContain("Generated by SSIX");
    appendFileSync(readme, "edited by hand\n");

    await click(sel.gitSyncExportButton);
    const dialog = await browser.$(sel.gitSyncDiscard);
    await dialog.waitForExist({ timeout: 30_000 });
    const text = await dialog.getText();
    expect(text).toContain(".ssix-sync/README.md");
    expect(text).not.toContain(".ssix-sync/data.json");
    expect(text).toContain("SSIX never reads this folder back");

    await click(sel.gitSyncDiscardCancel);
    await dialog.waitForExist({ timeout: 10_000, reverse: true });
    expect(readFileSync(readme, "utf8")).toContain("edited by hand");
    expect(await (await browser.$('[role="alert"]')).isExisting()).toBe(false);

    // Refresh diff keeps it too: a notice, no dialog.
    await click(sel.gitSyncRefreshDiff);
    await (await browser.$(sel.gitSyncHandEdits)).waitForExist({ timeout: 30_000 });
    expect(await (await browser.$(sel.gitSyncDiscard)).isExisting()).toBe(false);
    expect(readFileSync(readme, "utf8")).toContain("edited by hand");

    // Back to SSIX's output, nothing is at risk any more.
    await waitForGitSyncIdle();
    writeFileSync(readme, exported);
    await click(sel.gitSyncRefreshDiff);
    await (await browser.$(sel.gitSyncHandEdits)).waitForExist({ timeout: 30_000, reverse: true });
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
