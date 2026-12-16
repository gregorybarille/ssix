/**
 * High-level interaction flows used across multiple specs.
 *
 * These wrap repetitive WDIO sequences (open form, fill, submit) so
 * specs read closer to "what is being tested" than "how WDIO works".
 * Each helper waits for its observable side-effect (form closed, list
 * row appeared, terminal output present) so callers can chain.
 */
import { sel } from "./selectors.js";

/**
 * Run `action` again, up to three times in all, when Linux tauri-driver/WebKit
 * loses an element: its search, or a handle it made, can land on a node as
 * React replaces it (a list that refreshes, a dialog that reflows), and it
 * throws a stale element error though the page is fine. Only for actions that
 * can be repeated: finding, waiting, a click that did not happen.
 */
export async function retryStale<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const stale = /stale element|Node with identifier .* was not found/i.test(message);
      if (!stale || attempt >= 3) throw error;
      await browser.pause(250);
    }
  }
}

/**
 * Open the closed fold (`FormFold`, e.g. the connection form's "Advanced
 * options") or the Settings tab that holds the element, as a person would
 * before using it.
 */
export async function openFoldFor(selector: string): Promise<void> {
  await retryStale(() => openFoldOnce(selector));
}

async function openFoldOnce(selector: string): Promise<void> {
  const el = await browser.$(selector);
  await el.waitForExist({ timeout: 10_000 });
  // An XPath selector names nothing in a fold, and querySelector would throw on it.
  if (selector.startsWith("/") || selector.startsWith("(")) return;
  await browser.execute((target: string) => {
    const element = document.querySelector(target);
    // A settings tab not open (every tab stays mounted): Radix opens one on mouse down.
    const panel = element?.closest<HTMLElement>('[role="tabpanel"][data-state="inactive"]');
    const tab = panel && document.getElementById(panel.getAttribute("aria-labelledby") ?? "");
    tab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    const fold = element?.closest<HTMLElement>("[data-fold-content][hidden]");
    if (fold) document.getElementById(fold.id.replace(/-content$/, "-toggle"))?.click();
  }, selector);
}

export async function fill(selector: string, value: string): Promise<void> {
  await openFoldFor(selector);
  const el = await browser.$(selector);
  await el.waitForExist({ timeout: 10_000 });
  // WebKit's driver scrolls a field only to the bottom edge, under a form's sticky footer.
  await el.scrollIntoView({ block: "center" });
  await el.waitForClickable({ timeout: 10_000 });
  // setValue clears + types — matches user-event semantics of unit tests.
  await el.setValue(value);
}

/**
 * Wait until nothing matches. Linux tauri-driver/WebKit throws a stale element
 * error when WebDriver's search lands on a node as React removes it, and
 * `browser.$` is such a search, so look from inside the page.
 */
export async function waitForGone(selector: string): Promise<void> {
  await browser.waitUntil(
    () => browser.execute((s: string) => document.querySelector(s) === null, selector),
    { timeout: 10_000, timeoutMsg: `${selector} is still there` },
  );
}

export async function click(selector: string): Promise<void> {
  await openFoldFor(selector);
  await retryStale(async () => {
    const el = await browser.$(selector);
    await el.waitForClickable({ timeout: 10_000 });
    await el.click();
  });
}

/** Bring a field far down a form into view. */
export async function reveal(selector: string): Promise<void> {
  await openFoldFor(selector);
  const el = await browser.$(selector);
  await el.waitForExist({ timeout: 10_000 });
  await el.scrollIntoView({ block: "center" });
}

/**
 * A clickable button inside a connection row. A row off screen has no layout
 * (`content-visibility`) until it comes into view, as a person scrolling would bring it.
 */
export async function buttonInRow(
  row: WebdriverIO.Element,
  selector: string,
): Promise<WebdriverIO.Element> {
  await row.scrollIntoView({ block: "center" });
  const button = await row.$(selector);
  await button.waitForClickable({ timeout: 10_000 });
  return button;
}

/**
 * Open a row's "More actions" menu and return its item matching `item`. A
 * connection row's by default; `more` names another kind's ⋯ (a credential's,
 * a forward's, a snippet's).
 */
