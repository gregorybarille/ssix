/**
 * Spec 31: picking several connections in the list and changing or deleting
 * them at once.
 *
 * A click with Ctrl held is sent as a DOM event: the WebKit driver has no
 * modifier on a pointer click. Names end in `-31` so the suite's shared data
 * folder stays apart.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS } from "../helpers/docker.js";
import {
  buttonInRow,
  click,
  clickDialogFooterButton,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  navigateTo,
  rowAction,
  closeAllTabs,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const NAMES = ["conn-31-a", "conn-31-b", "conn-31-c", "conn-31-d"];

async function ctrlClick(name: string, ctrlKey = true): Promise<void> {
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  await browser.execute((el: HTMLElement, ctrl: boolean) => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ctrl, detail: 1 }));
  }, row, ctrlKey);
}

/** A click on the first, Ctrl-click on the second: these two alone, whatever was picked. */
async function pickTwo(first: string, second: string): Promise<void> {
  await ctrlClick(first, false);
  await ctrlClick(second);
}

/** An action of the Actions menu, on the connections picked. */
async function selectionAction(action: string): Promise<void> {
  await click(sel.selectionActions);
  await click(sel.selectionMenuItem(action));
}

const labelOf = async (name: string) =>
  (await (await browser.$(sel.connectionRowByName(name))).getAttribute("aria-label")) ?? "";

