/**
 * Spec 23: the name in the title bar, the width of Settings, and its About section.
 *
 * Opening a link hands it to the system browser, which the test container does
 * not have, so only the unit tests follow the links.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { waitForAppReady } from "../helpers/app.js";
import { click, navigateTo, openSettingsTab, textContentOf } from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

/** The version the repository carries, which the app must report. */
const REPO_VERSION: string = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
).version;

const textOf = async (selector: string) => textContentOf(await browser.$(selector));

describe("About", () => {
  before(async () => {
    await waitForAppReady();
    await openSettingsTab("about");
  });

  it("shows the name alone in the title bar, larger than the app's text and inside the bar", async () => {
    const brand = await browser.$(sel.titleBarBrand);
    await brand.waitForDisplayed();
    expect((await brand.getText()).trim()).toBe("ssix");
    const seen = await browser.execute((el) => {
      const name = el as unknown as HTMLElement;
      const box = name.getBoundingClientRect();
      const bar = name.parentElement!.getBoundingClientRect();
      return {
        images: name.querySelectorAll("img, svg").length,
        larger: parseFloat(getComputedStyle(name).fontSize) > parseFloat(getComputedStyle(document.body).fontSize),
        inside: box.top >= bar.top && box.bottom <= bar.bottom,
      };
    }, brand as unknown as HTMLElement);
    expect(seen).toEqual({ images: 0, larger: true, inside: true });
  });

  it("fills the width of the window", async () => {
    const panel = await browser.$(sel.settingsPanel);
    await panel.waitForDisplayed();
    const [width, available] = await browser.execute(
      (el) => [el.getBoundingClientRect().width, el.parentElement!.clientWidth],
      panel as unknown as HTMLElement,
    );
    expect(available).toBeGreaterThan(512);
    expect(width).toBe(available);
  });

  it("lists the keyboard shortcuts, with the keys of this platform", async () => {
    await openSettingsTab("shortcuts");
    const list = await browser.$(sel.settingsShortcuts);
    await list.waitForDisplayed({ timeout: 10_000 });
    const text = await textContentOf(list);
    // CI runs on Linux: Ctrl, and Ctrl+Tab for the next tab.
    expect(text).toContain("Ctrl+K");
    expect(text).toContain("Next terminal tab");
    expect(text).toContain("Ctrl+Tab");
  });

  it("shows one Settings tab at a time, and opens again at the last one", async () => {
    await openSettingsTab("files");
    await (await browser.$(sel.settingsFilesShowSize)).waitForDisplayed();
    expect(await (await browser.$(sel.settingsAbout)).isDisplayed()).toBe(false);
    await navigateTo("connections");
    await navigateTo("settings");
    expect(await (await browser.$(sel.settingsTab("files"))).getAttribute("data-state")).toBe("active");
    await openSettingsTab("about");
  });

  it("finds a setting in any tab and goes to it", async () => {
    await (await browser.$(sel.settingsSearch)).setValue("size column");
    await click(sel.settingsResult);
    await (await browser.$(sel.settingsFilesShowSize)).waitForDisplayed();
    expect(await (await browser.$(sel.settingsTab("files"))).getAttribute("data-state")).toBe("active");
    await openSettingsTab("about");
  });

  it("names the version and the author, and links to the source and licence", async () => {
    const about = await browser.$(sel.settingsAbout);
    await about.scrollIntoView();
    await about.waitForDisplayed();
    await browser.waitUntil(
      async () => /\d+\.\d+\.\d+/.test(await textOf(sel.aboutVersion)),
      { timeoutMsg: "The version never appeared" },
    );
    expect((await textOf(sel.aboutVersion)).trim()).toBe(REPO_VERSION);
    expect(await textOf(sel.aboutAuthor)).toContain("Gregory Barillé");
    expect(await textOf(sel.aboutRepositoryLink)).toContain("github.com/gregorybarille/ssix");
    expect(await textOf(sel.aboutLicenseLink)).toContain("MIT");
  });

  it("lists what ships inside, with each licence, and filters the list", async () => {
    await click(sel.aboutLicensesToggle);
    const libssh2 = await browser.$(sel.aboutLicenseRowByName("libssh2"));
    await libssh2.waitForExist();
    expect(await textOf(sel.aboutLicenseRowByName("libssh2"))).toContain("BSD-3-Clause");
    const before = (await browser.$$(sel.aboutLicenseRow)).length;
    expect(before).toBeGreaterThan(100);

    const filter = await browser.$(sel.aboutLicensesFilter);
    await filter.setValue("libssh2");
    await browser.waitUntil(
      async () => (await browser.$$(sel.aboutLicenseRow)).length < before,
      { timeoutMsg: "The filter never narrowed the list" },
    );
    expect(await browser.$(sel.aboutLicenseRowByName("react")).isExisting()).toBe(false);
    expect(await libssh2.isExisting()).toBe(true);
  });

  it("scrolls the open tab alone: the title and the list of tabs stay in place", async () => {
    // Longer than the window, whatever the other tabs hold.
    await openSettingsTab("appearance");
    const tops = () =>
      browser.execute(
        (tab: string, panel: string) => {
          const scroller = document.querySelector(panel) as HTMLElement;
          scroller.scrollTop = 200;
          return {
            scrolled: scroller.scrollTop,
            tab: document.querySelector(tab)!.getBoundingClientRect().top,
            title: document.querySelector('[data-testid="settings-panel"] h2')!.getBoundingClientRect().top,
          };
        },
        sel.settingsTab("appearance"),
        '[data-testid="settings-panel-appearance"]',
      );
    const before = await (await browser.$(sel.settingsTab("appearance"))).getLocation("y");
    const after = await tops();
    expect(after.scrolled).toBeGreaterThan(0);
    expect(Math.round(after.tab)).toBe(Math.round(before));
    expect(after.title).toBeGreaterThan(0);
    await openSettingsTab("about");
  });

  // The answer depends on GitHub and the network: either one is an answer.
  it("checks for updates on demand and says what it found", async () => {
    await click(sel.aboutCheckUpdates);
    await browser.waitUntil(async () => (await textOf(sel.aboutUpdateStatus)).trim() !== "", {
      timeout: 30_000,
      timeoutMsg: "The update check never answered",
    });
    expect(await textOf(sel.aboutUpdateStatus)).toMatch(/latest version|is available|GitHub/);
    const toggle = await browser.$(sel.settingsUpdateCheck);
    expect(await toggle.getAttribute("aria-checked")).toBe("true");
  });
});