export async function rowAction(
  row: WebdriverIO.Element,
  item: string,
  more: string = sel.connectionRowMoreButton,
): Promise<WebdriverIO.Element> {
  await (await buttonInRow(row, more)).click();
  const entry = await browser.$(`[role="menu"] ${item}`);
  await entry.waitForClickable({ timeout: 10_000 });
  return entry;
}

export async function clickDialogFooterButton(selector: string): Promise<void> {
  await openFoldFor(selector);
  const el = await browser.$(selector);
  await el.waitForExist({ timeout: 10_000 });

  // Linux tauri-driver/WebKit can stale element handles while dialog
  // footers reflow. Work purely from the selector inside the page so
  // scroll + click target the current live node instead of a cached
  // WebDriver element reference.
  await browser.execute((targetSelector: string) => {
    const button = document.querySelector<HTMLElement>(targetSelector);
    if (!button) {
      throw new Error(`Dialog footer button not found: ${targetSelector}`);
    }
    button.scrollIntoView({ block: "center" });
    button.click();
  }, selector);
}

export async function navigateTo(
  view: "connections" | "credentials" | "forwards" | "snippets" | "settings" | "git-sync" | "logs",
): Promise<void> {
  const map = {
    connections: sel.navConnections,
    credentials: sel.navCredentials,
    forwards: sel.navForwards,
    snippets: sel.navSnippets,
    settings: sel.navSettings,
    "git-sync": sel.navGitSync,
    logs: sel.navLogs,
  } as const;
  await click(map[view]);
}

/** Open Settings at one of its tabs. */
export async function openSettingsTab(
  id: "appearance" | "terminal" | "sessions" | "files" | "sync" | "security" | "shortcuts" | "about",
): Promise<void> {
  await navigateTo("settings");
  await click(sel.settingsTab(id));
  await browser.waitUntil(
    async () => (await (await browser.$(sel.settingsTab(id))).getAttribute("data-state")) === "active",
    { timeout: 5_000, timeoutMsg: `The ${id} tab of Settings never opened` },
  );
}

export interface PasswordCredentialInput {
  name: string;
  username: string;
  password: string;
}

export async function createPasswordCredential(input: PasswordCredentialInput): Promise<void> {
  await navigateTo("credentials");
  await click(sel.addCredentialButton);
  await fill(sel.credentialFormName, input.name);
  await fill(sel.credentialFormUsername, input.username);
  await click(sel.credentialFormKindPassword);
  await fill(sel.credentialFormPassword, input.password);
  await click(sel.credentialFormSubmit);
  // form closes on success
  const form = await browser.$(sel.credentialForm);
  await form.waitForExist({ reverse: true, timeout: 10_000 });
}

/**
 * Open the editor for the credential named `name` and wait until its
 * secrets have been fetched (`get_credential_secrets`) and prefilled.
 */
/**
 * Full `textContent` of an element. WebKitGTK's WebDriver `getText` can
 * return "" for a list row whose text sits in truncated children.
 */
export async function textContentOf(el: WebdriverIO.Element): Promise<string> {
  return browser.execute((node: HTMLElement) => node.textContent ?? "", el as unknown as HTMLElement);
}

/**
 * Choose the option whose `data-name` is `name` in the Radix Select behind
 * `triggerSelector`, and confirm the trigger now shows it.
 *
 * The option is picked from the keyboard (focused, then Enter), never by
 * a click: a long list is still scrolling to the current value while it
 * opens, so a click at the coordinates measured a moment before lands on
 * another option. Radix moves focus into the list once it is open, so
 * that is awaited first, or it would take focus back from the option.
 * The pick is still verified and retried, since a wrong value would only
 * fail much later.
 */
