/**
 * Spec 02: Connection CRUD round-trip.
 *
 * Creates a credential, then a Direct connection that references it.
 * Asserts the connection appears in the list (round-tripped through
 * `add_connection` and `data.json`) and that the form opens in the side
 * panel with the list still on screen, then covers the credential rules:
 *   - a connection cannot be saved without a credential (the picker is focused);
 *   - "New credential…" in the picker saves a named credential with it;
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
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS } from "../helpers/docker.js";
import {
  buttonInRow,
  navigateTo,
  click,
  clickDialogFooterButton,
  createPasswordCredential,
  createDirectConnection,
  ensureConnectionRowsLayout,
  fill,
  openConnectionEditor,
  openFoldFor,
  pickOption,
  saveConnectionForm,
  textContentOf,
  rowAction,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

async function openCloneForm(name: string): Promise<void> {
  await ensureConnectionRowsLayout();
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  await (await rowAction(row, sel.connectionRowCloneButton)).click();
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
 * Save a connection named `name` in `data.json` without the app knowing, as a
 * second SSIX would. The form checks a name against the list it shows, so this
 * is a name only the backend can refuse; the returned function removes it again.
 */
function takeNameBehindTheApp(name: string): () => void {
  const file = join(currentTestDataDir() ?? "", "data.json");
  const edit = (change: (connections: { id: string; name: string }[]) => typeof connections) => {
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.connections = change(data.connections);
    writeFileSync(file, JSON.stringify(data, null, 2));
  };
  edit((all) => [...all, { ...all.find((c) => c.name === "conn-a")!, id: randomUUID(), name }]);
  return () => edit((all) => all.filter((c) => c.name !== name));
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

  it("draws every tile the same size, whatever its tags", async () => {
    await createDirectConnection({
      name: "conn-a-tagged",
      host: TARGETS.b.host,
      port: TARGETS.b.sshPort,
      credentialName: "cred-a",
      tags: ["web", "production", "europe-west", "customer-facing", "critical", "a-tag-too-long-for-a-tile-of-any-width"],
    });
    // Enough of them that some tiles are off screen: those are sized before they are drawn.
    const file = join(currentTestDataDir() ?? "", "data.json");
    const rewrite = (change: (all: { id: string; name: string }[]) => typeof all) => {
      const data = JSON.parse(readFileSync(file, "utf8"));
      data.connections = change(data.connections);
      writeFileSync(file, JSON.stringify(data, null, 2));
    };
    rewrite((all) => [
      ...all,
      ...Array.from({ length: 40 }, (_, n) => ({
        ...all.find((c) => c.name === "conn-a")!,
        id: randomUUID(),
        name: `conn-a-tile-${n}`,
      })),
    ]);
    await browser.refresh();
    await waitForAppReady();
    // From the list, whose rows are lower: a tile must not keep the height of the row it replaces.
    await ensureConnectionRowsLayout();
    await click(sel.layoutToggleList);
    await (await browser.$('[data-testid="connection-list-rows"]')).waitForExist({ timeout: 10_000 });
    await click(sel.layoutToggleTile);
    await (await browser.$('[data-testid="connection-grid"]')).waitForExist({ timeout: 10_000 });
    const sizes = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="connection-grid"] > [role="listitem"]')].map((card) => {
        const box = card.getBoundingClientRect();
        // Nothing of a card may reach past its edge, a long tag included.
        return `${Math.round(box.width)}x${Math.round(box.height)} ${card.scrollWidth <= card.clientWidth}`;
      }),
    );
    expect(sizes.length).toBeGreaterThan(40);
    // One size, named in the failure when there are more.
    expect([...new Set(sizes)]).toEqual([sizes[0]]);
    expect(sizes[0].endsWith("true")).toBe(true);
    await click(sel.layoutToggleList);
    await (await browser.$('[data-testid="connection-list-rows"]')).waitForExist({ timeout: 10_000 });
    rewrite((all) => all.filter((c) => !c.name.startsWith("conn-a-tile-")));
    await browser.refresh();
    await waitForAppReady();
    await ensureConnectionRowsLayout();
    await (await browser.$(sel.connectionRowByName("conn-a-tagged"))).waitForExist({ timeout: 10_000 });
  });

  it("keeps the optional fields in a closed fold that a refused save opens", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    const toggle = await browser.$(sel.connectionFormAdvancedToggle);
    await toggle.waitForExist({ timeout: 10_000 });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await (await browser.$(sel.connectionFormProxyCommand)).isDisplayed()).toBe(false);

    await fill(sel.connectionFormName, "conn-02-fold");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await pickOption(sel.connectionFormCredential, "cred-a");
    await fill(sel.connectionFormProxyCommand, "nc %Z");
    await click(sel.connectionFormAdvancedToggle);
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");

    await clickDialogFooterButton(sel.connectionFormSubmit);
    const proxyError = await browser.$(sel.connectionFormProxyCommandError);
    await proxyError.waitForDisplayed({ timeout: 10_000 });
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    await clickDialogFooterButton(sel.connectionFormCancel);
    await clickDialogFooterButton(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("tests a connection before it is saved: signs in, or says why not", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));
    await pickOption(sel.connectionFormCredential, "cred-a");

    // Test sits between Cancel and the button that saves.
    const footer = await browser.execute(
      (test) =>
        [...(document.querySelector(test)?.parentElement?.querySelectorAll("button") ?? [])].map(
          (button) => button.textContent,
        ),
      sel.connectionFormTest,
    );
    expect(footer).toEqual(["Cancel", "Test", "Create"]);

    await clickDialogFooterButton(sel.connectionFormTest);
    const result = await browser.$(sel.connectionFormTestResult);
    await browser.waitUntil(async () => (await result.isExisting()) && (await result.getAttribute("data-outcome")) === "ok", {
      timeout: 30_000,
      timeoutMsg: "the test never reported a sign-in",
    });
    expect(await result.getText()).toMatch(/^Test passed: connected in \d+\.\d s/);

    // Nothing listens on port 1: refused before any login, so no server counts a failure.
    await fill(sel.connectionFormPort, "1");
    await clickDialogFooterButton(sel.connectionFormTest);
    await browser.waitUntil(async () => (await result.getAttribute("data-outcome")) === "error", {
      timeout: 30_000,
      timeoutMsg: "the test never reported the refused connection",
    });
    // Nothing was saved.
    await clickDialogFooterButton(sel.connectionFormCancel);
    await clickDialogFooterButton(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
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
    // The refused field is brought into view and focused.
    await browser.waitUntil(() => picker.isFocused(), {
      timeout: 5_000,
      timeoutMsg: "the refused credential picker should take focus",
    });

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

  it("starts a new credential from the credential picker", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, "conn-02-newcred");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));

    // The item is not a value, so pickOption's check of the trigger's text
    // does not apply: choose it with the keyboard, as pickOption does.
    await click(sel.connectionFormCredential);
    const item = await browser.$(sel.connectionFormCredentialNew);
    await item.waitForExist({ timeout: 10_000 });
    await browser.execute((node: HTMLElement) => node.focus(), item as unknown as HTMLElement);
    await browser.keys(["Enter"]);

    const username = await browser.$(sel.connectionFormInlineUsername);
    await browser.waitUntil(() => username.isFocused(), {
      timeout: 5_000,
      timeoutMsg: "New credential should land in the username field",
    });
    expect(
      await (await browser.$(sel.connectionFormSaveCredential)).getAttribute("data-state"),
    ).toBe("checked");
    await fill(sel.connectionFormInlineUsername, TARGETS.a.user);
    await fill(sel.connectionFormInlinePassword, TARGETS.a.password);
    await fill(sel.connectionFormSaveCredentialName, "cred-02-new");
    await saveConnectionForm();

    await navigateTo("credentials");
    await (await browser.$(sel.credentialRowByName("cred-02-new"))).waitForExist({
      timeout: 10_000,
    });
  });

  it("deletes the credential it made when the connection save is refused", async () => {
    await navigateTo("connections");
    await click(sel.addConnectionButton);
    await fill(sel.connectionFormName, "conn-a");
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await fill(sel.connectionFormHost, TARGETS.a.host);
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));
    await fillInlineCredentialToSave("cred-02-inline");
    // A name in the list is refused under the field, before any credential is made.
    await clickDialogFooterButton(sel.connectionFormSubmit);
    const nameError = await browser.$(sel.connectionFormNameError);
    await nameError.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(nameError)).toContain("connection named 'conn-a'");

    // A name taken behind the app is refused by the backend, after the form
    // has already created its inline credential.
    const giveBack = takeNameBehindTheApp("conn-02-hidden");
    try {
      await fill(sel.connectionFormName, "conn-02-hidden");
      await clickDialogFooterButton(sel.connectionFormSubmit);
      await saveUnderFreeNameAndExpectOneCredential(
        "conn-02-hidden",
        "conn-a-inline",
        "cred-02-inline",
      );
    } finally {
      giveBack();
    }
  });

  it("saves every field of the clone form", async () => {
    await openCloneForm("conn-a");
    await fill(sel.connectionFormName, "conn-a-clone");
    // Tags used to be dropped: a clone only kept name, host, port and credential.
    await openFoldFor("#tags");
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
    // Taken behind the app, so the clone is refused by the backend after the
    // form has created its inline credential.
    const giveBack = takeNameBehindTheApp("conn-02-hidden-clone");
    try {
      await fill(sel.connectionFormName, "conn-02-hidden-clone");
      await fillInlineCredentialToSave("cred-02-clone");
      await clickDialogFooterButton(sel.connectionFormSubmit);
      await saveUnderFreeNameAndExpectOneCredential(
        "conn-02-hidden-clone",
        "conn-a-clone-inline",
        "cred-02-clone",
      );
    } finally {
      giveBack();
    }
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
    const deleteItem = await rowAction(row, sel.connectionRowDeleteButton);
    // The menu starts with its buttons' action, as the play button says it.
    const items = await browser.execute(() =>
      [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => item.textContent),
    );
    expect(items[0]).toBe("Connect");
    expect(items).toContain("Edit…");
    await deleteItem.click();
    await clickDialogFooterButton(sel.confirmDeleteConnectionConfirm);

    // Looked up afresh on each try: a lookup that lands mid-removal throws a stale element error.
    await browser.waitUntil(
      async () =>
        !(await (await browser.$(sel.connectionRowByName("conn-02-inline-delete"))).isExisting()),
      { timeout: 10_000, timeoutMsg: "One confirmation should delete the connection" },
    );
  });

  it("hides the addresses, which an open row and a tile's tooltip still say", async () => {
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-a"));
    // The port shows unless it is 22, which it is in Docker and not in CI.
    const { host, sshPort } = TARGETS.a;
    const address = sshPort === 22 ? host : `${host}:${sshPort}`;
    expect(await textContentOf(await row.$(sel.connectionDetails))).toBe(address);
    const toggle = async () => {
      await click(sel.viewOptions);
      await click(sel.showAddresses);
      await (await browser.$(sel.showAddresses)).waitForExist({ timeout: 10_000, reverse: true });
    };
    await toggle();
    await (await row.$(sel.connectionDetails)).waitForExist({ timeout: 10_000, reverse: true });

    // A row opens on its details, and closes again.
    await (await buttonInRow(row, sel.connectionExpand)).click();
    const details = await row.$(sel.connectionDetailsOpen);
    await details.waitForExist({ timeout: 10_000 });
    expect(await details.getText()).toContain(`${TARGETS.a.host}:${TARGETS.a.sshPort}`);
    await (await buttonInRow(row, sel.connectionExpand)).click();
    await details.waitForExist({ timeout: 10_000, reverse: true });

    // A tile has the tooltip instead.
    await click(sel.layoutToggleTile);
    const tile = await browser.$(sel.connectionRowByName("conn-a"));
    expect(await (await tile.$(sel.connectionExpand)).isExisting()).toBe(false);
    await tile.moveTo();
    const tooltip = await browser.$(sel.connectionTooltip);
    await tooltip.waitForExist({ timeout: 10_000 });
    expect(await tooltip.getText()).toContain(`${TARGETS.a.host}:${TARGETS.a.sshPort}`);
    // Back to the list: `ensureConnectionRowsLayout` takes the tiles for a list too.
    await click(sel.layoutToggleList);
    await (await (await browser.$(sel.connectionRowByName("conn-a"))).$(sel.connectionExpand)).waitForExist({ timeout: 10_000 });

    // Cmd/Ctrl+K follows the same switch.
    const inPalette = async () => {
      await browser.keys(["Control", "k"]);
      const option = await browser.$(sel.connectPickerOption("conn-a"));
      await option.waitForExist({ timeout: 10_000 });
      const text = await textContentOf(option);
      await browser.keys(["Escape"]);
      await (await browser.$(sel.connectPickerInput)).waitForExist({ timeout: 10_000, reverse: true });
      return text;
    };
    expect(await inPalette()).toBe("conn-a");

    await toggle();
    // Looked up again: the list was drawn anew for the tiles and back.
    await (await (await browser.$(sel.connectionRowByName("conn-a"))).$(sel.connectionDetails)).waitForExist({ timeout: 10_000 });
    expect(await inPalette()).toContain(TARGETS.a.host);
  });

  it("lists the connections that use a credential instead of deleting it, and comes back from editing one", async () => {
    await navigateTo("credentials");
    const row = await browser.$(sel.credentialRowByName("cred-a"));
    await row.waitForExist({ timeout: 10_000 });
    // Delete… is in the row's menu, under its ⋯.
    const deleteButton = await rowAction(row, sel.credentialRowDeleteButton, sel.credentialRowMoreButton);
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

    // Delete waits for the connections that use it, which are listed.
    expect(await (await browser.$(sel.confirmDeleteCredentialConfirm)).isEnabled()).toBe(false);
    await click(sel.confirmDeleteCredentialEdit("conn-a"));

    // Its form, in Connections; closing it brings the question back, in Credentials.
    const name = await browser.$(sel.connectionFormName);
    await name.waitForDisplayed({ timeout: 10_000 });
    expect(await name.getValue()).toBe("conn-a");
    await clickDialogFooterButton(sel.connectionFormCancel);
    await (await browser.$(sel.confirmDeleteCredential)).waitForDisplayed({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmDeleteCredentialConfirm)).isEnabled()).toBe(false);

    await browser.keys(["Escape"]);
    await (await browser.$(sel.confirmDeleteCredential)).waitForExist({
      reverse: true,
      timeout: 10_000,
    });
    expect(await (await browser.$(sel.credentialRowByName("cred-a"))).isExisting()).toBe(true);
  });
});
