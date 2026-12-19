/**
 * Every view of the app, in the dark theme and the light one, to compare by eye:
 * alignments, paddings, headers and menus across views. Not part of the E2E
 * suite (outside `specs/`) nor of CI: run it with `npm run screenshots:gallery`
 * and open `e2e/gallery/index.html` (git-ignored), dark and light side by side.
 *
 * A shot that fails is logged and the others go on; the last test fails with
 * the list of those not taken.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buttonInRow,
  click,
  closeAllTabs,
  connectToConnection,
  fill,
  navigateTo,
  openConnectionEditor,
  openCredentialEditor,
  openRunPanel,
  openSettingsTab,
  rightClick,
  rowAction,
  waitForGone,
  waitForHostKeyRefusal,
} from "../helpers/flows.js";
import { currentTestDataDir } from "../helpers/data-dir.js";
import { TARGETS } from "../helpers/docker.js";
import { plantBogusHostKeys } from "../helpers/known-hosts.js";
import { sel } from "../helpers/selectors.js";
import {
  LIVE,
  LIVE_CREDENTIAL,
  addDemoData,
  openDemoFiles,
  openDemoTerminal,
  prepareDemo,
  shoot,
  splitDemoTerminal,
} from "./demo.js";

const OUT = resolve(__dirname, "../gallery");
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];
const SSH_CONFIG = "/tmp/ssix-demo/ssh_config";
const SETTINGS = ["appearance", "terminal", "sessions", "files", "sync", "security", "shortcuts", "about"] as const;

interface Shot {
  /** `<view>-<state>`. */
  name: string;
  /** Bring the app to what the picture shows. */
  take: () => Promise<unknown>;
  /** Undo what closing the overlays does not (a layout, an open row). */
  after?: () => Promise<unknown>;
}

/** Until at least one element matches: a list has several. */
const waitFor = (selector: string, timeout = 10_000) =>
  browser.waitUntil(async () => (await browser.$$(selector).length) > 0, {
    timeout,
    timeoutMsg: `${selector} never showed`,
  });
const menuOpen = () => waitFor(sel.contextMenu);
const inRunPanel = (selector: string) => `${sel.runPanel} ${selector}`;

async function listLayout(): Promise<void> {
  await navigateTo("connections");
  await click(sel.layoutToggleList);
  await waitFor(sel.connectionRowByName("web-01"));
}

/** What `known_hosts` held before a changed key was planted, put back after the picture. */
let knownHostsBefore: string | null = null;
const knownHostsPath = () => join(currentTestDataDir()!, "known_hosts");

/** The live connection refused for a changed host key: stale keys planted, then a connect. */
async function hostKeyChanged(): Promise<void> {
  // Nothing left open on it: a new tab would ride an open login and never check the key.
  await closeAllTabs();
  await click(sel.navFiles);
  const disconnect = await browser.$(sel.filesDisconnect);
  if ((await disconnect.isExisting()) && (await disconnect.isEnabled())) await disconnect.click();
  knownHostsBefore = existsSync(knownHostsPath()) ? readFileSync(knownHostsPath(), "utf8") : "";
  plantBogusHostKeys(knownHostsPath(), TARGETS.a.host, TARGETS.a.sshPort);
  await navigateTo("connections");
  await connectToConnection(LIVE);
  await waitForHostKeyRefusal();
}

async function restoreHostKeys(): Promise<void> {
  if (knownHostsBefore !== null) writeFileSync(knownHostsPath(), knownHostsBefore);
  knownHostsBefore = null;
  await closeAllTabs();
}

/** The window as narrow as the side panel's smallest (half of 640 px), for `shot`, then back. */
function narrow(shot: Shot): Shot {
  return {
    name: `narrow-${shot.name}`,
    take: async () => {
      await browser.setWindowSize(640, 760);
      await shot.take();
    },
    after: async () => {
      await browser.setWindowSize(1200, 760);
      await shot.after?.();
    },
  };
}

async function openRunHistory(): Promise<void> {
  await openRunPanel(LIVE);
  await click(inRunPanel(sel.runHistoryButton));
  await waitFor(sel.runHistory);
}

/** Taken before the demo data exists: every list empty. */
const EMPTY: Shot[] = [
  { name: "connections-empty", take: () => navigateTo("connections").then(() => waitFor(sel.addConnectionButton)) },
  { name: "forwards-empty", take: () => navigateTo("forwards").then(() => waitFor(sel.addForwardButton)) },
  { name: "credentials-empty", take: () => navigateTo("credentials").then(() => waitFor(sel.addCredentialButton)) },
  { name: "snippets-empty", take: () => navigateTo("snippets").then(() => waitFor(sel.addSnippetButton)) },
];

