// A remote and a repository to try Git Sync with, on this machine only:
//   npm run git-demo               make both, or start them again from nothing
//   npm run git-demo -- incoming   a commit pushed from "another computer"
//   npm run git-demo -- conflict   the first connection's host changed there
//   npm run git-demo -- diverge    a commit on each side, for Sync to combine
//   npm run git-demo -- edit       an uncommitted edit a sync would lose
// Everything is in ~/.ssix-dev/git-demo; SSIX's own data is never touched.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(os.homedir(), ".ssix-dev", "git-demo");
const remote = path.join(root, "remote.git");
const repo = path.join(root, "repo");
const laptop = path.join(root, "other-computer");
const SNAPSHOT = path.join(".ssix-sync", "data.json");

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Other computer", "-c", "user.email=other@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });

function setup() {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", laptop);
  git(laptop, "remote", "add", "origin", remote);
  fs.writeFileSync(path.join(laptop, "README.md"), "# Git Sync demo\n");
  git(laptop, "add", "README.md");
  git(laptop, "commit", "-q", "-m", "Start");
  git(laptop, "push", "-q", "-u", "origin", "main");
  git(root, "clone", "-q", remote, repo);
  console.log(`Ready. In SSIX, Settings > Git Sync > Repository folder:\n\n  ${repo}\n`);
  console.log("Then change a connection to have something to commit, or run: npm run git-demo -- incoming");
}

function conflict() {
  git(laptop, "pull", "-q", "--ff-only");
  const file = path.join(laptop, SNAPSHOT);
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { connections: [] };
  const connection = data.connections.find((c) => "host" in c);
  if (!connection) throw new Error("Sync once in SSIX first, with a connection: there is nothing to change yet.");
  connection.host = `changed-there-${Date.now() % 1000}.example`;
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  git(laptop, "commit", "-q", "-a", "-m", `Change ${connection.name}`);
  git(laptop, "push", "-q");
  console.log(`Changed the host of "${connection.name}" there. Change it in SSIX too, then Sync.`);
}

function diverge() {
  fs.appendFileSync(path.join(repo, "notes.txt"), "a commit that was not pushed\n");
  git(repo, "add", "notes.txt");
  git(repo, "commit", "-q", "-m", "A commit of this computer");
  incoming();
}

function incoming() {
  git(laptop, "pull", "-q", "--ff-only");
  const file = path.join(laptop, SNAPSHOT);
  const name = `from-other-computer-${git(laptop, "rev-list", "--count", "HEAD").toString().trim()}`;
  if (fs.existsSync(file)) {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.connections.push({ type: "direct", host: "localhost", port: 22, credential_id: null, ...data.connections[0], id: name, name });
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  } else {
    // Nothing synced yet: a commit to pull all the same.
    fs.appendFileSync(path.join(laptop, "README.md"), `${name}\n`);
  }
  git(laptop, "commit", "-q", "-a", "-m", `Add ${name}`);
  git(laptop, "push", "-q");
  console.log(`Pushed "Add ${name}". SSIX shows it once it fetches: Sync, or "Pull when SSIX starts" and a restart.`);
}

function edit() {
  const file = path.join(repo, SNAPSHOT);
  if (!fs.existsSync(file)) throw new Error("Sync once in SSIX first: there is no snapshot to edit yet.");
  fs.appendFileSync(file, "\n");
  console.log("Edited the snapshot by hand. Sync asks before it loses the edit.");
}

const command = process.argv[2] ?? "setup";
const run = { setup, incoming, conflict, diverge, edit }[command];
try {
  if (!run) throw new Error(`Unknown: ${command}. Use setup, incoming, conflict, diverge or edit.`);
  if (run !== setup && !fs.existsSync(repo)) throw new Error("Run `npm run git-demo` first.");
  run();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
