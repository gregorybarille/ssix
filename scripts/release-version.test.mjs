import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cargoVersion, fileVersions, mismatches, packageVersion } from "./release-version.mjs";

describe("release version", () => {
  it("takes the number from the tag", () => {
    expect(packageVersion("v1.0.1")).toBe("1.0.1");
  });

  it("refuses what is not a release tag, rather than building a wrong version", () => {
    for (const tag of [undefined, "", "1.0.0", "v1.0", "main", "v1.0.0-", "v1.0.0-beta.19"]) {
      expect(() => packageVersion(tag)).toThrow("is not a release tag");
    }
  });

  it("reads the package's own version from the manifest, not a dependency's", () => {
    expect(cargoVersion('[package]\nname = "ssix"\nversion = "1.2.3"\r\n\n[dependencies]\nversion = "9"')).toBe(
      "1.2.3",
    );
  });

  it("names every file a tag does not match", () => {
    expect(mismatches("1.2.0", { "a.json": "1.2.0", "b.toml": "1.1.0", "c.lock": undefined })).toEqual([
      "b.toml says 1.1.0",
      "c.lock says nothing",
    ]);
  });

  // What Settings › About shows comes from these files: they must agree, and
  // with the last release in the changelog, until the next one is tagged.
  it("finds one version in every file, the last released one or newer", () => {
    const versions = Object.values(fileVersions());
    expect(new Set(versions).size, JSON.stringify(fileVersions())).toBe(1);
    const released = /^## \[(\d+\.\d+\.\d+)\]/m.exec(readFileSync("CHANGELOG.md", "utf8"))?.[1];
    expect(released).toBeDefined();
    const [file, last] = [versions[0], released].map((v) => v.split(".").map(Number));
    const compare = file[0] - last[0] || file[1] - last[1] || file[2] - last[2];
    expect(compare, `files say ${versions[0]}, CHANGELOG last released ${released}`).toBeGreaterThanOrEqual(0);
  });
});
