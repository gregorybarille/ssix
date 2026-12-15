/**
 * The Files view, for the specs that drive it: panes, rows and transfers.
 */
import { click, fill, retryStale } from "./flows.js";
import { sel } from "./selectors.js";

export type Side = "local" | "remote";

export async function paneIs(side: Side, path: string): Promise<void> {
  const pane = await browser.$(sel.filesPane(side));
  await browser.waitUntil(
    async () => (await pane.getAttribute("data-path")) === path,
    {
      timeout: 30_000,
      timeoutMsg: `The ${side} pane never reached ${path}`,
    },
  );
}

export async function panePath(side: Side): Promise<string> {
  const pane = await browser.$(sel.filesPane(side));
  await browser.waitUntil(
    async () => Boolean(await pane.getAttribute("data-path")),
    {
      timeout: 30_000,
      timeoutMsg: `The ${side} pane never listed a folder`,
    },
  );
  return (await pane.getAttribute("data-path")) ?? "";
}

export async function goTo(side: Side, path: string): Promise<void> {
  await fill(sel.filesPath(side), path);
  await browser.keys(["Enter"]);
  await paneIs(side, path);
}

export async function refreshPane(side: Side): Promise<void> {
  await click(sel.filesRefresh(side));
}

export async function rowAppears(
  side: Side,
  name: string,
): Promise<WebdriverIO.Element> {
  const row = await browser.$(sel.fileRow(side, name));
  await row.waitForExist({
    timeout: 30_000,
    timeoutMsg: `No row ${name} in the ${side} pane`,
  });
  return row;
}

/**
 * Wait for no node to match, asked in one script: finding a node through the
 * driver fails with a stale element if it goes while the handle is being made.
 */
export async function nothingMatches(
  selector: string,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (s: string) => document.querySelector(s) === null,
        selector,
      ),
    { timeout: 30_000, timeoutMsg },
  );
}

export async function rowGoes(side: Side, name: string): Promise<void> {
  await nothingMatches(sel.fileRow(side, name), `Row ${name} stayed`);
}

/** The names the pane lists now, hidden ones included. */
export async function rowNames(side: Side): Promise<string[]> {
  return browser.execute(
    (pane: string) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          `${pane} [data-testid="file-row"]`,
        ),
      ).map((row) => row.dataset.name ?? ""),
    sel.filesPane(side),
  );
}

/** Pick only this row; rows sit in an overflow list, so go through the page. */
export async function pick(side: Side, name: string): Promise<void> {
  // The list redraws after a transfer: a row found just before can be replaced.
  await retryStale(async () => {
    const row = await rowAppears(side, name);
    await row.scrollIntoView({ block: "center" });
    await row.click();
    await browser.waitUntil(
      async () => (await row.getAttribute("aria-current")) === "true",
      {
        timeout: 5_000,
        timeoutMsg: `Row ${name} was never selected`,
      },
    );
  });
}

export async function waitForTransfer(
  name: string,
  status: string,
): Promise<void> {
  const row = await browser.$(sel.filesTransferRow(name, status));
  await row.waitForExist({
    timeout: 120_000,
    timeoutMsg: `Transfer ${name} never reached ${status}`,
  });
}

export async function clearTransfers(): Promise<void> {
  const clear = await browser.$('[data-testid="files-transfers-clear"]');
  if (await clear.isExisting()) await clear.click();
  await nothingMatches(
    '[data-testid="files-transfer"]',
    "The finished transfers stayed listed",
  );
}
