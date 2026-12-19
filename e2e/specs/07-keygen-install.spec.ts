/**
 * Spec 07: Generate SSH keypair, install on server-a, reconnect.
 *
 * Flow (matches the real UI):
 * 1. Create a password credential (used to bootstrap the install).
 * 2. Open the Add Credential form, name it "cred-a-key", switch to
 *    SSH-key mode, and use the embedded "Generate key…" dialog. The
 *    dialog generates a keypair and writes the private-key path back
 *    into the form. Submit the form to persist the key credential.
 * 3. Open the Install dialog from the new key credential's row, fill
 *    host/port/username/password (the password credential's secret),
 *    and submit — the backend appends the public key to the server's
 *    authorized_keys.
 * 4. Create a connection that uses the key credential and confirm the
 *    shell opens (key auth works without prompting).
 *
 * The first test saves the key path as `~/...`, as a user would type it: both
 * Install and the login must read it from the home folder.
 *
 * The second test does steps 2-4 with a key generated with a passphrase:
 * the credential has to keep it for the login to work.
 *
 * The third checks the Custom path field: `~/...` is refused under the field with
 * the form still open, and an absolute path in a new folder is taken.
 */
import { homedir } from "node:os";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  closeAllTabs,
  connectToConnection,
  createPasswordCredential,
  createDirectConnection,
  navigateTo,
  waitForTerminalContains,
  rowAction,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

/** Steps 2-4 above; returns once the shell shows its prompt. */
async function generateInstallAndConnect(input: {
  credentialName: string;
  connectionName: string;
  passphrase?: string;
  /** Save the generated path as `~/...`. */
  tildePath?: boolean;
}): Promise<void> {
  // Step 2 — open Add Credential form, switch to SSH-key, generate.
  await navigateTo("credentials");
  await (await browser.$(sel.addCredentialButton)).click();
  await (await browser.$(sel.credentialForm)).waitForExist({ timeout: 10_000 });
  await (await browser.$(sel.credentialFormName)).setValue(input.credentialName);
  await (await browser.$(sel.credentialFormUsername)).setValue(TARGETS.a.user);
  await (await browser.$(sel.credentialFormKindSshKey)).click();

  // Open the Generate Key dialog from inside the credential form.
  const genOpen = await browser.$(sel.generateKeyOpen);
  await genOpen.waitForClickable({ timeout: 10_000 });
  await genOpen.click();
  const genDialog = await browser.$(sel.generateKeyDialog);
  await genDialog.waitForExist({ timeout: 10_000 });
  if (input.passphrase) {
    await (await browser.$(sel.generateKeyPassphrase)).setValue(input.passphrase);
  }
  // Submit to generate the key. The dialog writes the private-key path
  // back into the credential form.
  await (await browser.$(sel.generateKeySubmit)).click();
  await genDialog.waitForExist({ reverse: true, timeout: 30_000 });

  // Wait for the generated path to appear in the form, then submit.
  const pathInput = await browser.$(sel.credentialFormPrivateKeyPath);
  await browser.waitUntil(
    async () => (await pathInput.getValue()).length > 0,
    { timeout: 10_000, timeoutMsg: "Generated key path was not populated" },
  );
  if (input.tildePath) {
    const generated = await pathInput.getValue();
    const home = `${homedir()}/`;
    expect(generated.startsWith(home)).toBe(true);
    await pathInput.setValue(`~/${generated.slice(home.length)}`);
  }
  await (await browser.$(sel.credentialFormSubmit)).click();
  await (await browser.$(sel.credentialForm)).waitForExist({
    reverse: true,
    timeout: 10_000,
  });

  // Step 3 — install the new public key onto server-a.
  const keyRow = await browser.$(
    `${sel.credentialList} [data-name="${input.credentialName}"]`,
  );
  await keyRow.waitForExist({ timeout: 10_000 });
  // Install public key… is in the row's menu, under its ⋯.
  const installBtn = await rowAction(keyRow, '[data-testid^="install-key-"]', sel.credentialRowMoreButton);
  await installBtn.waitForClickable({ timeout: 10_000 });
  await installBtn.click();
  const installDialog = await browser.$(sel.installKeyDialog);
  await installDialog.waitForExist({ timeout: 10_000 });
  await (await browser.$(sel.installKeyHost)).setValue(TARGETS.a.host);
  // Port input is preset; clear via setValue (which clears first).
  await (await browser.$(sel.installKeyPort)).setValue(String(TARGETS.a.sshPort));
  await (await browser.$(sel.installKeyUsername)).setValue(TARGETS.a.user);
  // A blank password is said under its field, which names it, and nothing is sent.
  await (await browser.$(sel.installKeySubmit)).click();
  const pwError = await browser.$(sel.installKeyPasswordError);
  await pwError.waitForExist({ timeout: 5_000, timeoutMsg: "no error under the blank password" });
  expect(await pwError.getText()).toBe("Password is required");
  expect(await (await browser.$(sel.installKeyPassword)).getAttribute("aria-describedby")).toBe("install-pw-error");
  await (await browser.$(sel.installKeyPassword)).setValue(TARGETS.a.password);
  await pwError.waitForExist({ reverse: true, timeout: 5_000 });
  await (await browser.$(sel.installKeySubmit)).click();
  // The install dialog deliberately stays open on success so the
  // user can read the confirmation message (P2-A10). Wait for the
  // success state, then close it explicitly via the Done button.
  await browser.waitUntil(
    async () => {
      const closeBtn = await browser.$(sel.installKeyClose);
      if (!(await closeBtn.isExisting())) return false;
      return (await closeBtn.getText()).trim() === "Done";
    },
    { timeout: 60_000, timeoutMsg: "install_public_key did not succeed" },
  );
  await (await browser.$(sel.installKeyClose)).click();
  await installDialog.waitForExist({ reverse: true, timeout: 10_000 });

  // Step 4 — connect with the key credential.
  await createDirectConnection({
    name: input.connectionName,
    host: TARGETS.a.host,
    port: TARGETS.a.sshPort,
    credentialName: input.credentialName,
  });
  await connectToConnection(input.connectionName);
  // Alpine ash prompt: `<host>:~$` (see spec 03 for context).
  await waitForTerminalContains("server-a:~$", 30_000);
}