const SHOTS: Shot[] = [
  { name: "connections-list", take: listLayout },
  {
    name: "connections-details",
    take: async () => {
      await listLayout();
      await (await buttonInRow(await browser.$(sel.connectionRowByName("web-01")), sel.connectionExpand)).click();
      await waitFor(`${sel.connectionRowByName("web-01")} ${sel.connectionDetailsOpen}`);
    },
    after: () => click(`${sel.connectionRowByName("web-01")} ${sel.connectionExpand}`),
  },
  {
    name: "connections-tiles",
    take: async () => {
      await navigateTo("connections");
      await click(sel.layoutToggleTile);
      await waitFor(sel.connectionRowByName("web-01"));
    },
    after: listLayout,
  },
  {
    name: "connections-folders",
    take: async () => {
      await navigateTo("connections");
      await click(sel.layoutToggleFolders);
      await waitFor(sel.folderTree);
    },
    after: listLayout,
  },
  {
    name: "connections-row-menu",
    take: async () => {
      await listLayout();
      await rightClick(sel.connectionRowByName("web-01"));
      await menuOpen();
    },
  },
  { name: "connections-form", take: () => openConnectionEditor("db-primary") },
  {
    name: "connections-import",
    take: async () => {
      await navigateTo("connections");
      await click(sel.importConfigButton);
      await click(sel.importMenuSshConfig);
      await waitFor(sel.importDialog);
      await fill(sel.importPath, SSH_CONFIG);
      await click(sel.importLoad);
      await waitFor(sel.importItems);
    },
  },
  {
    name: "connections-delete-confirm",
    take: async () => {
      await listLayout();
      await (await rowAction(await browser.$(sel.connectionRowByName("web-01")), sel.connectionRowDeleteButton)).click();
      await waitFor(sel.confirmDeleteConnection);
    },
  },
  {
    name: "command-palette-open",
    take: async () => {
      await navigateTo("connections");
      await browser.keys(["Control", "k"]);
      await waitFor(sel.connectPickerInput);
    },
  },
  { name: "forwards-list", take: () => navigateTo("forwards").then(() => waitFor(sel.forwardRowByName("Postgres tunnel"))) },
  {
    name: "forwards-row-menu",
    take: async () => {
      await navigateTo("forwards");
      await rightClick(sel.forwardMainByName("Postgres tunnel"));
      await menuOpen();
    },
  },
  { name: "credentials-list", take: () => navigateTo("credentials").then(() => waitFor(sel.credentialRowByName("Deploy key"))) },
  { name: "credentials-form", take: () => openCredentialEditor(LIVE_CREDENTIAL) },
  { name: "snippets-list", take: () => navigateTo("snippets").then(() => waitFor(sel.snippetRowByName("Disk usage"))) },
  {
    name: "snippets-form",
    take: async () => {
      await navigateTo("snippets");
      const row = await browser.$(sel.snippetRowByName("Disk usage"));
      await (await rowAction(row, sel.snippetRowEdit, sel.snippetRowMore)).click();
      await waitFor(`${sel.appPanelSlot} ${sel.snippetForm}`);
    },
  },
  { name: "terminals-one-tab", take: openDemoTerminal },
  {
    name: "terminals-terminal-menu",
    take: async () => {
      await rightClick('[data-testid="terminal-pane"] .xterm-screen');
      // Copy is there only with text selected, Paste only with something to paste.
      await menuOpen();
    },
  },
  {
    name: "terminals-tab-menu",
    take: async () => {
      await rightClick(sel.terminalTabByName(LIVE));
      await menuOpen();
    },
  },
  { name: "terminals-split", take: splitDemoTerminal },
  { name: "files-browser", take: openDemoFiles },
  {
    name: "files-row-menu",
    take: async () => {
      await rightClick(sel.fileRow("remote", "VERSION"));
      await menuOpen();
    },
  },
  {
    name: "run-panel",
    take: async () => {
      await openRunPanel(LIVE);
      await fill(inRunPanel(sel.commandBody), "uptime");
      await click(inRunPanel(sel.runWhereResults));
      await click(inRunPanel(sel.scriptRun));
      await waitFor(`${sel.scriptResultByName(LIVE)}[data-status="success"]`, 30_000);
    },
  },
  {
    name: "run-history",
    take: async () => {
      await openRunHistory();
      await waitFor(sel.runHistoryRow);
    },
  },
  {
    // Also leaves the history as the next pass finds it.
    name: "run-history-empty",
    take: async () => {
      await openRunHistory();
      await click(sel.runHistoryClear);
      await click(sel.runHistoryClearConfirm);
      await waitForGone(sel.runHistoryRow);
    },
  },
  { name: "terminals-host-key-changed", take: hostKeyChanged, after: restoreHostKeys },
  { name: "logs-list", take: () => navigateTo("logs").then(() => waitFor(sel.logEntry)) },
  {
    name: "git-sync-view",
    take: () => navigateTo("git-sync").then(() => waitFor(`${sel.gitSyncConfigure}, ${sel.gitSyncRepoPath}`)),
  },
  ...SETTINGS.map((id) => ({ name: `settings-${id}`, take: () => openSettingsTab(id) })),
  // Rows of buttons stay on one line in the narrowest window: the panels and views that hold most.
  narrow({ name: "connections-form", take: () => openConnectionEditor("db-primary") }),
  narrow({ name: "run-panel", take: () => openRunPanel(LIVE) }),
  narrow({ name: "files-browser", take: openDemoFiles }),
  narrow({ name: "terminals-host-key-changed", take: hostKeyChanged, after: restoreHostKeys }),
  narrow({ name: "logs-list", take: () => navigateTo("logs").then(() => waitFor(sel.logEntry)) }),
  narrow({ name: "settings-security", take: () => openSettingsTab("security") }),
];

