import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startTheme } from "@/lib/startTheme";

const script = readFileSync(resolve("public/start-theme.js"), "utf8");

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.documentElement.className = "";
});

it.each([
  ["/", "dark"],
  ["/index.html?theme=light", "light"],
  ["/index.html?theme=anything", "dark"],
])("starts in the theme of the window's address: %s", (address, theme) => {
  window.history.replaceState(null, "", address);
  new Function(script)();
  expect(document.documentElement).toHaveClass(theme);
  expect(startTheme()).toBe(theme);
});

it("runs before the app's own script, which comes after the first paint", () => {
  const page = readFileSync(resolve("index.html"), "utf8");
  const tag = page.indexOf('<script src="/start-theme.js"></script>');
  expect(tag).toBeGreaterThan(0);
  expect(tag).toBeLessThan(page.indexOf('type="module"'));
});