describe("SSH keygen + install_public_key", () => {
  before(async () => {
    await waitForServers(["a"]);
  });

  it("generates a key, installs it, and reconnects with key auth", async () => {
    await waitForAppReady();

    // Step 1 — password credential we'll use to bootstrap the install.
    await createPasswordCredential({
      name: "cred-07-pw",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });

    await generateInstallAndConnect({
      credentialName: "cred-07-key",
      connectionName: "conn-07-key",
      tildePath: true,
    });
  });

  it("logs in with a key generated with a passphrase", async () => {
    await waitForAppReady();
    // The prompt check reads every open terminal, so the last test's must go.
    await closeAllTabs();

    await generateInstallAndConnect({
      credentialName: "cred-07-key-pp",
      connectionName: "conn-07-key-pp",
      passphrase: "e2e-key-passphrase",
    });
  });

  it("refuses a custom key path that is not absolute, then takes one that is", async () => {
    await waitForAppReady();
    await navigateTo("credentials");
    await (await browser.$(sel.addCredentialButton)).click();
    await (await browser.$(sel.credentialForm)).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.credentialFormName)).setValue("cred-07-key-custom");
    await (await browser.$(sel.credentialFormUsername)).setValue(TARGETS.a.user);
    await (await browser.$(sel.credentialFormKindSshKey)).click();
    const genOpen = await browser.$(sel.generateKeyOpen);
    await genOpen.waitForClickable({ timeout: 10_000 });
    await genOpen.click();
    const genDialog = await browser.$(sel.generateKeyDialog);
    await genDialog.waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.generateKeyStorageCustom)).click();

    const customPath = await browser.$(sel.generateKeyCustomPath);
    await customPath.setValue("~/id_e2e_07");
    await (await browser.$(sel.generateKeySubmit)).click();
    // Caught by the form, under the path field, before anything is sent.
    const error = await browser.$(sel.generateKeyCustomPathError);
    await error.waitForExist({ timeout: 10_000 });
    expect(await error.getText()).toBe("Custom path must be an absolute path; ~ is not expanded");
    expect(await genDialog.isExisting()).toBe(true);

    // In a folder that does not exist yet, under a name with a dot in it.
    const path = `/tmp/ssix-e2e-07-${Date.now()}/id_ed25519.work`;
    await customPath.setValue(path);
    await (await browser.$(sel.generateKeySubmit)).click();
    await genDialog.waitForExist({ reverse: true, timeout: 30_000 });
    expect(await (await browser.$(sel.credentialFormPrivateKeyPath)).getValue()).toBe(path);
    await (await browser.$(sel.credentialFormSubmit)).click();
    await (await browser.$(sel.credentialForm)).waitForExist({
      reverse: true,
      timeout: 10_000,
    });
  });
});