const ALL = [...EMPTY, ...SHOTS];
const fileOf = (shot: Shot, theme: Theme) =>
  `${String(ALL.indexOf(shot) + 1).padStart(2, "0")}-${shot.name}-${theme}.png`;

/** Escape out of every menu, dialog and side panel, one layer at a time. */
async function closeOverlays(): Promise<void> {
  const overlay = () =>
    browser.execute(() => document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]') !== null);
  for (let i = 0; i < 5 && (await overlay()); i++) {
    await browser.keys(["Escape"]);
    await browser.pause(300);
  }
}

async function setTheme(theme: Theme): Promise<void> {
  await openSettingsTab("appearance");
  await click(`//button[@role="radio"][normalize-space()="${theme}"]`);
  await browser.waitUntil(
    () => browser.execute((t: string) => document.documentElement.classList.contains(t), theme),
    { timeout: 5_000, timeoutMsg: `The app did not turn ${theme}` },
  );
}

/** Each shot in each theme, the theme set once per pass; a pass starts with no terminal open. */
function pass(shots: Shot[]): void {
  for (const theme of THEMES) {
    it(`${theme} theme`, async () => {
      await closeAllTabs();
      await setTheme(theme);
    });
    for (const shot of shots) {
      it(fileOf(shot, theme), async () => {
        try {
          await shot.take();
          await shoot(join(OUT, fileOf(shot, theme)));
        } finally {
          await closeOverlays();
          // Logged, not thrown: it must not hide why the shot failed.
          await shot.after?.().catch((e: Error) => console.error(`[gallery] ${shot.name} cleanup: ${e.message}`));
        }
      });
    }
  }
}

/** One page with every shot, dark beside light, its file name under each. */
function writeIndex(): void {
  const figure = (file: string) =>
    `<figure>${
      existsSync(join(OUT, file))
        ? `<a href="${file}"><img src="${file}" alt="${file}" loading="lazy"></a>`
        : `<div class="missing">not taken</div>`
    }<figcaption>${file}</figcaption></figure>`;
  const sections = ALL.map(
    (shot) => `<section><div class="pair">${THEMES.map((theme) => figure(fileOf(shot, theme))).join("")}</div></section>`,
  );
  writeFileSync(
    join(OUT, "index.html"),
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>SSIX gallery</title>
<style>
  body { margin: 24px; font: 14px system-ui, sans-serif; background: #888; color: #111; }
  section { margin-bottom: 32px; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  figure { margin: 0; }
  img, .missing { display: block; width: 100%; border: 1px solid #444; }
  .missing { aspect-ratio: 1200 / 760; display: grid; place-items: center; background: #ccc; }
  figcaption { margin-top: 4px; font-family: ui-monospace, monospace; }
</style></head><body>
<h1>SSIX gallery: dark and light</h1>
${sections.join("\n")}
</body></html>
`,
  );
}

describe("Gallery", () => {
  const failed: string[] = [];

  before(async () => {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    mkdirSync("/tmp/ssix-demo", { recursive: true });
    writeFileSync(
      SSH_CONFIG,
      "Host bastion\n  HostName bastion.example.com\n  User ops\n\n" +
        "Host cache-01\n  HostName 10.0.5.20\n  User deploy\n  ProxyJump bastion\n\n" +
        "Host web-*\n  User deploy\n",
    );
    await prepareDemo();
  });

  afterEach(async function () {
    const test = this.currentTest;
    if (test?.state === "failed") {
      failed.push(`${test.title}: ${test.err?.message ?? "failed"}`);
      console.error(`[gallery] not taken: ${test.title}`);
    }
    // A broken app must not stop the shots after this one.
    await closeOverlays().catch(() => {});
  });

  pass(EMPTY);

  it("demo data", addDemoData);

  pass(SHOTS);

  it("writes the gallery", () => {
    writeIndex();
    console.log(`[gallery] ${OUT}/index.html`);
    if (failed.length > 0) throw new Error(`${failed.length} step(s) failed:\n${failed.join("\n")}`);
  });
});
