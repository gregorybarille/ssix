/**
 * Splits the E2E specs into groups of about the same length, one per CI job
 * (`.github/workflows/e2e.yml` runs them side by side). Each job has its own
 * app, data folder and SSH servers, so a spec never depends on another having
 * run first: every spec makes the connections and credentials it uses.
 *
 *   node e2e/shard.ts 2 4   →   --spec e2e/specs/… --spec e2e/specs/…
 *
 * Every spec under `e2e/specs/` lands in exactly one group, so a new spec runs
 * without anyone editing this file; give it a time below once CI has shown
 * it, to keep the groups even. Within a group, specs run in their usual order.
 */
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Seconds each spec takes in CI (the spec reporter's "passing (…)"). */
export const SPEC_SECONDS: Readonly<Record<string, number>> = {
  "01-credentials-crud.spec.ts": 9,
  "02-connections-crud.spec.ts": 59,
  "03-direct-session.spec.ts": 88,
  "04-jump-host.spec.ts": 8,
  "05-port-forward.spec.ts": 6,
  "06-scp.spec.ts": 23,
  "07-keygen-install.spec.ts": 15,
  "08-git-sync.spec.ts": 25,
  "09-tag-groups.spec.ts": 21,
  "10-host-key.spec.ts": 17,
  "11-backups.spec.ts": 5,
  "12-scripts.spec.ts": 60,
  "13-load-errors.spec.ts": 4,
  "14-auth.spec.ts": 150,
  "15-resilience.spec.ts": 188,
  "16-forwards.spec.ts": 100,
  "17-sftp.spec.ts": 103,
  "18-snippets.spec.ts": 66,
  "19-import.spec.ts": 45,
  "20-terminal-ux.spec.ts": 325,
  "21-folders.spec.ts": 40,
  "22-sidebar.spec.ts": 31,
  "23-about.spec.ts": 3,
  "24-secrets.spec.ts": 10,
  "25-highlight.spec.ts": 16,
  "26-broadcast.spec.ts": 28,
  "27-shell-integration.spec.ts": 50,
  "28-transfer-resume.spec.ts": 50,
  "29-windows.spec.ts": 40,
  "30-connection-transfer.spec.ts": 8,
  "31-bulk-edit.spec.ts": 19,
  "32-bulk-create.spec.ts": 8,
  "33-menus-sweep.spec.ts": 60,
};

/** What a spec with no time above is counted as. */
const UNKNOWN_SECONDS = 30;

/**
 * The specs of group `index` (1-based) of `total`: the longest spec goes to
 * the group with the least so far, then the next longest, and so on. The same
 * files always give the same groups.
 */
export function specsOfShard(files: readonly string[], index: number, total: number): string[] {
  if (!Number.isInteger(total) || total < 1) throw new Error(`Bad shard count: ${total}`);
  if (!Number.isInteger(index) || index < 1 || index > total) {
    throw new Error(`Bad shard index: ${index} of ${total}`);
  }
  const seconds = (file: string) => SPEC_SECONDS[file] ?? UNKNOWN_SECONDS;
  const longestFirst = [...files].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b));
  const groups = Array.from({ length: total }, () => ({ seconds: 0, files: [] as string[] }));
  for (const file of longestFirst) {
    const lightest = groups.reduce((best, group) => (group.seconds < best.seconds ? group : best));
    lightest.files.push(file);
    lightest.seconds += seconds(file);
  }
  return groups[index - 1].files.sort((a, b) => a.localeCompare(b));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [index, total] = process.argv.slice(2).map(Number);
  const dir = join(dirname(fileURLToPath(import.meta.url)), "specs");
  const files = readdirSync(dir).filter((file) => file.endsWith(".spec.ts"));
  const mine = specsOfShard(files, index, total);
  if (mine.length === 0) throw new Error(`Shard ${index} of ${total} has no spec`);
  console.log(mine.map((file) => `--spec e2e/specs/${file}`).join(" "));
}
