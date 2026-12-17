/**
 * Spec 30: exporting connections as JSON and importing an export.
 *
 * Saving to a file goes through the native save dialog, which WebDriver cannot
 * drive, so the export is checked through Copy's confirmation, and the
 * import through JSON pasted in its box: the same text a file would hold.
 *
 * Names end in `-30` so the shared data folder of the suite stays apart.
 */
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS } from "../helpers/docker.js";
import {
  click,
  clickDialogFooterButton,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const exported = (connections: object[]) =>
  JSON.stringify({ format: "ssix-connections", version: 1, connections });

describe("Export and import of connections", () => {
  before(async () => {
    await waitForAppReady();
    await createPasswordCredential({ name: "cred-30", username: TARGETS.a.user, password: TARGETS.a.password });
    await createDirectConnection({
      name: "conn-30-web",
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "cred-30",
      tags: ["team30"],
    });
  });

  it("exports the ticked connections as JSON, with no credential in it", async () => {
    await ensureConnectionRowsLayout();
    // What Copy puts on the clipboard, kept where the test can read it.
    await browser.execute(() => {
      const kept = window as unknown as { __copied?: string };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text: string) => void (kept.__copied = text) },
      });
    });
    await click(sel.importConfigButton);
    await click(sel.importMenuExport);
    const dialog = await browser.$(sel.exportConnectionsDialog);
    await dialog.waitForExist({ timeout: 10_000 });
    expect(await dialog.getText()).toContain("conn-30-web");
    await clickDialogFooterButton(sel.exportCopy);
    const result = await browser.$(sel.exportResult);
    await browser.waitUntil(async () => /copied \d+ connections? as json/i.test(await result.getText()), {
      timeout: 10_000,
      timeoutMsg: "the export was not copied",
    });
    const copied = await browser.execute(() => (window as unknown as { __copied?: string }).__copied ?? "");
    const file = JSON.parse(copied) as { format: string; connections: { name: string; tags?: string[] }[] };
    expect(file.format).toBe("ssix-connections");
    expect(file.connections.find((c) => c.name === "conn-30-web")?.tags).toEqual(["team30"]);
    for (const secret of ["cred-30", TARGETS.a.password, "credential_id"]) expect(copied).not.toContain(secret);
    await browser.keys(["Escape"]);
    await dialog.waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("imports a new connection, and skips by default the one already here and one that asks for the SSH agent", async () => {
    await click(sel.importConfigButton);
    await click(sel.importMenuJson);
    await (await browser.$(sel.importConnectionsDialog)).waitForExist({ timeout: 10_000 });
    await fill(
      sel.importConnectionsText,
      exported([
        { name: "conn-30-web", host: TARGETS.a.host, port: TARGETS.a.sshPort, type: "direct", verbosity: 0 },
        // A host no other spec uses: a match by address would start it on Skip.
        { name: "conn-30-new", host: "conn-30-new.invalid", port: 2230, type: "direct", verbosity: 0, tags: ["team30"] },
        { name: "conn-30-agent", host: "conn-30-agent.invalid", port: 2231, type: "direct", verbosity: 0, agent_forwarding: true },
      ]),
    );
    await click(sel.importConnectionsRead);
    await browser.waitUntil(async () => (await (await browser.$(sel.importConnectionsCount)).getText()).startsWith("1 of"), {
      timeout: 10_000,
      timeoutMsg: "the match and the one with agent forwarding were not left out by default",
    });
    expect(await (await browser.$(sel.importConnectionsDialog)).getText()).toContain("use your SSH agent");
    await clickDialogFooterButton(sel.importConnectionsConfirm);
    const result = await browser.$(sel.importConnectionsResult);
    await browser.waitUntil(async () => /1 imported/i.test(await result.getText()), {
      timeout: 10_000,
      timeoutMsg: "the connection was not imported",
    });
    await browser.keys(["Escape"]);
    await (await browser.$(sel.connectionRowByName("conn-30-new"))).waitForExist({ timeout: 10_000 });
    expect(await browser.$$(sel.connectionRowByName("conn-30-web")).length).toBe(1);
    expect(await browser.$$(sel.connectionRowByName("conn-30-agent")).length).toBe(0);
  });
});
