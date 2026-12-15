import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC_SECONDS, specsOfShard } from "../../e2e/shard";

const SPECS = readdirSync(resolve(__dirname, "../../e2e/specs")).filter((file) => file.endsWith(".spec.ts"));
/** As many as `.github/workflows/e2e.yml` runs. */
const SHARDS = 4;

describe("E2E shards", () => {
  const groups = Array.from({ length: SHARDS }, (_, i) => specsOfShard(SPECS, i + 1, SHARDS));

  it("run every spec, once", () => {
    expect(groups.flat().sort()).toEqual([...SPECS].sort());
  });

  it("each run its specs in their usual order, and none is empty", () => {
    for (const group of groups) {
      expect(group.length).toBeGreaterThan(0);
      expect(group).toEqual([...group].sort());
    }
  });

  it("are about as long as one another", () => {
    const lengths = groups.map((group) => group.reduce((sum, file) => sum + (SPEC_SECONDS[file] ?? 30), 0));
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(60);
  });

  it("give a new spec a group without a time for it", () => {
    const withNew = [...SPECS, "99-new.spec.ts"];
    const all = Array.from({ length: SHARDS }, (_, i) => specsOfShard(withNew, i + 1, SHARDS)).flat();
    expect(all).toContain("99-new.spec.ts");
  });

  it("time only specs that exist", () => {
    for (const file of Object.keys(SPEC_SECONDS)) expect(SPECS, file).toContain(file);
  });

  it("refuse a shard that is not there", () => {
    expect(() => specsOfShard(SPECS, 0, SHARDS)).toThrow();
    expect(() => specsOfShard(SPECS, SHARDS + 1, SHARDS)).toThrow();
  });
});