export async function pickOption(triggerSelector: string, name: string): Promise<void> {
  await openFoldFor(triggerSelector);
  const trigger = await browser.$(triggerSelector);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await trigger.waitForClickable({ timeout: 10_000 });
    await trigger.click();
    const option = await browser.$(`[role="option"][data-name="${name}"]`);
    await option.waitForExist({ timeout: 10_000 });
    await browser.waitUntil(
      () => browser.execute(() => !!document.activeElement?.closest('[role="listbox"]')),
      { timeout: 5_000, timeoutMsg: "The listbox never took focus" },
    );
    const focused = await browser.execute((node: HTMLElement) => {
      node.scrollIntoView({ block: "nearest" });
      node.focus();
      return document.activeElement === node;
    }, option as unknown as HTMLElement);
    if (focused) await browser.keys(["Enter"]);
    const picked = await browser
      .waitUntil(async () => (await textContentOf(trigger)).includes(name), { timeout: 2_000 })
      .catch(() => false);
    if (picked) return;
    // Close a listbox the missed click left open before trying again.
    if (await (await browser.$('[role="listbox"]')).isExisting()) {
      await browser.keys(["Escape"]);
    }
  }
  throw new Error(`Could not select "${name}" in ${triggerSelector}`);
}

/** Pick a connection's kind by its label: for a forward, the type and then which forward. */
export async function pickConnectionKind(kind: string): Promise<void> {
  const forward = kind.includes("forward");
  await pickOption(sel.connectionFormType, forward ? sel.connectionFormTypePortForward : kind);
  if (forward) await pickOption(sel.connectionFormForwardKind, kind);
}

