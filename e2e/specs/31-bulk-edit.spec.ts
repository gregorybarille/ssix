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

const NAMES = ["conn-31-a", "conn-31-b", "conn-31-c"];

async function ctrlClick(name: string): Promise<void> {
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  await browser.execute((el: HTMLElement) => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, detail: 1 }));
  }, row);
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

  it("picks with plain clicks in Select mode, with the rest of the actions under ⋯", async () => {
    await click(sel.connectionsSelectMode);
    const bar = await browser.$(sel.selectionBar);
    await bar.waitForExist({ timeout: 10_000 });
    expect(await bar.getText()).toContain("Click connections to select them");
    expect(await (await browser.$$(sel.connectionSelectBox)).length).toBeGreaterThanOrEqual(3);
    await click(sel.connectionRowByName("conn-31-a"));
    await click(sel.connectionRowByName("conn-31-b"));
    await browser.waitUntil(async () => (await bar.getText()).includes("2 selected"), {
      timeout: 10_000,
      timeoutMsg: "plain clicks in Select mode did not pick the rows",
    });
    // Picking opened no terminal.
    expect(await (await browser.$(sel.terminalTabByName("conn-31-a"))).isExisting()).toBe(false);
    await click(sel.selectionMore);
    await (await browser.$(sel.selectionMenuItem("command"))).waitForExist({ timeout: 10_000 });
    await browser.keys(["Escape"]);
    await click(sel.selectionDone);
    await bar.waitForExist({ reverse: true, timeout: 10_000 });
    expect(await (await browser.$$(sel.connectionSelectBox)).length).toBe(0);
  });

  it("adds a tag to the connections picked, and only to them", async () => {
    await ctrlClick("conn-31-a");
    await ctrlClick("conn-31-b");
    const bar = await browser.$(sel.selectionBar);
    await bar.waitForExist({ timeout: 10_000 });
    expect(await bar.getText()).toContain("2 selected");
    await click(sel.selectionEdit);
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
    await click(sel.selectionDelete);
    await (await browser.$(sel.confirmTagAction)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmTagAction)).getText()).toMatch(/undo it for a few seconds/i);
    // The button says what it deletes.
    expect(await (await browser.$(sel.confirmTagActionConfirm)).getText()).toBe("Delete 2 connections");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.connectionRowByName("conn-31-a"))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await (await browser.$(sel.connectionRowByName("conn-31-b"))).isExisting()).toBe(false);
    expect(await (await browser.$(sel.connectionRowByName("conn-31-c"))).isExisting()).toBe(true);
  });

  it("brings a deleted connection back with Undo", async () => {
    if (await (await browser.$(sel.selectionClear)).isExisting()) await click(sel.selectionClear);
    await ctrlClick("conn-31-c");
    await click(sel.selectionDelete);
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    const toast = await browser.$(sel.undoDeleteToast);
    await toast.waitForExist({ timeout: 10_000 });
    expect(await toast.getText()).toContain("Deleted conn-31-c.");
    await click(sel.undoDelete);
    await (await browser.$(sel.connectionRowByName("conn-31-c"))).waitForExist({ timeout: 10_000 });
    await toast.waitForExist({ reverse: true, timeout: 10_000 });

    // Ctrl+Z does the same, outside a text field.
    await ctrlClick("conn-31-c");
    await click(sel.selectionDelete);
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
    const before = await browser.$$(sel.terminalTabCloseAny).length;
    // The deleted rows let go of their picks: pick the one left.
    await ctrlClick("conn-31-c");
    await click(sel.selectionConnect);
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ timeout: 10_000 });

    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    if (!(await (await browser.$(sel.connectionSelectionBar)).isExisting())) await ctrlClick("conn-31-c");
    await click(sel.selectionDisconnect);
    await (await browser.$(sel.confirmTagAction)).waitForExist({ timeout: 10_000 });
    expect(await (await browser.$(sel.confirmTagAction)).getText()).toMatch(/1 terminal/);
    expect(await (await browser.$(sel.confirmTagActionConfirm)).getText()).toBe("Disconnect 1 connection");
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.terminalTabByName("conn-31-c"))).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(before);
  });

  it("marks a row with a terminal open, goes to it and disconnects it from the row menu", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = () => browser.$(sel.connectionRowByName("conn-31-c"));
    await (await row()).click();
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

  it("opens a connection beside the current terminal from its row menu", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    const row = () => browser.$(sel.connectionRowByName("conn-31-c"));
    await (await row()).click();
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
