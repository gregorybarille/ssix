/**
 * Spec 32: creating several connections at once from the connection form's
 * "Several connections at once" box, with pasted rows, then opening one of
 * them with the password typed once in the form.
 *
 * Names end in `-32` so the suite's shared data folder stays apart.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  clickDialogFooterButton,
  closeAllTabs,
  connectToConnection,
  ensureConnectionRowsLayout,
  fill,
  pickOption,
  saveConnectionForm,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

describe("Creating several connections at once", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
  });

  it("creates a connection per pasted row, sharing the form's port and password", async () => {
    await ensureConnectionRowsLayout();
    await click(sel.addConnectionButton);
    await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await click(sel.connectionFormSeveral);
    // The single connection's name and host give way to the table.
    await (await browser.$(sel.connectionFormName)).waitForExist({ reverse: true, timeout: 5_000 });
    await fill(sel.connectionFormPort, String(TARGETS.a.sshPort));

    // A password typed once is saved as a named credential every row uses.
    await click(sel.connectionFormAuthPassword);
    await fill(sel.connectionFormInlineUsername, TARGETS.a.user);
    await fill(sel.connectionFormInlinePassword, TARGETS.a.password);
    const save = await browser.$(sel.connectionFormSaveCredential);
    expect(await save.getAttribute("data-state")).toBe("checked");
    expect(await save.isEnabled()).toBe(false);
    await fill(sel.connectionFormSaveCredentialName, "cred-32");

    // WebDriver types a tab as Tab, which leaves the box: the pasted text is set as a paste would.
    const paste = await browser.$(sel.bulkCreatePaste);
    await browser.execute(
      (el: HTMLTextAreaElement, text: string) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, text);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      },
      paste as unknown as HTMLTextAreaElement,
      `conn-32-a\t${TARGETS.a.host}\nconn-32-b\t${TARGETS.a.host}`,
    );
    await click(sel.bulkCreatePasteRows);
    const submit = await browser.$(sel.connectionFormSubmit);
    await browser.waitUntil(async () => (await submit.getText()).includes("Create 2 connections"), {
      timeout: 10_000,
      timeoutMsg: "the pasted rows did not fill the table",
    });
    expect(await (await browser.$(sel.connectionFormTest)).isExisting()).toBe(false);
    await saveConnectionForm();
    for (const name of ["conn-32-a", "conn-32-b"]) {
      await (await browser.$(sel.connectionRowByName(name))).waitForExist({ timeout: 10_000 });
    }

    await connectToConnection("conn-32-b");
    await waitForTerminalContains("server-a:~$", 30_000);
    await closeAllTabs();
  });

  it("names the row that repeats a name, and saves nothing", async () => {
    await ensureConnectionRowsLayout();
    await click(sel.addConnectionButton);
    await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
    await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
    await click(sel.connectionFormSeveral);
    await click(sel.connectionFormAuthAsk);
    await fill('[aria-label="Name of row 1"]', "conn-32-c");
    await fill('[aria-label="Host of row 1"]', TARGETS.a.host);
    await click(sel.bulkCreateAddRow);
    await fill('[aria-label="Name of row 2"]', "conn-32-c");
    await fill('[aria-label="Host of row 2"]', TARGETS.a.host);
    const problem = await browser.$(sel.bulkCreateProblem);
    await browser.waitUntil(async () => (await problem.getText()).startsWith("Row 2:"), {
      timeout: 5_000,
      timeoutMsg: "the repeated name was not pointed out",
    });
    // A refused save marks the cell, as it marks the form's fields.
    await clickDialogFooterButton(sel.connectionFormSubmit);
    await (await browser.$(sel.connectionFormError)).waitForExist({ timeout: 5_000 });
    expect(await (await browser.$('[aria-label="Name of row 2"]')).getAttribute("aria-invalid")).toBe("true");
    await clickDialogFooterButton(sel.connectionFormCancel);
    // Rows typed count as changes: the form asks before dropping them.
    await (await browser.$(sel.connectionDiscard)).waitForExist({ timeout: 5_000 });
    await click(sel.connectionDiscardConfirm);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
    expect(await (await browser.$(sel.connectionRowByName("conn-32-c"))).isExisting()).toBe(false);
  });
});
