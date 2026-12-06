/**
 * Check that a release tag names the version the repository already carries,
 * so the app reports in Settings › About the version it was released as, in a
 * dev build too. The release workflow runs this on a fresh checkout of the tag
 * and stops when they differ: bump the version files, then tag.
 *
 *   RELEASE_TAG=v1.2.0 node scripts/release-version.mjs
 *
 * Only plain numbers: rpm refuses a `-`, and the `+` it does accept sorts above
 * the final version, so `1.0.2+rc.1` would never upgrade to `1.0.2`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// From the repository root, where the workflow and the tests run it.
const read = (path) => readFileSync(path, "utf8");

export function packageVersion(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? "");
  if (!match) throw new Error(`"${tag}" is not a release tag like v1.0.1`);
  return match[1];
}

/** The package's own version, the first one in the manifest. */
export function cargoVersion(manifest) {
  return /^version = "(.*)"\r?$/m.exec(manifest)?.[1];
}

/** Every place the app's version is written, by file. */
export function fileVersions() {
  const lock = JSON.parse(read("package-lock.json"));
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "package-lock.json": lock.version,
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
    "src-tauri/Cargo.toml": cargoVersion(read("src-tauri/Cargo.toml")),
    "src-tauri/Cargo.lock": /\nname = "ssix"\r?\nversion = "(.*)"/.exec(read("src-tauri/Cargo.lock"))?.[1],
  };
}

/** The files that do not say `version`, as lines for the error. */
export function mismatches(version, versions = fileVersions()) {
  return Object.entries(versions)
    .filter(([, found]) => found !== version)
    .map(([file, found]) => `${file} says ${found ?? "nothing"}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = packageVersion(process.env.RELEASE_TAG);
  const wrong = mismatches(version);
  if (wrong.length > 0) {
    console.error(`The tag is ${version}, but ${wrong.join(", ")}. Bump the version files, then tag again.`);
    process.exit(1);
  }
  console.log(`Building version ${version}`);
}
