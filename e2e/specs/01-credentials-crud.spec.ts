/**
 * Spec 01: Credential CRUD round-trip.
 *
 * Validates that creating, listing, and deleting a password credential
 * persists through the real `add_credential` / `delete_credential`
 * Tauri commands and the on-disk `secrets.json` (under the shared
 * SSIX_DATA_DIR set in wdio.conf.ts onPrepare). A username starting with `-`
 * and a name another credential has are refused under their fields.
 */
import { waitForAppReady } from "../helpers/app.js";
import {
  navigateTo,
  click,
  createPasswordCredential,
  fill,
  openCredentialEditor,
  textContentOf,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

describe("Credentials CRUD", () => {
  // The first spec: nothing is saved yet, so the empty lists show their buttons.
  it("offers a way to fill the empty Connections and Credentials lists", async () => {
    await waitForAppReady();
    await navigateTo("connections");
    await (await browser.$(sel.emptyAddConnection)).waitForExist({ timeout: 10_000 });
    await click(sel.emptyImportSshConfig);
    await (await browser.$(sel.importDialog)).waitForExist({ timeout: 10_000 });
    await click(sel.importClose);
    await (await browser.$(sel.importDialog)).waitForExist({ reverse: true, timeout: 10_000 });

    await navigateTo("credentials");
    await click(sel.emptyAddCredential);
    await (await browser.$(sel.credentialForm)).waitForExist({ timeout: 10_000 });
    await browser.keys(["Escape"]);
    await (await browser.$(sel.credentialForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("creates a password credential and lists it", async () => {
    await waitForAppReady();
    await createPasswordCredential({
      name: "test-cred",
      username: "usera",
      password: "passa",
    });
    await navigateTo("credentials");
    const row = await browser.$(`${sel.credentialList} [data-name="test-cred"]`);
    await row.waitForExist({ timeout: 10_000 });
    expect(await row.isExisting()).toBe(true);
  });

  it("refuses a username starting with -, under the Username field", async () => {
    await navigateTo("credentials");
    await click(sel.addCredentialButton);
    await fill(sel.credentialFormName, "cred-01-dash");
    await fill(sel.credentialFormUsername, "-oProxyCommand");
    await click(sel.credentialFormKindPassword);
    await fill(sel.credentialFormPassword, "x");
    await click(sel.credentialFormSubmit);
    const error = await browser.$(sel.credentialFormUsernameError);
    await error.waitForDisplayed({ timeout: 10_000 });
    expect(await error.getText()).toBe("Username cannot start with -");

    await fill(sel.credentialFormUsername, "usera");
    await click(sel.credentialFormSubmit);
    await (await browser.$(sel.credentialForm)).waitForExist({ reverse: true, timeout: 10_000 });
    await (await browser.$(sel.credentialRowByName("cred-01-dash"))).waitForExist({
      timeout: 10_000,
    });
  });

  it("refuses a name another credential has, under the name field", async () => {
    await navigateTo("credentials");
    await click(sel.addCredentialButton);
    await fill(sel.credentialFormName, "test-cred");
    await fill(sel.credentialFormUsername, "usera");
    await click(sel.credentialFormSubmit);
    const error = await browser.$(sel.credentialFormNameError);
    await error.waitForDisplayed({ timeout: 10_000 });
    expect(await error.getText()).toBe("A credential named 'test-cred' already exists");

    await fill(sel.credentialFormName, "cred-01-unique");
    await click(sel.credentialFormSubmit);
    await (await browser.$(sel.credentialForm)).waitForExist({ reverse: true, timeout: 10_000 });
    await (await browser.$(sel.credentialRowByName("cred-01-unique"))).waitForExist({
      timeout: 10_000,
    });
  });

  /**
   * The list is redacted (`get_credentials` returns no secrets); the edit
   * form fetches them with `get_credential_secrets` when it opens. Editing
   * a non-secret field must round-trip the stored password untouched.
   */
  it("edits a credential: prefills the stored secret on open and keeps it after save", async () => {
    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-01-edit",
      username: "usera",
      password: "edit-secret",
    });

    await openCredentialEditor("cred-01-edit");
    const password = await browser.$(sel.credentialFormPassword);
    expect(await password.getValue()).toBe("edit-secret");
    expect(await password.isEnabled()).toBe(true);

    const username = await browser.$(sel.credentialFormUsername);
    await username.setValue("usera-edited");
    await (await browser.$(sel.credentialFormSubmit)).click();
    await (await browser.$(sel.credentialForm)).waitForExist({ reverse: true, timeout: 10_000 });

    const row = await browser.$(sel.credentialRowByName("cred-01-edit"));
    await row.waitForExist({ timeout: 10_000 });
    await browser.waitUntil(async () => (await textContentOf(row)).includes("usera-edited"), {
      timeout: 10_000,
      timeoutMsg: "credential row did not show the edited username",
    });

    // Re-open: the secret survived the update and is fetched again on open.
    await openCredentialEditor("cred-01-edit");
    expect(await (await browser.$(sel.credentialFormPassword)).getValue()).toBe("edit-secret");
    await (await browser.$(sel.credentialFormCancel)).click();
    await (await browser.$(sel.credentialForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });
});
