/**
 * Spec 02: Connection CRUD round-trip.
 *
 * Creates a credential, then a Direct connection that references it.
 * Asserts the connection appears in the list (round-tripped through
 * `add_connection` and `data.json`) and that the form opens in the side
 * panel with the list still on screen, then covers the credential rules:
 *   - a connection cannot be saved without a credential;
 *   - a refused save deletes the inline credential it created;
 *   - a clone keeps every field of its form;
 *   - a refused clone deletes the inline credential its form created;
 *   - deleting a connection with an inline credential asks once, not twice;
 *   - a credential that connections use cannot be deleted;
 *   - spaces around a host are not saved, and a host known_hosts could not
 *     record is refused under its field;
 *   - after a save, the next connection edited still asks before discarding;
 *   - extra SSH arguments over the limit are refused under their field.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS } from "../helpers/docker.js";
import {
  navigateTo,
  click,
  clickDialogFooterButton,
  createPasswordCredential,
  createDirectConnection,
  ensureConnectionRowsLayout,
  fill,
  openConnectionEditor,
  pickOption,
  saveConnectionForm,
  textContentOf,
  buttonInRow,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

async function openCloneForm(name: string): Promise<void> {
  await ensureConnectionRowsLayout();
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  await (await buttonInRow(row, sel.connectionRowCloneButton)).click();
}

/** Use the Password tab and tick "save as a named credential". */
async function fillInlineCredentialToSave(credentialName: string): Promise<void> {
  await click(sel.connectionFormAuthPassword);
  await fill(sel.connectionFormInlineUsername, TARGETS.a.user);
  await fill(sel.connectionFormInlinePassword, TARGETS.a.password);
  await click(sel.connectionFormSaveCredential);
  await fill(sel.connectionFormSaveCredentialName, credentialName);
}

/**
 * Wait for the save to be refused because `takenName` is taken, then save
 * under `freeName`. The refusal must have deleted the credential the form
 * created, so the retry creates `credentialName` once, not twice.
 */
async function saveUnderFreeNameAndExpectOneCredential(
  takenName: string,
  freeName: string,
  credentialName: string,
): Promise<void> {
  // Re-query each poll: the error line only appears once the save is refused.
  await browser.waitUntil(
    async () => {
      const formError = await browser.$(sel.connectionFormError);
      return (
        (await formError.isExisting()) &&
        (await textContentOf(formError)).includes(`connection named '${takenName}'`)
      );
    },
    { timeout: 10_000, timeoutMsg: `the taken name ${takenName} should refuse the save` },
  );

  await fill(sel.connectionFormName, freeName);
  await saveConnectionForm();
  await navigateTo("credentials");
  await (await browser.$(sel.credentialRowByName(credentialName))).waitForExist({
    timeout: 10_000,
  });
  expect(await browser.$$(sel.credentialRowByName(credentialName)).length).toBe(1);
}

