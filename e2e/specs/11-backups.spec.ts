/**
 * Spec 11: local backups of ~/.ssix.
 *
 * Takes a manual backup from Settings, adds a credential, restores the
 * backup and expects the credential to be gone while the one made before
 * the backup stays. The restore keeps what it replaced as a
 * "before restore" backup.
 *
 * Restoring rewinds the shared data dir to this spec's own backup, so
 * only what this spec made in between is undone. A backup taken over a
 * damaged passwords file still restores, keeping the passwords saved now.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import {
  buttonInRow,
  click,
  createPasswordCredential,
  navigateTo,
  openSettingsTab,
  rightClick,
  textContentOf,
  waitForGone,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

async function openBackups(): Promise<void> {
  await openSettingsTab("sync");
  const create = await browser.$(sel.backupCreate);
  await create.waitForExist({ timeout: 10_000 });
  await create.scrollIntoView({ block: "center" });
}

describe("Backups", () => {
  it("restores a backup and keeps what it replaced", async () => {
    await waitForAppReady();
    await createPasswordCredential({ name: "cred-11-kept", username: "u", password: "p" });

    await openBackups();
    await click(sel.backupCreate);
    const notice = await browser.$(sel.backupNotice);
    await notice.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(notice)).toContain("ssix-backup-");

    await createPasswordCredential({ name: "cred-11-undone", username: "u", password: "p" });

    await openBackups();
    // Newest first: the first manual row is the backup taken above.
    const row = await browser.$(sel.backupRowByReason("manual"));
    await row.waitForExist({ timeout: 10_000 });
    await (await buttonInRow(row, sel.backupRestoreButton)).click();
    await (await browser.$(sel.restorePreview)).waitForExist({ timeout: 10_000 });
    // The preview names what the restore takes away before anything changes.
    await (await browser.$(sel.restorePreviewItem("cred-11-undone", "removed"))).waitForExist({
      timeout: 10_000,
    });
    await click(sel.restorePreviewRestore);
    await waitForGone(sel.restorePreview);
    await click(sel.backupRestoreConfirm);
    await waitForGone(sel.backupRestoreDialog);
    await (await browser.$(sel.backupRowByReason("before_restore"))).waitForExist({ timeout: 10_000 });
    // A row's right-click menu has its buttons' Restore… and Delete….
    await rightClick(sel.backupRowByReason("before_restore"));
    await (await browser.$(sel.backupMenuRestore)).waitForExist({ timeout: 10_000 });
    await click(sel.backupMenuDelete);
    await click(sel.backupDeleteConfirm);
    await waitForGone(sel.backupRowByReason("before_restore"));

    await navigateTo("credentials");
    await (await browser.$(sel.credentialRowByName("cred-11-kept"))).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.credentialRowByName("cred-11-undone"))).waitForExist({
      reverse: true,
      timeout: 10_000,
    });

    // The restored connection list is as private as the secrets beside it.
    const dataFile = join(currentTestDataDir()!, "data.json");
    expect(statSync(dataFile).mode & 0o777).toBe(0o600);
  });

  it("restores a backup whose passwords file is damaged, keeping the passwords saved now", async () => {
    await waitForAppReady();
    // As the copy taken before a restore keeps a damaged file.
    const secretsFile = join(currentTestDataDir()!, "secrets.json");
    const secrets = readFileSync(secretsFile);
    writeFileSync(secretsFile, '{"torn":"pw');
    try {
      await openBackups();
      await click(sel.backupCreate);
      await (await browser.$(sel.backupNotice)).waitForExist({ timeout: 10_000 });
    } finally {
      writeFileSync(secretsFile, secrets);
    }

    // Newest first: the backup just taken, above the one of the test before.
    const row = (await browser.$$(sel.backupRowByReason("manual")))[0];
    await (await buttonInRow(row, sel.backupRestoreButton)).click();
    await (await browser.$(sel.restorePreview)).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.restorePreviewSecretsUnreadable)).waitForExist({ timeout: 10_000 });
    await click(sel.restorePreviewRestore);
    await waitForGone(sel.restorePreview);
    await click(sel.backupRestoreConfirm);
    await waitForGone(sel.backupRestoreDialog);
    await rightClick(sel.backupRowByReason("before_restore"));
    await click(sel.backupMenuDelete);
    await click(sel.backupDeleteConfirm);
    await waitForGone(sel.backupRowByReason("before_restore"));
    // The backup's damaged file was not written back.
    expect(readFileSync(secretsFile, "utf8")).not.toContain('"torn"');
  });
});