describe("Editing and deleting several connections", () => {
  before(async () => {
    await waitForAppReady();
    await createPasswordCredential({ name: "cred-31", username: TARGETS.a.user, password: TARGETS.a.password });
    for (const name of NAMES) {
      await createDirectConnection({ name, host: TARGETS.a.host, port: TARGETS.a.sshPort, credentialName: "cred-31" });
    }
    await ensureConnectionRowsLayout();
  });

  it("picks with a click and a Ctrl-click, without connecting, and offers one Actions menu", async () => {
    const top = async () => (await browser.$(sel.connectionRowByName("conn-31-a"))).getLocation("y");
    // On screen first: a click on a row further down would scroll the list to it.
    await (await browser.$(sel.connectionRowByName("conn-31-b"))).scrollIntoView({ block: "center" });
    const before = await top();
    await click(sel.connectionRowByName("conn-31-a"));
    const bar = await browser.$(sel.selectionBar);
    expect(await bar.isExisting()).toBe(false);
    await ctrlClick("conn-31-b");
    await browser.waitUntil(async () => (await bar.getText()).includes("2 selected"), {
      timeout: 10_000,
      timeoutMsg: "the clicks did not pick the rows",
    });
    // The list did not move under the pointer.
    expect(await top()).toBe(before);
    expect(await (await browser.$(sel.terminalTabByName("conn-31-a"))).isExisting()).toBe(false);
    await click(sel.selectionActions);
    await (await browser.$(sel.selectionMenuItem("command"))).waitForExist({ timeout: 10_000 });
    await browser.keys(["Escape"]);
    await click(sel.selectionClear);
    await bar.waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("refuses a tag too long under its field, and asks before dropping what was ticked", async () => {
    await pickTwo("conn-31-a", "conn-31-b");
    await selectionAction("edit");
    const dialog = await browser.$(sel.bulkEditDialog);
    await dialog.waitForExist({ timeout: 10_000 });
    await click(sel.bulkChange("addTags"));
    const tags = await browser.$(`${sel.bulkEditDialog} [data-testid="bulk-field-addTags"] input:not([type])`);
    await tags.click();
    await tags.setValue("x".repeat(70));
    await browser.keys(["Enter"]);
    const tagsError = await browser.$(sel.bulkTagsError);
    await tagsError.waitForExist({ timeout: 10_000 });
    expect(await tagsError.getText()).toMatch(/64 characters or fewer/);
    // Save stays enabled and refuses: the dialog stays open with the error.
    await clickDialogFooterButton(sel.bulkEditSave);
    expect(await dialog.isExisting()).toBe(true);
    expect(await tagsError.isExisting()).toBe(true);

    // Escape asks; keeping on leaves it open, Discard closes it.
    await browser.keys(["Escape"]);
    await (await browser.$(sel.bulkEditDiscard)).waitForExist({ timeout: 10_000 });
    await clickDialogFooterButton(sel.bulkEditDiscardCancel);
    await (await browser.$(sel.bulkEditDiscard)).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await dialog.isExisting()).toBe(true);
    await browser.keys(["Escape"]);
    await clickDialogFooterButton(sel.bulkEditDiscardConfirm);
    await dialog.waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("adds a tag to the connections picked, and only to them", async () => {
    await pickTwo("conn-31-a", "conn-31-b");
    const bar = await browser.$(sel.selectionBar);
    await bar.waitForExist({ timeout: 10_000 });
    expect(await bar.getText()).toContain("2 selected");
    await selectionAction("edit");
    await (await browser.$(sel.bulkEditDialog)).waitForExist({ timeout: 10_000 });
    await click(sel.bulkChange("addTags"));
    const tags = await browser.$(`${sel.bulkEditDialog} [data-testid="bulk-field-addTags"] input:not([type])`);
    await tags.click();
    await tags.setValue("bulk31");
    await browser.keys(["Enter"]);
    await clickDialogFooterButton(sel.bulkEditSave);
    await (await browser.$(sel.bulkEditDialog)).waitForExist({ reverse: true, timeout: 10_000 });
    await browser.waitUntil(async () => (await labelOf("conn-31-a")).includes("bulk31"), {
      timeout: 10_000,
      timeoutMsg: "the tag was not added",
    });
    expect(await labelOf("conn-31-b")).toContain("bulk31");
    expect(await labelOf("conn-31-c")).not.toContain("bulk31");
  });

  it("deletes the connections picked after a warning", async () => {
    // Still picked from the test before.
    await selectionAction("delete");
    await (await browser.$(sel.confirmTagAction)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmTagAction)).getText()).toMatch(/undo it for a few seconds/i);
    // The button says what it deletes.
    expect(await (await browser.$(sel.confirmTagActionConfirm)).getText()).toBe("Delete");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.connectionRowByName("conn-31-a"))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await (await browser.$(sel.connectionRowByName("conn-31-b"))).isExisting()).toBe(false);
    expect(await (await browser.$(sel.connectionRowByName("conn-31-c"))).isExisting()).toBe(true);
  });

  it("brings a deleted connection back with Undo", async () => {
    await pickTwo("conn-31-c", "conn-31-d");
    await selectionAction("delete");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    const toast = await browser.$(sel.undoDeleteToast);
    await toast.waitForExist({ timeout: 10_000 });
    expect(await toast.getText()).toContain("Deleted 2 connections.");
    await click(sel.undoDelete);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ timeout: 10_000 });
    await toast.waitForExist({ reverse: true, timeout: 10_000 });

    // Ctrl+Z does the same, outside a text field.
    await pickTwo("conn-31-c", "conn-31-d");
    await selectionAction("delete");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    await toast.waitForExist({ timeout: 10_000 });
    // Beside Undo, × deletes at once, and says so.
    expect(await (await browser.$(sel.undoDeleteDismiss)).getAttribute("aria-label")).toBe(
      "Delete now, without Undo",
    );
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await browser.keys(["Control", "z"]);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ timeout: 10_000 });
  });

  it("disconnects the connections picked, closing their terminals", async () => {
    await ensureConnectionRowsLayout();
    // Nothing of it is open yet: its menu leaves Disconnect out.
    await (await buttonInRow(await browser.$(sel.connectionRowByName("conn-31-c")), sel.connectionRowMoreButton)).click();
    await (await browser.$(sel.runCommandButton)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.connectionRowDisconnect)).isExisting()).toBe(false);
    await browser.keys(["Escape"]);
    const before = await browser.$$(sel.terminalTabCloseAny).length;
    await pickTwo("conn-31-c", "conn-31-d");
    await selectionAction("connect");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    for (const name of ["conn-31-c", "conn-31-d"]) {
      await (await browser.$(sel.terminalTabByName(name))).waitForExist({ timeout: 10_000 });
    }

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await pickTwo("conn-31-c", "conn-31-d");
    await selectionAction("disconnect");
    await (await browser.$(sel.confirmTagAction)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmTagAction)).getText()).toMatch(/1 terminal/);
    expect(await (await browser.$(sel.confirmTagActionConfirm)).getText()).toBe("Disconnect");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(before);
  });

  it("marks a row with a terminal open, goes to it and disconnects it from the row menu", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = () => browser.$(sel.connectionRowByName("conn-31-c"));
    // WebDriver does not scroll for a double-click.
    await (await row()).scrollIntoView({ block: "center" });
    await (await row()).doubleClick();
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ timeout: 10_000 });

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await (await (await row()).$(sel.connectionRowOpenMark)).waitForExist({ timeout: 10_000 });
    expect(await labelOf("conn-31-c")).toContain("open in a terminal");
    await (await rowAction(await row(), sel.connectionRowGoToTerminal)).click();
    await browser.waitUntil(
      async () => (await (await browser.$(sel.navTerminals)).getAttribute("aria-current")) === "page",
      { timeout: 10_000, timeoutMsg: "Go to its terminal did not show the terminals" },
    );

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await (await rowAction(await row(), sel.connectionRowDisconnect)).click();
    await (await browser.$(sel.confirmTagAction)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmTagAction)).getText()).toMatch(/conn-31-c/);
    // One connection: its button says the act alone.
    expect(await (await browser.$(sel.confirmTagActionConfirm)).getText()).toBe("Disconnect");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    await (await (await row()).$(sel.connectionRowOpenMark)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("connects from its row menu, then opens it beside the current terminal", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = () => browser.$(sel.connectionRowByName("conn-31-c"));
    // Connect, first in the menu, as the row's play button.
    await (await rowAction(await row(), sel.connectionRowMenuConnect)).click();
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ timeout: 10_000 });
    const panes = await browser.$$(sel.terminalPane).length;

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await (await rowAction(await row(), sel.connectionRowOpenInSplit)).click();
    await browser.waitUntil(async () => (await browser.$$(sel.terminalPane).length) === panes + 1, {
      timeout: 15_000,
      timeoutMsg: "Open in split added no pane",
    });
    await closeAllTabs();
  });

  it("asks before deleting the focused row on Delete", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-31-c"));
    await browser.execute((el: HTMLElement) => el.focus(), row as unknown as HTMLElement);
    await browser.keys(["Delete"]);
    await (await browser.$(sel.confirmDeleteConnection)).waitForExist({ timeout: 10_000 });
    await clickDialogFooterButton(sel.confirmDeleteConnectionCancel);
    expect(await (await browser.$(sel.connectionRowByName("conn-31-c"))).isExisting()).toBe(true);
  });
});
