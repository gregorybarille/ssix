/**
 * Spec 24: where saved passwords are kept (Settings › Security).
 *
 * The runner starts the app inside an unlocked gnome-keyring
 * (e2e/docker/entrypoint.sh), so on Linux the secrets are sealed with a key in
 * the Secret Service from the first launch, and every other spec saves its
 * passwords that way. Locking needs a restart, which this suite does not do:
 * the unit tests cover the locked store and the unlock.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import { sel } from "../helpers/selectors.js";
import {
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  navigateTo,
  openSettingsTab,
  textContentOf,
  waitForTerminalContains,
} from "../helpers/flows.js";

const storeOf = async () => (await browser.$(sel.secretsStore)).getAttribute("data-store");
const secretsFile = () => readFileSync(join(process.env.SSIX_DATA_DIR!, "secrets.json"), "utf8");

async function waitForStore(store: string) {
  await browser.waitUntil(async () => (await storeOf()) === store, {
    timeout: 10_000,
    timeoutMsg: `Secrets never moved to ${store}`,
  });
}

async function connectAgain() {
  await closeAllTabs();
  await navigateTo("connections");
  await connectToConnection("conn-24");
  await waitForTerminalContains("server-b:~$", 30_000);
  await closeAllTabs();
}

describe("Saved passwords", () => {
  before(async () => {
    await waitForServers(["b"]);
    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-24",
      username: TARGETS.b.user,
      password: TARGETS.b.password,
    });
    await createDirectConnection({
      name: "conn-24",
      host: TARGETS.b.host,
      port: TARGETS.b.sshPort,
      credentialName: "cred-24",
    });
  });

  it("keeps them encrypted with a key in the system keychain on Linux", async () => {
    await openSettingsTab("security");
    await (await browser.$(sel.secretsStore)).waitForDisplayed();
    expect(await storeOf()).toBe("keychain");
    expect(secretsFile()).not.toContain(TARGETS.b.password);
    await connectAgain();
  });

  it("moves them under a master password, checked in the form first", async () => {
    await openSettingsTab("security");
    await click(sel.secretsMasterPassword);
    const password = await browser.$(sel.masterPasswordInput);
    await password.waitForDisplayed();

    await password.setValue("short");
    await click(sel.masterPasswordSubmit);
    const tooShort = await browser.$(sel.masterPasswordError);
    await tooShort.waitForDisplayed();
    expect(await textContentOf(tooShort)).toContain("at least 8");

    await password.setValue("e2e master password");
    await (await browser.$(sel.masterPasswordConfirm)).setValue("e2e master pasword");
    await click(sel.masterPasswordSubmit);
    const differ = await browser.$(sel.masterPasswordConfirmError);
    await differ.waitForDisplayed();
    expect(await storeOf()).toBe("keychain");

    await (await browser.$(sel.masterPasswordConfirm)).setValue("e2e master password");
    await click(sel.masterPasswordSubmit);
    await (await browser.$(sel.masterPasswordDialog)).waitForExist({ reverse: true, timeout: 10_000 });
    await waitForStore("password");
    expect(secretsFile()).not.toContain(TARGETS.b.password);
    await connectAgain();
  });

  it("moves them back to the keychain", async () => {
    await openSettingsTab("security");
    await click(sel.secretsUseKeychain);
    await waitForStore("keychain");
    await connectAgain();
  });
});
