/**
 * The screenshots in docs/screenshots and the README, taken from the real app
 * with demo data. Not part of the E2E suite (outside `specs/`): run it with
 * `npm run screenshots` before a release, then look at the pictures.
 *
 * The demo connections point at example hosts and are only listed; the
 * terminal and Files pictures use a live connection to server-a.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { waitForAppReady } from "../helpers/app.js";
import { TARGETS, waitForServers } from "../helpers/docker.js";
import {
  click,
  connectToConnection,
  createDirectConnection,
  createPasswordCredential,
  ensureConnectionRowsLayout,
  fill,
  navigateTo,
  openConnectionEditor,
  waitForTerminalContains,
} from "../helpers/flows.js";
import { sel } from "../helpers/selectors.js";

const OUT = resolve(__dirname, "../../docs/screenshots");
const LIVE = "lab-server";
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

async function shoot(name: string): Promise<void> {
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
  await browser.saveScreenshot(join(OUT, `${name}.png`));
  await browser.execute(() => document.getElementById("keep-painting")?.remove());
}

async function press(text: string): Promise<void> {
  for (const key of text) await browser.keys([key]);
}

describe("Screenshots", () => {
  before(async () => {
    mkdirSync(OUT, { recursive: true });
    for (const dir of ["assets", "pages"]) mkdirSync(join(LOCAL_DEMO, dir), { recursive: true });
    writeFileSync(join(LOCAL_DEMO, "index.html"), "<!doctype html>\n<h1>Hello</h1>\n".repeat(40));
    writeFileSync(join(LOCAL_DEMO, "styles.css"), "body { margin: 0 }\n".repeat(200));
    writeFileSync(join(LOCAL_DEMO, "README.md"), "# Site\n");
    writeFileSync(join(LOCAL_DEMO, "deploy.sh"), "#!/bin/sh\nrsync -a . web-01:/srv/site\n");
    await waitForServers();
    await waitForAppReady();
    await browser.setWindowSize(1200, 760);
    await createPasswordCredential({ name: "Lab password", username: TARGETS.a.user, password: TARGETS.a.password });
    await createDirectConnection({
      name: LIVE,
      host: TARGETS.a.host,
      port: TARGETS.a.sshPort,
      credentialName: "Lab password",
      tags: ["lab"],
    });
    seedDemoData();
    await browser.refresh();
    await waitForAppReady();
  });

  it("connections", async () => {
    await navigateTo("connections");
    await ensureConnectionRowsLayout();
    await (await browser.$(sel.connectionRowByName("web-01"))).waitForExist({ timeout: 10_000 });
    await shoot("connections");
  });

  it("connection form", async () => {
    await openConnectionEditor("db-primary");
    await shoot("connection-form");
    await browser.keys(["Escape"]);
    await (await browser.$(sel.connectionForm)).waitForExist({ reverse: true, timeout: 10_000 });
  });

  it("terminal", async () => {
    await connectToConnection(LIVE);
    await waitForTerminalContains(PROMPT);
    await (await browser.$(sel.terminalContainer)).click();
    // A tidy folder for the Files picture, made from here.
    await press(`${REMOTE_DEMO}\n`);
    await press("clear; uname -sr; uptime; echo; ls -la --color=always /etc | head -16\n");
    await click(sel.terminalNewMenu);
    await click(sel.terminalNewSplitRight);
    await click(sel.connectPickerOption(LIVE));
    await browser.waitUntil(async () => (await browser.$$(sel.terminalContainer).length) === 2, { timeout: 30_000 });
    await browser.pause(1500);
    await press("clear; df -h / /tmp; echo; free -m\n");
    await shoot("terminal");
  });

  it("files", async () => {
    await navigateTo("connections");
    await click(`${sel.connectionRowByName(LIVE)} ${sel.connectionBrowse}`);
    await (await browser.$(sel.filesPane("remote"))).waitForExist({ timeout: 15_000 });
    await click(sel.filesShowLocal);
    await fill(sel.filesPath("local"), LOCAL_DEMO);
    await browser.keys(["Enter"]);
    await fill(sel.filesPath("remote"), "/home/usera/app");
    await browser.keys(["Enter"]);
    await (await browser.$('[data-testid="files-pane-remote"] [data-name="releases"]')).waitForExist({ timeout: 10_000 });
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await shoot("files");
  });
});
