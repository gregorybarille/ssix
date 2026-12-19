/**
 * Spec 19: import from an OpenSSH config, and from other programs' sessions.
 *
 * The spec writes its own config in a temp directory and types its path into
 * the panel, since the app and this process share a filesystem both here and
 * in the dockerized runner. It covers:
 *   - a preview that lists what will be created and what is skipped, with
 *     reasons, and saves nothing;
 *   - an import of only the rows left ticked, checked against the stored
 *     connections and credentials;
 *   - two accounts on one server, told apart by their keys;
 *   - a second import of the same file creating nothing;
 *   - a name clash that leaves the existing connection alone;
 *   - a host imported with only a key path really connecting;
 *   - a host that names no key really connecting with the agent;
 *   - imported remote and dynamic forwards really starting;
 *   - an unticked row leaving its name and credential name to the others;
 *   - a row that runs a command or opens a port starting unticked, saying why;
 *   - every row held back when part of the config was not applied;
 *   - unreadable files and hostile lines being reported;
 *   - MobaXterm sessions, with their folder, and an RDP session skipped;
 *   - an mRemoteNG file whose password, imported on request, really signs in;
 *   - a folder of Remmina files, with a name used in two groups: the second is named after its group.
 */
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  buttonInRow,
  click,
  closeAllTabs,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
  navigateTo,
  textContentOf,
  typeIntoTerminal,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { startForward, stopForward } from "../helpers/forwards.js";
import { sel } from "../helpers/selectors.js";
import { agentPublicKey } from "../helpers/ssh-agent.js";

interface StoredConnection {
  id: string;
  name: string;
  folder?: string;
  host: string;
  port: number;
  type: string;
  credential_id?: string;
  gateway_host?: string;
  gateway_port?: number;
  gateway_credential_id?: string;
  bind_address?: string;
  local_port?: number;
  remote_port?: number;
  destination_host?: string;
  destination_port?: number;
  proxy_command?: string;
}

interface StoredCredential {
  id: string;
  name: string;
  username: string;
  type: string;
  private_key_path?: string;
  private_key?: string;
}

/** Call a backend command from the webview, to check what was really stored. */
async function backend<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await browser.execute(
    async (name: string, payload: Record<string, unknown>) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const invoke = (window as any).__TAURI_INTERNALS__.invoke;
      try {
        return { value: await invoke(name, payload) };
      } catch (err) {
        return { error: String(err) };
      }
    },
    command,
    args,
  );
  const { value, error } = answer as { value?: T; error?: string };
  if (error !== undefined) throw new Error(`${command}: ${error}`);
  return value as T;
}

const connections = () => backend<StoredConnection[]>("get_connections");
const credentials = () => backend<StoredCredential[]>("get_credentials");

async function connectionNamed(name: string): Promise<StoredConnection> {
  const found = (await connections()).find((c) => c.name === name);
  if (!found) throw new Error(`No connection named ${name}`);
  return found;
}

async function credentialOf(id: string | undefined): Promise<StoredCredential> {
  const found = (await credentials()).find((c) => c.id === id);
  if (!found) throw new Error(`No credential with id ${id}`);
  return found;
}

async function openImportOf(path: string): Promise<void> {
  await navigateTo("connections");
  await click(sel.importConfigButton);
  await click(sel.importMenuSshConfig);
  await (await browser.$(sel.importDialog)).waitForExist({ timeout: 10_000 });
  await fill(sel.importPath, path);
  await click(sel.importLoad);
}

/** Open the panel on another program's sessions and read `path`. */
async function openImportFrom(source: string, path: string): Promise<void> {
  await navigateTo("connections");
  await click(sel.importConfigButton);
  await click(sel.importMenuSshConfig);
  await (await browser.$(sel.importDialog)).waitForExist({ timeout: 10_000 });
  await click(sel.importSource(source));
  await browser.waitUntil(
    async () =>
      (await (await browser.$(sel.importSource(source))).getAttribute("aria-checked")) === "true",
    { timeout: 10_000, timeoutMsg: `${source} was not chosen` },
  );
  await fill(sel.importPath, path);
  await click(sel.importLoad);
}

