/**
 * Spec 11: local backups of ~/.ssix.
 *
 * Takes a manual backup from Settings, adds a credential, restores the
 * backup and expects the credential to be gone while the one made before
 * the backup stays. The restore keeps what it replaced as a
 * "before restore" backup.
 *
 * Restoring rewinds the shared data dir to this spec's own backup, so
 * only what this spec made in between is undone.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import {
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
    const restore = await row.$(sel.backupRestoreButton);
    await restore.scrollIntoView({ block: "center" });
    await restore.click();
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
});