export async function openCredentialEditor(name: string): Promise<void> {
  await navigateTo("credentials");
  const row = await browser.$(sel.credentialRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  // Edit… is in the row's menu, under its ⋯.
  await (await rowAction(row, sel.credentialRowEditButton, sel.credentialRowMoreButton)).click();
  const loaded = await browser.$(sel.credentialFormSecretsState("loaded"));
  await loaded.waitForExist({ timeout: 10_000 });
}

export interface DirectConnectionInput {
  name: string;
  host: string;
  port: number;
  /** The saved credential to pick; without it, `askLogin` must be set. */
  credentialName?: string;
  /** Save no credential: the login is asked in the pane when it opens. */
  askLogin?: boolean;
  tags?: string[];
  /** Label of a verbosity option, e.g. "-vv (negotiated algorithms)". */
  verbosity?: string;
  proxyCommand?: string;
  /** Fill more of the form, just before it is saved. */
  beforeSave?: () => Promise<void>;
}

export async function saveConnectionForm(): Promise<void> {
  await clickDialogFooterButton(sel.connectionFormSubmit);
  const form = await browser.$(sel.connectionForm);
  await form.waitForExist({ reverse: true, timeout: 10_000 });
}

export async function createDirectConnection(input: DirectConnectionInput): Promise<void> {
  await navigateTo("connections");
  await click(sel.addConnectionButton);
  await fill(sel.connectionFormName, input.name);
  await pickOption(sel.connectionFormType, sel.connectionFormKindDirect);
  await fill(sel.connectionFormHost, input.host);
  await fill(sel.connectionFormPort, String(input.port));
  if (input.askLogin) await click(sel.connectionFormAuthAsk);
  else if (input.credentialName) await pickOption(sel.connectionFormCredential, input.credentialName);
  if (input.verbosity) {
    await pickOption(sel.connectionFormVerbosity, input.verbosity);
  }
  if (input.proxyCommand) {
    await reveal(sel.connectionFormProxyCommand);
    await fill(sel.connectionFormProxyCommand, input.proxyCommand);
  }
  if (input.tags && input.tags.length > 0) {
    await openFoldFor("#tags");
    const tagsInput = await browser.$("#tags");
    await tagsInput.waitForExist({ timeout: 10_000 });
    for (const tag of input.tags) {
      await tagsInput.click();
      await tagsInput.setValue(tag);
      await browser.keys(["Enter"]);
    }
  }
  await input.beforeSave?.();
  await saveConnectionForm();
}

/**
 * Open a connection by clicking its visible "Connect" button. The
 * row's outer click handler is wired to onSelect, not onConnect, so
 * doubleClick() on the row won't reliably start a session — the only
 * direct UI affordance is the per-row connect button (always visible,
 * not hidden behind hover state).
 */
/**
 * Rows are only sure to exist in the list / tile layouts. A previous spec
 * may have left the persisted layout on "folders" with the row's folder
 * collapsed, so switch back before looking for a row.
 */
export async function ensureConnectionRowsLayout(): Promise<void> {
  await navigateTo("connections");
  const list = await browser.$(sel.connectionList);
  if (await list.isExisting()) return;
  const toggle = await browser.$(sel.layoutToggleList);
  if (await toggle.isExisting()) {
    await toggle.click();
    await list.waitForExist({ timeout: 10_000 });
  }
}

/** Open a saved connection's form from its row in the Connections view. */
export async function openConnectionEditor(name: string): Promise<void> {
  await navigateTo("connections");
  await ensureConnectionRowsLayout();
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  await (await rowAction(row, sel.connectionRowEditButton)).click();
  await (await browser.$(sel.connectionForm)).waitForExist({ timeout: 10_000 });
}

export async function connectToConnection(name: string): Promise<void> {
  await ensureConnectionRowsLayout();
  const row = await browser.$(sel.connectionRowByName(name));
  await row.waitForExist({ timeout: 10_000 });
  const btn = await buttonInRow(row, '[data-testid^=\"connect-button-\"]');
  await btn.click();
}

/**
 * Read the terminal text. The app exposes every open terminal's buffer via
 * `window.__ssixTerminalText` (see `src/services/terminalRegistry.ts`) because
 * the WebGL renderer draws to a canvas and leaves no text in the DOM. Fall
 * back to the DOM-renderer rows when the hook is unavailable.
 */
export async function readTerminalText(): Promise<string> {
  const fromBuffer = await browser.execute(
    () => window.__ssixTerminalText?.() ?? null,
  );
  if (typeof fromBuffer === "string") return fromBuffer;
  const rows = await browser.$$(`${sel.terminalContainer} .xterm-rows > div`);
  const parts: string[] = [];
  for (const r of rows) {
    parts.push(await r.getText());
  }
  return parts.join("\n");
}

/** Wait for a FailedTerminal whose backend error contains `needle`. */
export async function waitForFailedTerminalError(needle: string, timeoutMs = 30_000): Promise<string> {
  let lastError = "";
  await browser.waitUntil(
    async () => {
      const failed = await browser.$(sel.failedTerminal);
      if (!(await failed.isExisting())) return false;
      lastError = (await failed.getAttribute("data-error")) ?? "";
      return lastError.includes(needle);
    },
    {
      timeout: timeoutMs,
      timeoutMsg: `No FailedTerminal with error containing ${JSON.stringify(needle)} within ${timeoutMs}ms (last: ${JSON.stringify(lastError)})`,
    },
  );
  return lastError;
}

/**
 * Wait for a pane refused because the server's host key changed: its error
 * code, not its words, and `needle` in what it reports. Returns
 * `host=… port=… fingerprint=…`, a line, then the message the pane shows.
 */
export async function waitForHostKeyRefusal(needle = "", timeoutMs = 30_000): Promise<string> {
  let last = "";
  await browser.waitUntil(
    async () => {
      const failed = await browser.$(sel.failedTerminal);
      if (!(await failed.isExisting())) return false;
      if ((await failed.getAttribute("data-error-code")) !== "host_key_mismatch") return false;
      last = `${await failed.getAttribute("data-host-key")}\n${await failed.getAttribute("data-error")}`;
      return last.includes(needle);
    },
    {
      timeout: timeoutMs,
      timeoutMsg: `No FailedTerminal refused for a changed host key with ${JSON.stringify(needle)} within ${timeoutMs}ms (last: ${JSON.stringify(last)})`,
    },
  );
  return last;
}

export async function waitForTerminalContains(needle: string, timeoutMs = 30_000): Promise<void> {
  try {
    await browser.waitUntil(
      async () => (await readTerminalText()).includes(needle),
      {
        timeout: timeoutMs,
        timeoutMsg: `Terminal did not contain ${JSON.stringify(needle)} within ${timeoutMs}ms`,
      },
    );
  } catch {
    // Re-throw with a richer message if a FailedTerminal is mounted —
    // the underlying SSH failure is the real diagnostic.
    const richer = await buildTerminalTimeoutMessage(needle, timeoutMs);
    if (richer) throw new Error(richer);

    const terminalText = await readTerminalText().catch(() => "");
    throw new Error(
      `Terminal did not contain ${JSON.stringify(needle)} within ${timeoutMs}ms.\n` +
        `Visible terminal text:\n${terminalText || "(empty)"}`,
    );
  }
}

async function buildTerminalTimeoutMessage(needle: string, timeoutMs: number): Promise<string | null> {
  try {
    const failed = await browser.$('[data-testid=\"failed-terminal\"]');
    if (await failed.isExisting()) {
      const err = await failed.getAttribute("data-error");
      if (err && err.length > 0) {
        return `Terminal showed FailedTerminal instead of expected ${JSON.stringify(needle)} (backend error): ${err}`;
      }
      return `Terminal stuck on FailedTerminal (still connecting / no error reported) waiting for ${JSON.stringify(needle)} within ${timeoutMs}ms`;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Type into the focused terminal. xterm.js forwards keystrokes from
 * its hidden textarea, so we focus the container then send keys.
 *
 * One `keys` call per key: within a call the keys are held down together,
 * so a repeated one is typed once ("kill" arrives as "kil").
 */
export async function typeIntoTerminal(text: string): Promise<void> {
  const term = await browser.$(sel.terminalContainer);
  await term.click();
  for (const key of text) await browser.keys([key]);
}

/** Close every tab, confirming for each one that holds a live shell. */
/**
 * Open the Run panel from a connection's menu (`item`: `sel.runCommandButton`
 * or `sel.runScriptButton`), with that connection ticked.
 */
export async function openRunPanel(connection: string, item: string): Promise<void> {
  await navigateTo("connections");
  await ensureConnectionRowsLayout();
  const row = await browser.$(sel.connectionRowByName(connection));
  await row.waitForExist({ timeout: 10_000 });
  await (await rowAction(row, item)).click();
  await (await browser.$(`${sel.appPanelSlot} ${sel.runPanel}`)).waitForExist({ timeout: 10_000 });
  // Beside the list it was asked from.
  expect(await (await browser.$(sel.addConnectionButton)).isExisting()).toBe(true);
  await browser.waitUntil(
    async () => (await textContentOf(await browser.$(sel.scriptRunHosts))).includes("on 1 host"),
    { timeout: 5_000, timeoutMsg: "the connection asked for was not the one host picked" },
  );
}

/** Open the snippet palette from the keyboard. */
export async function pressPaletteShortcut(): Promise<void> {
  await browser.keys(["Control", "Shift", "s"]);
  await (await browser.$(sel.snippetPalette)).waitForExist({ timeout: 10_000 });
}

/**
 * Open an element's menu as a right click does. WebKitWebDriver's own right click is
 * not one: it reports the release as the left button, which clicks whatever is
 * under the pointer, and the page goes on seeing the right button held, so no
 * later press fires a pointerdown and every drag after it silently does nothing.
 */
export async function rightClick(selector: string): Promise<void> {
  const found = await browser.execute((s: string) => {
    const element = document.querySelector<HTMLElement>(s);
    if (!element) return false;
    const box = element.getBoundingClientRect();
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
    return true;
  }, selector);
  expect(found).toBe(true);
}

export async function closeAllTabs(): Promise<void> {
  const openTabs = () => browser.$$(sel.terminalTabCloseAny).length;
  const confirmation = () => browser.$(sel.confirmClosePaneConfirm);
  // From inside the page, as a dialog on its way out can be gone by the time of the click.
  const clickIfThere = (selector: string) =>
    browser.execute(
      (target: string) => document.querySelector<HTMLElement>(target)?.click(),
      selector,
    );
  for (let before = await openTabs(); before > 0; before = await openTabs()) {
    await clickIfThere(sel.terminalTabCloseAny);
    await browser.waitUntil(
      async () => (await openTabs()) < before || (await confirmation().isExisting()),
      { timeout: 10_000, timeoutMsg: "A terminal tab neither closed nor asked to" },
    );
    // A question already open comes first, so this tab's can take a second answer.
    await browser.waitUntil(
      async () => {
        await clickIfThere(sel.confirmClosePaneConfirm);
        return (await openTabs()) < before;
      },
      { timeout: 10_000, timeoutMsg: "A terminal tab did not close after confirming" },
    );
  }
}