/**
 * A password as mRemoteNG 1.76+ writes it: base64 of salt, nonce, cipher text
 * and tag, AES-256-GCM with a 16-byte nonce, the salt as associated data, and
 * a key from PBKDF2-HMAC-SHA1 of the default master password "mR3m".
 */
function mremotengEncrypt(plain: string, iterations: number): string {
  const salt = randomBytes(16);
  const nonce = randomBytes(16);
  const key = pbkdf2Sync("mR3m", salt, iterations, 32, "sha1");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(salt);
  const text = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([salt, nonce, text, cipher.getAuthTag()]).toString("base64");
}

async function waitForSkip(name: string): Promise<WebdriverIO.Element> {
  const skip = await browser.$(sel.importSkip(name));
  await skip.waitForExist({ timeout: 10_000 });
  return skip;
}

async function expectSkip(name: string, category: string, reason: string): Promise<void> {
  const skip = await waitForSkip(name);
  expect(await skip.getAttribute("data-category")).toBe(category);
  expect(await textContentOf(skip)).toContain(reason);
}

async function waitForItem(name: string): Promise<WebdriverIO.Element> {
  const row = await browser.$(sel.importItem(name));
  await row.waitForExist({ timeout: 10_000 });
  return row;
}

async function isTicked(name: string): Promise<boolean> {
  const row = await waitForItem(name);
  return (await (await row.$(sel.importItemCheckbox)).getAttribute("aria-checked")) === "true";
}

async function toggle(name: string): Promise<void> {
  const row = await waitForItem(name);
  await (await buttonInRow(row, sel.importItemCheckbox)).click();
}

async function toggleOnIfUnticked(name: string): Promise<void> {
  await waitForItem(name);
  if (!(await isTicked(name))) await toggle(name);
}

async function noticeTexts(): Promise<string[]> {
  const notices = await browser.$$(sel.importNotice);
  return Promise.all(Array.from(notices).map((n) => textContentOf(n)));
}

async function confirmImport(): Promise<void> {
  await click(sel.importConfirm);
  await (await browser.$(sel.importResult)).waitForExist({ timeout: 10_000 });
}

async function closeImport(): Promise<void> {
  await click(sel.importClose);
  await (await browser.$(sel.importDialog)).waitForExist({ reverse: true, timeout: 10_000 });
}

