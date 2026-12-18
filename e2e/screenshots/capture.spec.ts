/**
 * The screenshots in docs/screenshots and the README, taken from the real app
 * with demo data (`demo.ts`). Not part of the E2E suite (outside `specs/`):
 * run it with `npm run screenshots` before a release, then look at the pictures.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureConnectionRowsLayout, navigateTo, openConnectionEditor } from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";
import { addDemoData, openDemoFiles, openDemoTerminal, prepareDemo, shoot, splitDemoTerminal } from "./demo.js";

const OUT = resolve(__dirname, "../../docs/screenshots");
const picture = (name: string) => shoot(join(OUT, `${name}.png`));

describe("Screenshots", () => {
  before(async () => {
    mkdirSync(OUT, { recursive: true });
    await prepareDemo();
    await addDemoData();
  });

  it("connections", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await (await browser.$(sel.connectionRowByName("web-01"))).waitForExist({ timeout: 10_000 });
    await picture("connections");
  });

  it("connection form", async () => {
    await openConnectionEditor("db-primary");
    await picture("connection-form");
    await browser.keys(["Escape"]);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("terminal", async () => {
    await openDemoTerminal();
    await splitDemoTerminal();
    await picture("terminal");
  });

  it("files", async () => {
    await openDemoFiles();
    await picture("files");
  });
});
