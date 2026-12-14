/**
 * Spec 32: creating several connections at once from pasted rows, then
 * opening one of them with the credential they share.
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
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
  pickOption,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

describe("Creating several connections at once", () => {
  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    await createPasswordCredential({ name: "cred-32", username: TARGETS.a.user, password: TARGETS.a.password });
  });

  it("creates a connection per pasted row, sharing the credential and port", async () => {
    await ensureConnectionRowsLayout();
    await click(sel.addConnectionMore);
    await click(sel.addSeveralConnections);
    await (await browser.$(sel.bulkCreateDialog)).waitForExist({ timeout: 10_000 });
    await pickOption('[data-testid="bulk-create-credential"]', "cred-32 (" + TARGETS.a.user + ")");
    await fill('[data-testid="bulk-create-port"]', String(TARGETS.a.sshPort));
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
    const save = await browser.$(sel.bulkCreateSave);
    await browser.waitUntil(async () => (await save.getText()).includes("Create 2"), {
      timeout: 10_000,
      timeoutMsg: "the pasted rows did not fill the table",
    });
    await clickDialogFooterButton(sel.bulkCreateSave);
    await (await browser.$(sel.bulkCreateDialog)).waitForExist({ reverse: true, timeout: 10_000 });
    for (const name of ["conn-32-a", "conn-32-b"]) {
      await (await browser.$(sel.connectionRowByName(name))).waitForExist({ timeout: 10_000 });
    }

    await connectToConnection("conn-32-b");
    await waitForTerminalContains("server-a:~$", 30_000);
    await closeAllTabs();
  });
});