describe("Import from SSH config", () => {
  let dir: string;
  let configPath: string;
  let keyPath: string;

  // Earlier specs already hold connections to server-a as this user, and an
  // import refuses a destination SSIX already has. These hosts reach the same
  // server under another name (a trailing dot, or `localhost`).
  const sameServer = TARGETS.a.host === "127.0.0.1" ? "localhost" : `${TARGETS.a.host}.`;

  before(async () => {
    await waitForServers(["a"]);
    await waitForAppReady();
    dir = mkdtempSync(join(tmpdir(), "ssix-e2e-import-"));
    configPath = join(dir, "config");
    keyPath = join(dir, "id_e2e19");

    // A real key on server-a, so an imported host can really connect. The
    // bootstrap credential goes away again, so the import has to make its own.
    await backend("generate_ssh_key", { input: { storage: "custom_path", path: keyPath } });
    const bootstrap = await backend<StoredCredential>("add_credential", {
      input: {
        name: "cred-19-bootstrap",
        username: TARGETS.a.user,
        type: "ssh_key",
        private_key_path: keyPath,
      },
    });
    await backend("ssh_install_public_key_by_credential", {
      input: {
        credential_id: bootstrap.id,
        host: TARGETS.a.host,
        port: TARGETS.a.sshPort,
        username: TARGETS.a.user,
        password: TARGETS.a.password,
      },
    });
    await backend("delete_credential", { id: bootstrap.id });

    // Existing data the config will run into.
    await createPasswordCredential({ name: "cred-19-pw", username: "dup19", password: "p" });
    await createDirectConnection({
      name: "conn-19-existing",
      host: "10.19.0.1",
      port: 22,
      credentialName: "cred-19-pw",
    });
    const heldKey = await backend<StoredCredential>("add_credential", {
      input: {
        name: "cred-19-key",
        username: "same19",
        type: "ssh_key",
        private_key_path: "/keys/e2e19-same",
      },
    });
    await backend("add_connection", {
      input: {
        name: "conn-19-same-place",
        host: "10.19.0.6",
        port: 22,
        credential_id: heldKey.id,
        type: "direct",
      },
    });

    const extra = join(dir, "extra.conf");
    writeFileSync(extra, "Host e2e19-included\n  HostName 10.19.0.20\n  User inc19\n");
    writeFileSync(
      configPath,
      [
        "# Written by spec 19",
        `Include ${extra}`,
        "",
        "Host e2e19-direct e2e19-direct-alias",
        `  HostName ${sameServer}`,
        `  Port ${TARGETS.a.sshPort}`,
        `  User ${TARGETS.a.user}`,
        `  IdentityFile ${keyPath}`,
        "  LocalForward 23619 server-c:22",
        "  RemoteForward 23620 localhost:22",
        "  DynamicForward 23621",
        "",
        "Host e2e19-bastion",
        "  HostName 10.19.0.2",
        "  Port 2222",
        "  User ops19",
        "",
        "Host e2e19-jumped",
        "  HostName server-c",
        "  User userc",
        "  ProxyJump e2e19-bastion",
        "",
        "Host e2e19-proxied",
        "  HostName 10.19.0.3",
        "  User prox19",
        "  ProxyCommand nc -w 1 %h %p",
        "",
        "Host e2e19-left-out",
        "  HostName 10.19.0.4",
        "  User left19",
        "",
        "Host e2e19-two-hops",
        "  User hops19",
        "  ProxyJump e2e19-a,e2e19-b",
        "",
        "Host e2e19-bad-port",
        "  User port19",
        "  Port 99999",
        "",
        "Host e2e19-bad-token",
        "  User tok19",
        "  ProxyCommand nc %C",
        "",
        // What a connection SSIX already has does, under a new name.
        "Host e2e19-same-place",
        "  HostName 10.19.0.6",
        "  User same19",
        "  IdentityFile /keys/e2e19-same",
        "",
        // The server and user of a connection SSIX has, signing in another way.
        "Host e2e19-other-sign-in",
        "  HostName 10.19.0.1",
        "  User dup19",
        "",
        // Two accounts on one server, told apart only by their keys.
        "Host e2e19-acct-work",
        "  HostName 10.19.0.7",
        "  User acct19",
        "  IdentityFile /keys/e2e19-work",
        "",
        "Host e2e19-acct-personal",
        "  HostName 10.19.0.7",
        "  User acct19",
        "  IdentityFile /keys/e2e19-personal",
        "",
        // The name of a connection SSIX already has, somewhere else.
        "Host conn-19-existing",
        "  HostName 10.19.0.99",
        "  User clash19",
        "",
        "Host e2e19-*.internal",
        "  Port 2200",
        "",
      ].join("\n"),
    );
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows what will be created and what is skipped, and saves nothing", async () => {
    const connectionsBefore = await connections();
    const credentialsBefore = await credentials();

    await openImportOf(configPath);
    for (const name of [
      "e2e19-direct",
      "e2e19-direct (-L 23619)",
      "e2e19-direct (-R 23620)",
      "e2e19-direct (-D 23621)",
      "e2e19-bastion",
      "e2e19-jumped",
      "e2e19-proxied",
      "e2e19-left-out",
      "e2e19-included",
      "e2e19-other-sign-in",
      "e2e19-acct-work",
      "e2e19-acct-personal",
    ]) {
      await waitForItem(name);
    }
    expect(await isTicked("e2e19-direct")).toBe(true);
    expect(await isTicked("e2e19-acct-work")).toBe(true);
    expect(await isTicked("e2e19-acct-personal")).toBe(true);

    // A second alias of one destination is offered, but starts unticked.
    expect(await isTicked("e2e19-direct-alias")).toBe(false);
    expect(await textContentOf(await waitForItem("e2e19-direct-alias"))).toContain(
      "Same destination as 'e2e19-direct'",
    );

    // A command that would run on connect is read first, so it starts unticked.
    const proxied = await browser.$(sel.importItem("e2e19-proxied"));
    expect(await textContentOf(proxied)).toContain("nc -w 1 %h %p");
    expect(await textContentOf(proxied)).toContain("starts unticked");
    expect(await isTicked("e2e19-proxied")).toBe(false);

    await expectSkip("e2e19-two-hops", "unsupported", "2 hops");
    await expectSkip("e2e19-bad-port", "invalid", "99999");
    await expectSkip("e2e19-bad-token", "unsupported", "%C");
    await expectSkip("e2e19-same-place", "already_imported", "conn-19-same-place");
    await expectSkip("conn-19-existing", "name_clash", "already exists");
    await expectSkip("e2e19-*.internal", "pattern", "not a single host");
    expect(await (await browser.$(sel.importItem("conn-19-existing"))).isExisting()).toBe(false);

    expect(await textContentOf(await browser.$(sel.importFiles))).toContain("extra.conf");

    await closeImport();
    expect((await connections()).length).toBe(connectionsBefore.length);
    expect((await credentials()).length).toBe(credentialsBefore.length);
  });

  it("imports only the rows left ticked, as the config describes them", async () => {
    await openImportOf(configPath);
    await toggle("e2e19-left-out");
    await toggle("e2e19-proxied");
    await confirmImport();

    // The preview reloads: what was imported now shows as imported.
    await expectSkip("e2e19-direct", "already_imported", "Already in SSIX");
    await waitForItem("e2e19-left-out");
    await closeImport();

    const names = (await connections()).map((c) => c.name);
    expect(names).toContain("e2e19-included");
    expect(names).not.toContain("e2e19-left-out");
    expect(names).not.toContain("e2e19-direct-alias");

    // Both accounts on the one server, each with its own key.
    const accountKey = async (name: string) =>
      (await credentialOf((await connectionNamed(name)).credential_id)).private_key_path;
    expect(await accountKey("e2e19-acct-work")).toBe("/keys/e2e19-work");
    expect(await accountKey("e2e19-acct-personal")).toBe("/keys/e2e19-personal");

    const direct = await connectionNamed("e2e19-direct");
    expect(direct.type).toBe("direct");
    expect(direct.host).toBe(sameServer);
    expect(direct.port).toBe(TARGETS.a.sshPort);
    const key = await credentialOf(direct.credential_id);
    expect(key.type).toBe("ssh_key");
    expect(key.username).toBe(TARGETS.a.user);
    expect(key.private_key_path).toBe(keyPath);
    // A path and nothing else: no key contents and nothing in the secrets file.
    expect(key.private_key).toBeUndefined();
    expect(await backend("get_credential_secrets", { id: key.id })).toEqual({});

    const local = await connectionNamed("e2e19-direct (-L 23619)");
    expect(local.type).toBe("port_forward");
    expect(local.gateway_host).toBe(sameServer);
    expect(local.gateway_credential_id).toBe(key.id);
    expect(local.local_port).toBe(23619);
    expect(local.destination_host).toBe("server-c");
    expect(local.destination_port).toBe(22);

    const remote = await connectionNamed("e2e19-direct (-R 23620)");
    expect(remote.type).toBe("remote_forward");
    expect(remote.remote_port).toBe(23620);
    expect(remote.destination_host).toBe("localhost");

    const dynamic = await connectionNamed("e2e19-direct (-D 23621)");
    expect(dynamic.type).toBe("dynamic_forward");
    expect(dynamic.local_port).toBe(23621);

    const jumped = await connectionNamed("e2e19-jumped");
    expect(jumped.type).toBe("jump_shell");
    expect(jumped.gateway_host).toBe("10.19.0.2");
    expect(jumped.gateway_port).toBe(2222);
    expect(jumped.destination_host).toBe("server-c");
    expect((await credentialOf(jumped.gateway_credential_id)).username).toBe("ops19");
    expect((await credentialOf(jumped.credential_id)).username).toBe("userc");

    const proxied = await connectionNamed("e2e19-proxied");
    expect(proxied.proxy_command).toBe("nc -w 1 %h %p");

    // A host with no IdentityFile signs in with the agent.
    const agent = await credentialOf((await connectionNamed("e2e19-included")).credential_id);
    expect(agent.type).toBe("agent");
    expect(agent.username).toBe("inc19");

    await ensureConnectionRowsLayout();
    await (await browser.$(sel.connectionRowByName("e2e19-direct"))).waitForExist({
      timeout: 10_000,
    });
    await navigateTo("forwards");
    await (await browser.$(sel.forwardRowByName("e2e19-direct (-L 23619)"))).waitForExist({
      timeout: 10_000,
    });
  });

  it("creates nothing on a second import of the same file", async () => {
    const connectionsBefore = await connections();
    const credentialsBefore = await credentials();

    await openImportOf(configPath);
    await waitForItem("e2e19-left-out");
    expect((await browser.$$(sel.importItems)).length).toBe(1);
    await expectSkip("e2e19-acct-work", "already_imported", "Already in SSIX");
    await expectSkip("e2e19-acct-personal", "already_imported", "Already in SSIX");
    await expectSkip("e2e19-direct-alias", "already_imported", "e2e19-direct");
    await expectSkip("e2e19-direct", "already_imported", "Already in SSIX");
    await expectSkip("e2e19-direct (-L 23619)", "already_imported", "Already in SSIX");
    await expectSkip("e2e19-jumped", "already_imported", "Already in SSIX");
    await closeImport();

    expect((await connections()).length).toBe(connectionsBefore.length);
    expect((await credentials()).length).toBe(credentialsBefore.length);
  });

  it("never overwrites a connection whose name clashes", async () => {
    const existing = await connectionNamed("conn-19-existing");
    expect(existing.host).toBe("10.19.0.1");
    expect(existing.type).toBe("direct");
    expect((await credentialOf(existing.credential_id)).name).toBe("cred-19-pw");
  });

  it("connects with the imported key path", async () => {
    await navigateTo("connections");
    await connectToConnection("e2e19-direct");
    // Alpine ash prompt: `<host>:~$` (see spec 03 for context).
    await waitForTerminalContains("server-a:~$", 30_000);
    await navigateTo("connections");
  });

  it("connects with the agent when a host names no key", async () => {
    // The shell the last test opened puts the agent's key on server-a.
    await click(sel.navTerminals);
    await typeIntoTerminal(
      `umask 077; echo '${agentPublicKey()}' >> ~/.ssh/authorized_keys; echo ssix-19-$((40+2))\n`,
    );
    await waitForTerminalContains("ssix-19-42", 15_000);
    await closeAllTabs();

    const agentConfig = join(dir, "config-agent");
    writeFileSync(
      agentConfig,
      ["Host e2e19-agent", `  HostName ${sameServer}`, `  Port ${TARGETS.a.sshPort}`, `  User ${TARGETS.a.user}`, ""].join("\n"),
    );
    await openImportOf(agentConfig);
    await toggleOnIfUnticked("e2e19-agent");
    await confirmImport();
    await expectSkip("e2e19-agent", "already_imported", "Already in SSIX");
    await closeImport();
    const agent = await connectionNamed("e2e19-agent");
    expect((await credentialOf(agent.credential_id)).type).toBe("agent");

    await navigateTo("connections");
    await connectToConnection("e2e19-agent");
    // With every tab closed, this prompt can only be the agent session's.
    await waitForTerminalContains("server-a:~$", 30_000);
    await closeAllTabs();
    await navigateTo("connections");
  });

  it("starts the remote and dynamic forwards it imported", async () => {
    for (const name of ["e2e19-direct (-R 23620)", "e2e19-direct (-D 23621)"]) {
      await startForward(name);
      await stopForward(name);
    }
    await navigateTo("connections");
  });

  it("lets an unticked row leave its name and credential name to the others", async () => {
    const picks = join(dir, "picks");
    writeFileSync(
      picks,
      [
        "Host e2e19-prod e2e19-prod-alt",
        "  HostName 10.19.0.8",
        "  User pick19",
        "  IdentityFile /keys/e2e19-pick",
        "",
        "Host e2e19-key-a",
        "  HostName 10.19.0.9",
        "  User name19",
        "  IdentityFile /keys/a/id_e2e19name",
        "",
        "Host e2e19-key-b",
        "  HostName 10.19.0.10",
        "  User name19",
        "  IdentityFile /keys/b/id_e2e19name",
        "",
      ].join("\n"),
    );

    await openImportOf(picks);
    expect(await isTicked("e2e19-prod")).toBe(true);
    expect(await isTicked("e2e19-prod-alt")).toBe(false);
    await toggle("e2e19-prod");
    await toggle("e2e19-prod-alt");
    await toggle("e2e19-key-a");
    await confirmImport();
    await closeImport();

    const names = (await connections()).map((c) => c.name);
    expect(names).toContain("e2e19-prod-alt");
    expect(names).toContain("e2e19-key-b");
    expect(names).not.toContain("e2e19-prod");
    expect(names).not.toContain("e2e19-key-a");

    // /keys/a was left out, so /keys/b has the plain name and no number.
    const key = await credentialOf((await connectionNamed("e2e19-key-b")).credential_id);
    expect(key.name).toBe("name19@id_e2e19name");
    expect(key.private_key_path).toBe("/keys/b/id_e2e19name");
  });

  it("leaves a row that opens a port unticked until select all ticks it", async () => {
    const wide = join(dir, "wide");
    writeFileSync(
      wide,
      [
        "Host e2e19-wide",
        "  HostName 10.19.0.13",
        "  User wide19",
        "  LocalForward *:23622 server-c:22",
        "",
        "Host e2e19-runs",
        "  HostName 10.19.0.14",
        "  User wide19",
        "  ProxyCommand nc -w 1 %h %p",
        "",
      ].join("\n"),
    );

    await openImportOf(wide);
    expect(await isTicked("e2e19-wide")).toBe(true);
    for (const [name, why] of [
      ["e2e19-wide (-L 23622)", "no password"],
      ["e2e19-runs", "nc -w 1 %h %p"],
    ]) {
      expect(await isTicked(name)).toBe(false);
      const row = await textContentOf(await waitForItem(name));
      expect(row).toContain(why);
      expect(row).toContain("starts unticked");
    }

    await click(sel.importSelectAll);
    expect(await isTicked("e2e19-wide (-L 23622)")).toBe(true);
    expect(await isTicked("e2e19-runs")).toBe(true);
    // Every row ticked: the count above the list says so, and the button keeps its one word.
    const picked = (await textContentOf(await browser.$(sel.importPicked))).trim();
    const counted = picked.match(/^(\d+) of (\d+) ticked$/);
    expect(counted).not.toBeNull();
    expect(counted![1]).toBe(counted![2]);
    expect((await textContentOf(await browser.$(sel.importConfirm))).trim()).toBe("Import");
    await confirmImport();
    await closeImport();

    const forward = await connectionNamed("e2e19-wide (-L 23622)");
    expect(forward.bind_address).toBe("0.0.0.0");
    expect((await connectionNamed("e2e19-runs")).proxy_command).toBe("nc -w 1 %h %p");
  });

  it("holds back every row when part of the config was not applied", async () => {
    const partial = join(dir, "partial");
    writeFileSync(
      partial,
      [
        "Host e2e19-held-a",
        "  HostName 10.19.0.11",
        "  User held19",
        "",
        "Host e2e19-held-b",
        "  HostName 10.19.0.12",
        "  User held19",
        "",
        // ssh would go through a bastion for this host; the import cannot know.
        "Match host e2e19-held-a",
        "  ProxyJump e2e19-bastion",
        "",
      ].join("\n"),
    );

    await openImportOf(partial);
    for (const name of ["e2e19-held-a", "e2e19-held-b"]) {
      expect(await isTicked(name)).toBe(false);
      expect(await textContentOf(await waitForItem(name))).toContain("was not applied");
    }
    expect((await noticeTexts()).some((text) => text.includes("Match block skipped"))).toBe(true);
    expect(await (await browser.$(sel.importConfirm)).isEnabled()).toBe(false);

    // It stays the user's choice, row by row.
    await toggle("e2e19-held-b");
    await confirmImport();
    await closeImport();
    const names = (await connections()).map((c) => c.name);
    expect(names).toContain("e2e19-held-b");
    expect(names).not.toContain("e2e19-held-a");
  });

  it("refuses a path that is not a full one under its field", async () => {
    await openImportOf("config");
    const error = await browser.$(sel.importPathError);
    await error.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(error)).toContain("Enter an absolute path");
    expect(await (await browser.$(sel.importPath)).getAttribute("aria-invalid")).toBe("true");
    await closeImport();
  });

  it("reports a missing file and offers nothing to import", async () => {
    const missing = join(dir, "no-such-config");
    await openImportOf(missing);
    const banner = await browser.$(sel.importLoadError);
    await banner.waitForExist({ timeout: 10_000 });
    expect(await textContentOf(banner)).toContain("does not exist");
    expect(await (await browser.$(sel.importConfirm)).isEnabled()).toBe(false);
    await closeImport();
  });

  it("reports hostile lines instead of failing", async () => {
    const hostile = join(dir, "hostile");
    writeFileSync(
      hostile,
      [
        `Host e2e19-long\n  User ${"x".repeat(6000)}`,
        'Host e2e19-quote\n  User "unbalanced',
        `Host ${"y".repeat(5000)}\n  User lost`,
        `Include ${hostile}`,
        "Host e2e19-survivor\n  HostName 10.19.0.50\n  User ok19",
        "",
      ].join("\n"),
    );

    await openImportOf(hostile);
    await waitForItem("e2e19-survivor");
    expect((await browser.$$(sel.importItems)).length).toBe(1);
    // The Host line and the Include it could not read could change any host.
    expect(await isTicked("e2e19-survivor")).toBe(false);
    await expectSkip("e2e19-long", "invalid", "longer than 4096");
    await expectSkip("e2e19-quote", "invalid", "unbalanced quote");

    const texts = await noticeTexts();
    expect(texts.some((text) => text.includes("include itself"))).toBe(true);
    expect(texts.some((text) => text.includes("Host line ignored"))).toBe(true);
    await closeImport();
  });

  it("imports MobaXterm sessions with their folder, and skips what is not SSH", async () => {
    const moba = join(dir, "MobaXterm.ini");
    const ssh = (host: string, port: number, user: string, key = "") =>
      ` #109#0%${host}%${port}%${user}%%0%-1%%%%%0%0%0%${key}%%-1%0%0%0%%1080%%0%0%1#MobaFont%10%0%0%-1%15%236,236,236%30,30,30%180,180,192%0%-1%0%%xterm%-1%-1%_Std_Colors_0_%80%24%0%1%-1%<none>%%0%0%-1#0# #-1`;
    writeFileSync(
      moba,
      [
        "[Bookmarks]",
        "SubRep=",
        "ImgNum=42",
        `e2e19-moba-top=${ssh("10.19.1.1", 22, "moba19")}`,
        "e2e19-moba-rdp= #91#4%10.19.1.2%3389%Administrator%0%0%0%0%-1%0%0%-1#MobaFont#0# #-1",
        "",
        "[Bookmarks_1]",
        "SubRep=Prod\\EU",
        "ImgNum=41",
        `e2e19-moba-web=${ssh("10.19.1.3", 2222, "deploy19", "/keys/e2e19-moba")}`,
        "",
      ].join("\r\n"),
    );

    await openImportFrom("mobaxterm", moba);
    await waitForItem("e2e19-moba-top");
    await waitForItem("e2e19-moba-web");
    await expectSkip("e2e19-moba-rdp", "unsupported", "Not an SSH session");
    expect((await noticeTexts()).some((text) => text.includes("password"))).toBe(true);
    await confirmImport();
    await closeImport();

    const web = await connectionNamed("e2e19-moba-web");
    expect(web.host).toBe("10.19.1.3");
    expect(web.port).toBe(2222);
    expect(web.folder).toBe("Prod/EU");
    const key = await credentialOf(web.credential_id);
    expect(key.username).toBe("deploy19");
    expect(key.private_key_path).toBe("/keys/e2e19-moba");
    expect((await connections()).map((c) => c.name)).not.toContain("e2e19-moba-rdp");
  });

  it("imports an mRemoteNG password only when asked, and signs in with it", async () => {
    const file = join(dir, "confCons.xml");
    const iterations = 1000;
    // e2e19-agent already holds server-a as this user: another spelling of it.
    writeFileSync(
      file,
      [
        '<?xml version="1.0" encoding="utf-8"?>',
        `<mrng:Connections xmlns:mrng="http://mremoteng.org" Name="Connections" Export="false" EncryptionEngine="AES" BlockCipherMode="GCM" KdfIterations="${iterations}" FullFileEncryption="false" Protected="${mremotengEncrypt("ThisIsNotProtected", iterations)}" ConfVersion="2.6">`,
        `  <Node Name="e2e19-nrg-folder" Type="Container" Username="${TARGETS.a.user}" Protocol="SSH2">`,
        `    <Node Name="e2e19-nrg" Type="Connection" Hostname="${sameServer.toUpperCase()}" Port="${TARGETS.a.sshPort}" Password="${mremotengEncrypt(TARGETS.a.password, iterations)}" InheritUsername="true" InheritProtocol="true" />`,
        '    <Node Name="e2e19-nrg-vnc" Type="Connection" Hostname="10.19.2.2" Protocol="VNC" Port="5900" />',
        "  </Node>",
        "</mrng:Connections>",
      ].join("\n"),
    );

    await openImportFrom("mremoteng", file);
    await waitForItem("e2e19-nrg");
    await expectSkip("e2e19-nrg-vnc", "unsupported", "Not an SSH session");
    const passwords = await browser.$(sel.importPasswords);
    await passwords.waitForExist({ timeout: 10_000 });
    expect(await passwords.getAttribute("aria-checked")).toBe("false");
    await passwords.click();
    await browser.waitUntil(
      async () => (await textContentOf(await waitForItem("e2e19-nrg"))).includes("password from the file"),
      { timeout: 10_000, timeoutMsg: "the row never offered the password" },
    );
    await toggleOnIfUnticked("e2e19-nrg");
    await confirmImport();
    await closeImport();

    const imported = await connectionNamed("e2e19-nrg");
    expect(imported.folder).toBe("e2e19-nrg-folder");
    // The password is the connection's own, as one typed in its form: no shared credential.
    expect(imported.credential_id).toBeDefined();
    expect((await credentials()).some((c) => c.id === imported.credential_id)).toBe(false);

    await navigateTo("connections");
    await connectToConnection("e2e19-nrg");
    await waitForTerminalContains("server-a:~$", 30_000);
    await closeAllTabs();
    await navigateTo("connections");
  });

  it("reads a folder of Remmina files", async () => {
    const remmina = join(dir, "remmina");
    mkdirSync(remmina);
    writeFileSync(
      join(remmina, "1700000000000.remmina"),
      [
        "[remmina]",
        "name=e2e19-remmina",
        "protocol=SSH",
        "server=10.19.3.1:2022",
        "username=rem19",
        "group=Lab",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(remmina, "1700000000001.remmina"),
      ["[remmina]", "name=e2e19-remmina-rdp", "protocol=RDP", "server=10.19.3.2", ""].join("\n"),
    );
    // The same name in another group: named after its group, not skipped.
    writeFileSync(
      join(remmina, "1700000000002.remmina"),
      ["[remmina]", "name=e2e19-remmina", "protocol=SSH", "server=10.19.3.3", "username=rem19", "group=Staging", ""].join("\n"),
    );

    await openImportFrom("remmina", remmina);
    await waitForItem("e2e19-remmina");
    await expectSkip("e2e19-remmina-rdp", "unsupported", "Not an SSH session");
    await waitForItem("e2e19-remmina (Staging)");
    await confirmImport();
    await closeImport();

    const imported = await connectionNamed("e2e19-remmina");
    expect(imported.host).toBe("10.19.3.1");
    expect(imported.port).toBe(2022);
    expect(imported.folder).toBe("Lab");
    expect((await credentialOf(imported.credential_id)).username).toBe("rem19");
    const staging = await connectionNamed("e2e19-remmina (Staging)");
    expect(staging.host).toBe("10.19.3.3");
    expect(staging.folder).toBe("Staging");
  });
});
