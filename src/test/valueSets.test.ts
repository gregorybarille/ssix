import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The values a setting may hold are written twice in Rust: as the constants
 * the backend checks (`models.rs`), and as the TypeScript type of the field
 * (`ts(type = "…")`), which the bindings show. This keeps the two the same.
 */
const read = (rel: string) => readFileSync(resolve(__dirname, "../..", rel), "utf8");
const models = read("src-tauri/src/models.rs");

/** `pub const NAME: [&str; N] = ["a", "b"];` as `"a" | "b"`. */
function checked(name: string): string {
  const list = new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\];`).exec(models);
  if (!list) throw new Error(`${name} is not a list of strings in models.rs`);
  return [...list[1].matchAll(/"([^"]*)"/g)].map((m) => `"${m[1]}"`).join(" | ");
}

describe("the TypeScript value sets", () => {
  it.each([
    ["AppSettings", "connection_layout", "CONNECTION_LAYOUTS"],
    ["AppSettings", "credential_layout", "LIST_LAYOUTS"],
    ["AppSettings", "tunnel_layout", "LIST_LAYOUTS"],
    ["AppSettings", "snippet_layout", "LIST_LAYOUTS"],
    ["AppSettings", "item_size", "ITEM_SIZES"],
    ["AppSettings", "default_open_mode", "OPEN_MODES"],
    ["AppSettings", "files_sort", "FILES_SORTS"],
    ["HighlightRule", "color", "HIGHLIGHT_COLORS"],
  ])("%s.%s is what %s allows", (type, field, constant) => {
    const values = checked(constant);
    expect(values).toContain(" | ");
    expect(read(`src/types/generated/${type}.ts`)).toContain(`${field}: ${values}, `);
  });
});
