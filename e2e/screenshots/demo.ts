/**
 * The demo data and the steps both picture runs share: `capture.spec.ts` (the
 * documentation screenshots) and `gallery.spec.ts` (every view, both themes).
 *
 * The demo connections point at example hosts and are only listed; the
 * terminal and Files pictures use a live connection to server-a.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  fill,
  navigateTo,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

export const LIVE = "lab-server";
export const LIVE_CREDENTIAL = "Lab password";
const PROMPT = "server-a:~$";
const LOCAL_DEMO = "/tmp/ssix-demo/site";
const REMOTE_DEMO =
  "mkdir -p ~/app/releases ~/app/logs ~/app/config && cd ~/app && " +
  "printf 'server {\\n  listen 80;\\n}\\n' > config/nginx.conf && " +
  "head -c 48000 /dev/urandom > logs/access.log && echo v2.0.0 > VERSION && " +
  "head -c 2400000 /dev/urandom > releases/site-2.0.0.tar.gz && cd ~";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KEY = id(1);
const AGENT = id(2);

/** Example hosts, written straight into data.json: nothing connects to them. */
function seedDemoData(): void {
  const file = join(process.env.SSIX_DATA_DIR!, "data.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.credentials.push(
    { id: KEY, name: "Deploy key", username: "deploy", type: "ssh_key", private_key_path: "~/.ssh/deploy_ed25519", is_private: false },
    { id: AGENT, name: "SSH agent", username: "ops", type: "agent", is_private: false },
  );
  const direct = (n: number, name: string, host: string, extra: object) => ({
    id: id(n), name, host, port: 22, credential_id: KEY, type: "direct", verbosity: 0, agent_forwarding: false, ...extra,
  });
  data.connections.push(
    direct(10, "web-01", "web-01.example.com", { tags: ["web"], color: "green", folder: "Production" }),
    direct(11, "web-02", "web-02.example.com", { tags: ["web"], color: "green", folder: "Production" }),
    {
      ...direct(12, "db-primary", "10.0.4.12", { tags: ["db"], color: "red", folder: "Production" }),
      type: "jump_shell",
      gateway_host: "bastion.example.com",
      gateway_port: 22,
      gateway_credential_id: KEY,
      destination_host: "10.0.4.12",
      destination_port: 22,
    },
    direct(13, "api-us", "api.us.example.com", { tags: ["api"], credential_id: AGENT, folder: "Production" }),
    direct(14, "staging", "staging.example.com", { tags: ["web"], color: "yellow", folder: "Staging" }),
    {
      ...direct(15, "Postgres tunnel", "127.0.0.1", { folder: "Production" }),
      type: "port_forward",
      gateway_host: "bastion.example.com",
      gateway_port: 22,
      gateway_credential_id: KEY,
      local_port: 5432,
      destination_host: "10.0.4.12",
      destination_port: 5432,
    },
  );
  data.snippets = [
    { id: id(20), name: "Disk usage", command: "df -h", tags: ["ops"] },
    { id: id(21), name: "Tail a service log", command: "journalctl -fu {{service}}", tags: ["ops"] },
    { id: id(22), name: "Restart nginx", command: "sudo systemctl restart nginx", tags: ["web"] },
  ];
  writeFileSync(file, JSON.stringify(data, null, 2));
}

/** The local folder the Files picture shows, the servers and the app, at the pictures' size. */
export async function prepareDemo(): Promise<void> {
  for (const dir of ["assets", "pages"]) mkdirSync(join(LOCAL_DEMO, dir), { recursive: true });
  writeFileSync(join(LOCAL_DEMO, "index.html"), "<!doctype html>\n<h1>Hello</h1>\n".repeat(40));
  writeFileSync(join(LOCAL_DEMO, "styles.css"), "body { margin: 0 }\n".repeat(200));
  writeFileSync(join(LOCAL_DEMO, "README.md"), "# Site\n");
  writeFileSync(join(LOCAL_DEMO, "deploy.sh"), "#!/bin/sh\nrsync -a . web-01:/srv/site\n");
  await waitForServers();
  await waitForAppReady();
  await browser.setWindowSize(1200, 760);
}

/** The live connection, made from the forms, and the example ones, then the app read again. */
export async function addDemoData(): Promise<void> {
  await createPasswordCredential({ name: LIVE_CREDENTIAL, username: TARGETS.a.user, password: TARGETS.a.password });
  await createDirectConnection({
    name: LIVE,
    host: TARGETS.a.host,
    port: TARGETS.a.sshPort,
    credentialName: LIVE_CREDENTIAL,
    tags: ["lab"],
  });
  seedDemoData();
  await browser.refresh();
  await waitForAppReady();
}

/** Save a picture of the window at `file` (a full path ending in `.png`). */
export async function shoot(file: string): Promise<void> {
  // Let fonts, layout and the terminal's canvas settle.
  await browser.pause(800);
  // The driver waits for a frame, and can wait for ever on a page with nothing moving:
  // a pixel that turns, in the page's own color, keeps them coming.
  await browser.execute(() => {
    const pixel = document.body.appendChild(document.createElement("div"));
    pixel.id = "keep-painting";
    pixel.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;background:var(--background)";
    const turn = (angle: number) => {
      pixel.style.transform = `rotate(${angle}deg)`;
      if (pixel.isConnected) requestAnimationFrame(() => turn(angle + 90));
    };
    turn(0);
  });
  await browser.saveScreenshot(file);
  await browser.execute(() => document.getElementById("keep-painting")?.remove());
}

export async function press(text: string): Promise<void> {
  for (const key of text) await browser.keys([key]);
}

/** A terminal on the live connection, with a tidy folder for the Files picture made from it. */
export async function openDemoTerminal(): Promise<void> {
  await connectToConnection(LIVE);
  await waitForTerminalContains(PROMPT);
  await (await browser.$(sel.terminalContainer)).click();
  await press(`${REMOTE_DEMO}\n`);
  await press("clear; uname -sr; uptime; echo; ls -la --color=always /etc | head -16\n");
}

/** A second pane on the live connection, right of the first. */
export async function splitDemoTerminal(): Promise<void> {
  await click(sel.terminalNewMenu);
  await click(sel.terminalNewSplitRight);
  await click(sel.connectPickerOption(LIVE));
  await browser.waitUntil(async () => (await browser.$$(sel.terminalContainer).length) === 2, { timeout: 30_000 });
  await browser.pause(1500);
  await press("clear; df -h / /tmp; echo; free -m\n");
}

/** The Files view on the live connection: this computer's demo folder beside the server's. */
export async function openDemoFiles(): Promise<void> {
  await navigateTo("connections");
  await click(`${sel.connectionRowByName(LIVE)} ${sel.connectionBrowse}`);
  await (await browser.$(sel.filesPane("remote"))).waitForExist({ timeout: 15_000 });
  // Hidden until asked for; a second run finds it shown.
  if (await (await browser.$(sel.filesShowLocal)).isExisting()) await click(sel.filesShowLocal);
  await fill(sel.filesPath("local"), LOCAL_DEMO);
  await browser.keys(["Enter"]);
  await fill(sel.filesPath("remote"), `/home/${TARGETS.a.user}/app`);
  await browser.keys(["Enter"]);
  await (await browser.$(sel.fileRow("remote", "releases"))).waitForExist({ timeout: 10_000 });
  await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
}
