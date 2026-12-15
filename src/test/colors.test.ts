import { describe, expect, it } from "vitest";
import { colorCss, connectionColorName, tagColorName, withTagColor } from "@/lib/colors";
import type { TagColor } from "@/types";

const colors: TagColor[] = [
  { tag: "prod", color: "red" },
  { tag: "db", color: "teal" },
];

describe("tag colours", () => {
  it("a connection's own colour wins over its tags'", () => {
    expect(connectionColorName({ color: "blue", tags: ["prod"] }, colors)).toBe("blue");
  });

  it("with none of its own, the first coloured tag in its order, ignoring case", () => {
    expect(connectionColorName({ tags: ["web", "DB", "prod"] }, colors)).toBe("teal");
    expect(connectionColorName({ tags: ["web"] }, colors)).toBeUndefined();
    expect(connectionColorName({ tags: ["prod"] }, undefined)).toBeUndefined();
    expect(connectionColorName(undefined, colors)).toBeUndefined();
  });

  it("a tag colour SSIX cannot show is passed over for the next tag's", () => {
    const odd: TagColor[] = [{ tag: "api", color: "purple" }, ...colors];
    expect(connectionColorName({ tags: ["api", "db"] }, odd)).toBe("teal");
  });

  it("setting a tag's colour replaces it whatever the spelling, and keeps the first spelling", () => {
    expect(tagColorName("PROD", colors)).toBe("red");
    expect(withTagColor(colors, "Prod", "green")).toEqual([
      { tag: "db", color: "teal" },
      { tag: "prod", color: "green" },
    ]);
    expect(withTagColor(colors, "PROD", null)).toEqual([{ tag: "db", color: "teal" }]);
    expect(withTagColor(undefined, "web", "lime")).toEqual([{ tag: "web", color: "lime" }]);
  });
});

describe("colorCss", () => {
  it("names the theme's value of a color, so it follows the theme on screen", () => {
    expect(colorCss("teal")).toBe("hsl(var(--oc-teal))");
  });

  it("gives nothing for no color, or one SSIX cannot show", () => {
    expect(colorCss(undefined)).toBeUndefined();
    expect(colorCss(null)).toBeUndefined();
    expect(colorCss("purple")).toBeUndefined();
  });
});