describe("Connections CRUD", () => {
  it("creates a Direct connection referencing a credential", async () => {
    await waitForAppReady();
    await createPasswordCredential({
      name: "cred-a",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createDirectConnection({
      name: "conn-a",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-a",
    });
    await navigateTo("connections");
    const row = await browser.$(sel.connectionRowByName("conn-a"));
    await row.waitForExist({ timeout: 10_000 });
    expect(await row.isExisting()).toBe(true);
  });

  it("saves a host without the spaces typed around it", async () => {
    await createDirectConnection({
      name: "conn-padded-host",
      host: `  ${TARGETS.a.host} `,
      port: TARGETS.a.sshPort,
      credentialName: "cred-a",
    });
    await openConnectionEditor("conn-padded-host");
    expect(await (await browser.$(sel.connectionFormHost)).getValue()).toBe(TARGETS.a.host);
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("refuses a host known_hosts could not record, under the Host field", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, "conn-bad-host");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, "#web");
    await clickDialogFooterButton(sel.connectionFormSubmit);
    const hostError = await browser.$(sel.connectionFormHostError);
    await hostError.waitForDisplayed({ timeout: 10_000 });
    expect(await hostError.getText()).toContain("not start with - or #");
    expect(await (await browser.$(sel.connectionFormHost)).getAttribute("aria-invalid")).toBe(
      "true",
    );
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.connectionDiscard)).waitForExist({ timeout: 5_000 });
    await click(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("still asks before discarding edits in the next connection after a save", async () => {
    await openConnectionEditor("conn-padded-host");
    await saveConnectionForm();
    await openConnectionEditor("conn-a");
    await fill(sel.connectionFormName, "conn-a-unsaved");
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.connectionDiscard)).waitForExist({ timeout: 5_000 });
    await click(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
    await (await browser.$(sel.connectionRowByName("conn-a"))).waitForExist({ timeout: 10_000 });
  });

  it("refuses extra SSH arguments over the limit under their field", async () => {
    await openConnectionEditor("conn-a");
    await fill(sel.connectionFormExtraArgs, "a".repeat(1025));
    await click(sel.connectionFormSubmit);
    const error = await browser.$(sel.connectionFormExtraArgsError);
    await error.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(error)).toContain("1024 characters or fewer");
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.connectionDiscard)).waitForExist({ timeout: 5_000 });
    await click(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("opens the connection form in the side panel, beside the list", async () => {
    await ensureConnectionRowsLayout();
    await click(sel.addConnectionButton);
    const panel = await browser.$(sel.appPanelSlot);
    await (await panel.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
    const row = await browser.$(sel.connectionRowByName("conn-a"));
    expect(await row.isDisplayed()).toBe(true);
    // The form scrolls inside the panel, so the page has nothing of its own to scroll (#69).
    const pageOverflow = await browser.execute(
      () => document.documentElement.scrollHeight - window.innerHeight,
    );
    expect(pageOverflow).toBeLessThanOrEqual(0);
    // Working in the view beside it leaves the panel open. Not on a row: clicking one connects.
    await click(sel.connectionSearchInput);
    expect(await (await browser.$(sel.connectionForm)).isExisting()).toBe(true);
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("filters the list client-side as the user types", async () => {
    await createDirectConnection({
      name: "conn-a-other",
      host: TARGETS.b.host,
      port: TARGETS.b.sshPort,
      credentialName: "cred-a",
    });
    await navigateTo("connections");
    await (await browser.$(sel.connectionRowByName("conn-a-other"))).waitForExist({ timeout: 10_000 });

    const search = await browser.$(sel.connectionSearchInput);
    await search.setValue("other");
    await browser.waitUntil(
      async () => !(await (await browser.$(sel.connectionRowByName("conn-a"))).isExisting()),
      { timeout: 5_000, timeoutMsg: "non-matching row should disappear" },
    );
    expect(await (await browser.$(sel.connectionRowByName("conn-a-other"))).isExisting()).toBe(true);

    // Terms are AND-matched; a token that matches nothing empties the list.
    await search.setValue("other nope");
    await browser.waitUntil(
      async () => !(await (await browser.$(sel.connectionRowByName("conn-a-other"))).isExisting()),
      { timeout: 5_000 },
    );
    // An empty result says so, not that there are no connections at all.
    await (await browser.$(sel.connectionsNoMatch)).waitForExist({ timeout: 5_000 });

    // Clearing restores the full list without a reload.
    await (await browser.$(sel.connectionSearchClear)).click();
    await (await browser.$(sel.connectionRowByName("conn-a"))).waitForExist({ timeout: 5_000 });
    expect(await (await browser.$(sel.connectionRowByName("conn-a-other"))).isExisting()).toBe(true);
  });

  it("requires a credential and keeps the one picked through a refused save", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, "conn-a-checked");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));

    // No credential picked: the save is refused and the picker is flagged.
    await clickDialogFooterButton(sel.connectionFormSubmit);
    const credentialError = await browser.$(sel.connectionFormCredentialError);
    await credentialError.waitForDisplayed({ timeout: 10_000 });
    expect(await credentialError.getText()).toBe("Credential is required");
    const picker = await browser.$(sel.connectionFormCredential);
    expect(await picker.getAttribute("aria-invalid")).toBe("true");

    await pickOption(sel.connectionFormCredential, "cred-a");
    await credentialError.waitForExist({ reverse: true, timeout: 5_000 });

    // A save refused for another reason must not drop the picked credential
    // (a form reset after the refusal used to put the picker back to None).
    await fill(sel.connectionFormPort, "not-a-port");
    await clickDialogFooterButton(sel.connectionFormSubmit);
    const formError = await browser.$(sel.connectionFormError);
    await browser.waitUntil(
      async () => (await textContentOf(formError)).includes("port fields"),
      { timeout: 10_000, timeoutMsg: "the bad port should refuse the save" },
    );
    expect(await textContentOf(picker)).toContain("cred-a");

    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));
    await saveConnectionForm();
    await (await browser.$(sel.connectionRowByName("conn-a-checked"))).waitForExist({
      timeout: 10_000,
    });
  });

  it("deletes the credential it made when the connection save is refused", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    // "conn-a" is taken, so the backend refuses this connection after the
    // form has already created its inline credential.
    await fill(sel.connectionFormName, "conn-a");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));
    await fillInlineCredentialToSave("cred-02-inline");
    await clickDialogFooterButton(sel.connectionFormSubmit);
    await saveUnderFreeNameAndExpectOneCredential("conn-a", "conn-a-inline", "cred-02-inline");
  });

  it("saves every field of the clone form", async () => {
    await openCloneForm("conn-a");
    await fill(sel.connectionFormName, "conn-a-clone");
    // Tags used to be dropped: a clone only kept name, host, port and credential.
    const tagsInput = await browser.$("#tags");
    await tagsInput.waitForExist({ timeout: 10_000 });
    await tagsInput.click();
    await tagsInput.setValue("cloned");
    await browser.keys(["Enter"]);
    await saveConnectionForm();

    const clone = await browser.$(sel.connectionRowByName("conn-a-clone"));
    await clone.waitForExist({ timeout: 10_000 });
    expect(await clone.getAttribute("aria-label")).toContain("tagged cloned");
  });

  it("deletes the credential a refused clone made", async () => {
    await openCloneForm("conn-a");
    // "conn-a-other" is taken, so the clone is refused after the form has
    // created its inline credential.
    await fill(sel.connectionFormName, "conn-a-other");
    await fillInlineCredentialToSave("cred-02-clone");
    await clickDialogFooterButton(sel.connectionFormSubmit);
    await saveUnderFreeNameAndExpectOneCredential(
      "conn-a-other",
      "conn-a-clone-inline",
      "cred-02-clone",
    );
  });

  it("deletes a connection with an inline credential after one confirmation", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, "conn-02-inline-delete");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));
    await click(sel.connectionFormAuthPassword);
    await fill(sel.connectionFormInlineUsername, TARGETS.a.user);
    await fill(sel.connectionFormInlinePassword, TARGETS.a.password);
    await saveConnectionForm();

    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-02-inline-delete"));
    await row.waitForExist({ timeout: 10_000 });
    await (await buttonInRow(row, sel.connectionRowDeleteButton)).click();
    await clickDialogFooterButton(sel.confirmDeleteConnectionConfirm);

    // Looked up afresh on each try: a lookup that lands mid-removal throws a stale element error.
    await browser.waitUntil(
      async () =>
        !(await (await browser.$(sel.connectionRowByName("conn-02-inline-delete"))).isExisting()),
      { timeout: 10_000, timeoutMsg: "One confirmation should delete the connection" },
    );
  });

  it("refuses to delete a credential that connections use", async () => {
    await navigateTo("credentials");
    const row = await browser.$(sel.credentialRowByName("cred-a"));
    await row.waitForExist({ timeout: 10_000 });
    // Row actions are revealed on hover or focus.
    await browser.execute((el: HTMLElement) => el.focus(), row as unknown as HTMLElement);
    const deleteButton = await row.$(sel.credentialRowDeleteButton);
    await deleteButton.waitForClickable({ timeout: 10_000 });
    await deleteButton.click();

    // A confirmation sits in the middle of the window, not in the side panel.
    const placement = await browser.execute((selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return {
        offCentreX: Math.abs(box.left + box.width / 2 - window.innerWidth / 2),
        offCentreY: Math.abs(box.top + box.height / 2 - window.innerHeight / 2),
        inPanel: !!document.querySelector(selector)!.closest('[data-testid="app-panel-slot"]'),
        dimmed: !!document.querySelector('[data-slot="dialog-overlay"]'),
      };
    }, sel.confirmDeleteCredential);
    expect(placement.offCentreX).toBeLessThan(2);
    expect(placement.offCentreY).toBeLessThan(2);
    expect(placement.inPanel).toBe(false);
    expect(placement.dimmed).toBe(true);

    await clickDialogFooterButton(sel.confirmDeleteCredentialConfirm);

    const error = await browser.$(sel.confirmDeleteCredentialError);
    await error.waitForDisplayed({ timeout: 10_000 });
    expect(await error.getText()).toContain("'cred-a' is used by conn-a");
    await browser.keys(["Escape"]);
    await (await browser.$(sel.confirmDeleteCredential)).waitForExist({
      reverse: true,
      timeout: 10_000,
    });
    expect(await row.isExisting()).toBe(true);
  });
});
