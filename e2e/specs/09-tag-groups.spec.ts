/**
 * Spec 09: Tag-group view + bulk Connect-all / SCP-all flows.
 *
 * Coverage:
 *   - Switching the Connections layout to "tags" via LayoutToggle.
 *   - Tag groups render with the tag-group-grid container and one
 *     tile per distinct tag (plus the "Untagged" sentinel when any
 *     untagged hosts exist).
 *   - Connect-all on a tag group goes through the confirm dialog;
 *     cancelling does NOT spawn sessions; confirming opens one
 *     terminal tab per host at once, without waiting for each login.
 *   - SCP-all on a tag group goes through the confirm dialog and
 *     opens the BulkScpDialog with one progress row per host. We
 *     run a real upload against the dockerized servers and verify
 *     each row reaches data-status="success".
 *
 * Naming convention: every credential / connection / tag in this
 * spec is suffixed `-09` so the shared per-suite SSIX_DATA_DIR can
 * coexist with other specs without cross-contamination.
 */
import { existsSync, mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  clickDialogFooterButton,
  closeAllTabs,
  createPasswordCredential,
  createDirectConnection,
  ensureConnectionRowsLayout,
  navigateTo,
  openFoldFor,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const TAG = "team09";

let workDir: string;
let upload: string;

async function setTextInputValue(selector: string, value: string): Promise<void> {
  const input = await browser.$(selector);
  await input.waitForExist({ timeout: 10_000 });
  await browser.execute(
    (target: HTMLElement, nextValue: string) => {
      const el = target as HTMLInputElement;
      const previousValue = el.value;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(el, nextValue);

      const tracker = (
        el as HTMLInputElement & {
          _valueTracker?: { setValue: (value: string) => void };
        }
      )._valueTracker;
      tracker?.setValue(previousValue);

      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    },
    input,
    value,
  );
  await browser.waitUntil(async () => (await input.getValue()) === value, {
    timeout: 5_000,
    timeoutMsg: `Input ${selector} did not receive ${value}`,
  });
}

describe("Tag-group view + bulk actions", () => {
  before(async () => {
    await waitForServers(["a", "b"]);
    workDir = join(process.cwd(), "e2e", ".tmp", `ssix-tags-${Date.now()}`);
    mkdirSync(workDir, { recursive: true });
    upload = join(workDir, "tag-upload.txt");
    writeFileSync(upload, "ssix-tag-bulk-payload\n");
  });
  after(async () => {
    rmSync(workDir, { recursive: true, force: true });
    // Layout is persisted; leave the app in list mode for later specs.
    try {
      await ensureConnectionRowsLayout();
    } catch {
      // best effort
    }
  });

  it("renders the tags layout with one tile per tag and gates bulk actions on confirm", async () => {
    await waitForAppReady();

    // Two credentials + two direct connections sharing one tag, plus
    // an untagged third host so the Untagged tile must also appear.
    await createPasswordCredential({
      name: "cred-09-a",
      username: TARGETS.a.user,
      password: TARGETS.a.password,
    });
    await createPasswordCredential({
      name: "cred-09-b",
      username: TARGETS.b.user,
      password: TARGETS.b.password,
    });
    await createDirectConnection({
      name: "conn-09-a",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-09-a",
      tags: [TAG],
    });
    await createDirectConnection({
      name: "conn-09-b",
      host: TARGETS.b.host,
      port: TARGETS.b.sshPort,
      credentialName: "cred-09-b",
      // Spelled differently: tags ignore case, so it still joins the same tile.
      tags: [TAG.toUpperCase()],
    });
    await createDirectConnection({
      name: "conn-09-untagged",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-09-a",
    });

    await navigateTo("connections");

    // Switch to the tags layout. The toggle is always present on the
    // Connections view (showTags={true}).
    await (await browser.$(sel.layoutToggleTags)).click();

    const grid = await browser.$(sel.tagGroupGrid);
    await grid.waitForExist({ timeout: 10_000 });

    const tagTile = await browser.$(sel.tagGroup(TAG));
    await tagTile.waitForExist({ timeout: 10_000 });
    expect(await browser.$$(sel.tagGroup(TAG)).length).toBe(1);
    const untaggedTile = await browser.$(sel.tagGroup("untagged"));
    await untaggedTile.waitForExist({ timeout: 10_000 });

    // --- Cancel path: clicking Connect-all then cancelling must NOT
    //     spawn any terminals. We verify by checking no terminal
    //     container appears within a short window after cancel.
    await (await browser.$(sel.tagConnectAll(TAG))).click();
    const confirm = await browser.$(sel.confirmTagAction);
    await confirm.waitForExist({ timeout: 10_000 });
    await clickDialogFooterButton(sel.confirmTagActionCancel);
    await confirm.waitForExist({ reverse: true, timeout: 5_000 });
    // Quick sanity: terminal container should NOT have mounted.
    const terminal = await browser.$(sel.terminalContainer);
    expect(await terminal.isExisting()).toBe(false);

    // --- Confirm path for SCP-all: open dialog, run an upload to
    //     /tmp/, and verify both rows reach data-status="success".
    await (await browser.$(sel.tagScpAll(TAG))).click();
    const confirm2 = await browser.$(sel.confirmTagAction);
    await confirm2.waitForExist({ timeout: 10_000 });
    await clickDialogFooterButton(sel.confirmTagActionConfirm);

    const bulkDialog = await browser.$(sel.bulkScpDialog);
    await bulkDialog.waitForExist({ timeout: 10_000 });

    await (await browser.$(sel.bulkScpModeUpload)).click();
    if (!existsSync(upload)) {
      throw new Error(`Bulk SCP upload fixture missing before submit: ${upload}`);
    }
    await setTextInputValue(sel.bulkScpLocalPath, upload);
    await setTextInputValue(sel.bulkScpRemotePath, "/tmp/");
    await clickDialogFooterButton(sel.bulkScpStart);

    // Wait for both per-host rows to show data-status="success".
    // We can't use getAttribute("data-status") here — webkit2gtk-driver
    // (which tauri-driver wraps on Linux CI) returns a WebDriver error
    // for `data-*` attribute reads on some elements, which wdio's
    // waitUntil callback then catches and treats as "not yet" forever.
    // CSS attribute selectors don't go through that path and work fine.
    await browser.waitUntil(
      async () => {
        const successRows = await browser.$$(
          '[data-testid^="bulk-scp-row-"][data-status="success"]',
        );
        const errorRows = await browser.$$(
          '[data-testid^="bulk-scp-row-"][data-status="error"]',
        );
        // Bail early if a host failed — there's no recovery and the
        // 60s wait would just be wasted.
        if (errorRows.length > 0) {
          const details: string[] = [];
          for (let i = 0; i < errorRows.length; i += 1) {
            details.push(await errorRows[i].getText());
          }
          throw new Error(
            `Bulk SCP reported ${errorRows.length} failed host row(s); aborting wait.\n${details.join("\n---\n")}`,
          );
        }
        return successRows.length >= 2;
      },
      {
        timeout: 60_000,
        timeoutMsg:
          "Bulk SCP upload did not reach success on every per-host row within 60s",
      },
    );

    const summary = await browser.$(sel.bulkScpSummary);
    await summary.waitForExist({ timeout: 10_000 });
    const summaryText = await summary.getText();
    expect(summaryText).toContain("2 succeeded");
  });

  it("stops a bulk transfer: the current host says stopped and the next is skipped", async () => {
    // The dialog is still open from the test above. Sparse, so it costs no disk
    // here, and long enough to click Stop on.
    const big = join(workDir, "tag-big.bin");
    writeFileSync(big, "");
    truncateSync(big, 2 * 1024 * 1024 * 1024);
    await setTextInputValue(sel.bulkScpLocalPath, big);
    await clickDialogFooterButton(sel.bulkScpStart);

    const stop = await browser.$(sel.bulkScpStop);
    await stop.waitForExist({ timeout: 30_000 });
    await clickDialogFooterButton(sel.bulkScpStop);

    const summary = await browser.$(sel.bulkScpSummary);
    await summary.waitForExist({ timeout: 60_000 });
    expect(await summary.getText()).toBe("Transfer stopped — 0 succeeded, 1 stopped, 1 skipped.");
    const stopped = await browser.$(
      '[data-testid^="bulk-scp-row-"][data-status="cancelled"]',
    );
    expect(await stopped.getText()).toContain("Transfer stopped");
    const skipped = await browser.$(
      '[data-testid^="bulk-scp-row-"][data-status="skipped"]',
    );
    expect(await skipped.getText()).toContain("Not started");
  });

  it("connect all opens one tab per host", async () => {
    await navigateTo("connections");
    const before = await browser.$$(sel.terminalTabCloseAny).length;
    await (await browser.$(sel.tagConnectAll(TAG))).click();
    const confirm = await browser.$(sel.confirmTagAction);
    await confirm.waitForExist({ timeout: 10_000 });
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    // Both tabs open right away, not one per finished login.
    for (const name of ["conn-09-a", "conn-09-b"]) {
      await (await browser.$(sel.terminalTabByName(name))).waitForExist({ timeout: 10_000 });
    }
    expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(before + 2);
    await closeAllTabs();
  });
  it("the tag's menu connects only the hosts left ticked", async () => {
    await navigateTo("connections");
    const before = await browser.$$(sel.terminalTabCloseAny).length;
    await (await browser.$(sel.tagMore(TAG))).click();
    await (await browser.$(sel.tagMenuItem("connect"))).click();
    await (await browser.$(sel.tagActionHosts)).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.tagActionHost("conn-09-b"))).click();
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await (await browser.$(sel.terminalTabByName("conn-09-a"))).waitForExist({ timeout: 10_000 });
    expect(await browser.$$(sel.terminalTabCloseAny).length).toBe(before + 1);
    expect(await (await browser.$(sel.terminalTabByName("conn-09-b"))).isExisting()).toBe(false);
    await closeAllTabs();
  });

  it("Disconnect closes every terminal of the tag's hosts at once", async () => {
    await navigateTo("connections");
    await (await browser.$(sel.layoutToggleTags)).click();
    const before = await browser.$$(sel.terminalTabCloseAny).length;
    await (await browser.$(sel.tagMore(TAG))).click();
    await (await browser.$(sel.tagMenuItem("connect"))).click();
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    for (const name of ["conn-09-a", "conn-09-b"]) {
      await (await browser.$(sel.terminalTabByName(name))).waitForExist({ timeout: 10_000 });
    }

    await navigateTo("connections");
    await (await browser.$(sel.tagMore(TAG))).click();
    await (await browser.$(sel.tagMenuItem("disconnect"))).click();
    await (await browser.$(sel.tagActionHosts)).waitForExist({ timeout: 10_000 });
    // Each host says what closes.
    const said: string[] = [];
    for (const el of await browser.$$(sel.tagActionHostOpen)) said.push(await el.getText());
    expect(said.some((text) => text.includes("1 terminal"))).toBe(true);
    await clickDialogFooterButton(sel.confirmTagActionConfirm);
    await browser.waitUntil(async () => (await browser.$$(sel.terminalTabCloseAny).length) === before, {
      timeout: 10_000,
      timeoutMsg: "the tag's terminals did not all close",
    });
    for (const name of ["conn-09-a", "conn-09-b"]) {
      expect(await (await browser.$(sel.terminalTabByName(name))).isExisting()).toBe(false);
    }
  });

  it("a tag's colour shows on its tile and on its connections' rows", async () => {
    await navigateTo("connections");
    await (await browser.$(sel.layoutToggleTags)).click();
    await (await browser.$(sel.tagMore(TAG))).click();
    await (await browser.$(sel.tagMenuItem("color"))).click();
    await (await browser.$(sel.tagColorDialog)).waitForExist({ timeout: 10_000 });
    await (await browser.$(sel.tagColorSwatch("grape"))).click();
    await clickDialogFooterButton(sel.tagColorConfirm);
    const tile = await browser.$(sel.tagGroup(TAG));
    await browser.waitUntil(async () => (await tile.getAttribute("data-color")) === "grape", {
      timeout: 10_000,
      timeoutMsg: "the tag tile did not take its colour",
    });
    await ensureConnectionRowsLayout();
    const row = await browser.$(sel.connectionRowByName("conn-09-a"));
    expect(await row.getAttribute("data-color")).toBe("grape");
    // Drawn as a bar inside the row, not as a border that would push its content.
    expect(await (await row.$(sel.colorStripe)).isExisting()).toBe(true);
    expect(await row.getCSSProperty("border-left-width").then((p) => p.value)).toBe("0px");
    // The untagged connection keeps none.
    expect(await (await browser.$(sel.connectionRowByName("conn-09-untagged"))).getAttribute("data-color")).toBeNull();
  });

  it("Space adds a tag, so one line types several", async () => {
    await createDirectConnection({
      name: "conn-09-space",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-09-a",
      beforeSave: async () => {
        await openFoldFor("#tags");
        const tags = await browser.$("#tags");
        await tags.click();
        // A word, then Space, each sent once the field shows the last: the chip
        // of the first word must be there before the second is typed.
        for (const word of ["alpha09", "beta09"]) {
          await browser.keys([...word]);
          await browser.waitUntil(async () => (await tags.getValue()) === word, {
            timeout: 5_000,
            timeoutMsg: `the tag field did not show ${word}`,
          });
          await browser.keys([" "]);
          await browser.waitUntil(async () => (await tags.getValue()) === "", {
            timeout: 5_000,
            timeoutMsg: `Space did not add ${word}`,
          });
        }
      },
    });
    await navigateTo("connections");
    await (await browser.$(sel.layoutToggleTags)).click();
    for (const tag of ["alpha09", "beta09"]) {
      await (await browser.$(sel.tagGroup(tag))).waitForExist({ timeout: 10_000 });
    }
    // Not one tag holding the space.
    expect(await (await browser.$(sel.tagGroup("alpha09-beta09"))).isExisting()).toBe(false);
  });
});
