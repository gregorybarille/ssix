import { describe, expect, it } from "vitest";
import {
  gridLayout,
  layoutOf,
  paneIds,
  paneToward,
  removePane,
  renamePane,
  splitPane,
  type PaneLayout,
} from "@/lib/paneLayout";

const pane = (sessionId: string): PaneLayout => ({ kind: "pane", sessionId });
const row = (...children: PaneLayout[]): PaneLayout => ({ kind: "split", direction: "horizontal", children });
const column = (...children: PaneLayout[]): PaneLayout => ({ kind: "split", direction: "vertical", children });

describe("layoutOf", () => {
  it("is one pane, or one row of the tab's panes, when the tab has no layout", () => {
    expect(layoutOf({ panes: [{ sessionId: "a" }] })).toEqual(pane("a"));
    expect(layoutOf({ panes: [{ sessionId: "a" }, { sessionId: "b" }] })).toEqual(row(pane("a"), pane("b")));
  });

  it("is the tab's own when it has one", () => {
    const layout = column(pane("a"), pane("b"));
    expect(layoutOf({ layout, panes: [{ sessionId: "a" }, { sessionId: "b" }] })).toBe(layout);
  });
});

describe("splitPane", () => {
  it("splits a pane in two, the new one after it", () => {
    expect(splitPane(pane("a"), "a", "b", "horizontal")).toEqual(row(pane("a"), pane("b")));
  });

  it("joins a split of the same direction rather than nesting", () => {
    expect(splitPane(row(pane("a"), pane("b")), "a", "c", "horizontal")).toEqual(
      row(pane("a"), pane("c"), pane("b")),
    );
  });

  it("nests a split of the other direction in place of the pane", () => {
    expect(splitPane(row(pane("a"), pane("b")), "b", "c", "vertical")).toEqual(
      row(pane("a"), column(pane("b"), pane("c"))),
    );
  });

  it("leaves the layout as it was for a pane it does not hold", () => {
    const layout = row(pane("a"), pane("b"));
    expect(splitPane(layout, "zz", "c", "vertical")).toEqual(layout);
  });
});

describe("removePane", () => {
  it("is null without the last pane", () => {
    expect(removePane(pane("a"), "a")).toBeNull();
  });

  it("folds a split left with one pane into that pane", () => {
    expect(removePane(row(pane("a"), pane("b")), "a")).toEqual(pane("b"));
  });

  it("folds a nested split into its parent when they go the same way", () => {
    // a | (b / (c | d)): closing b leaves c | d, which joins the row.
    const layout = row(pane("a"), column(pane("b"), row(pane("c"), pane("d"))));
    expect(removePane(layout, "b")).toEqual(row(pane("a"), pane("c"), pane("d")));
  });

  it("keeps the rest in reading order", () => {
    const layout = row(pane("a"), column(pane("b"), pane("c")), pane("d"));
    expect(paneIds(removePane(layout, "c")!)).toEqual(["a", "b", "d"]);
  });
});

it("renames a pane for a retry's new session", () => {
  expect(renamePane(row(pane("a"), column(pane("b"), pane("c"))), "c", "c2")).toEqual(
    row(pane("a"), column(pane("b"), pane("c2"))),
  );
});

describe("paneToward", () => {
  // a | b over a wide c:  a(0-50, 0-50) b(50-100, 0-50) c(0-100, 50-100)
  const boxes = new Map([
    ["a", { left: 0, top: 0, right: 50, bottom: 50 }],
    ["b", { left: 50, top: 0, right: 100, bottom: 50 }],
    ["c", { left: 0, top: 50, right: 100, bottom: 100 }],
  ]);

  it.each([
    ["a", "right", "b"],
    ["b", "left", "a"],
    ["a", "down", "c"],
    ["b", "down", "c"],
    ["c", "up", "a"],
  ] as const)("from %s %s is %s", (from, direction, expected) => {
    expect(paneToward(boxes, from, direction)).toBe(expected);
  });

  it.each([
    ["a", "left"],
    ["a", "up"],
    ["c", "down"],
    ["c", "right"],
  ] as const)("from %s %s is nothing", (from, direction) => {
    expect(paneToward(boxes, from, direction)).toBeUndefined();
  });
});

describe("gridLayout", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
  const leaf = (id: string) => ({ kind: "pane", sessionId: id });
  const row = (...xs: string[]) => ({ kind: "split", direction: "horizontal", children: xs.map(leaf) });

  it("is one row up to three, then two rows, the first the longer", () => {
    expect(gridLayout(ids(1))).toEqual(leaf("s0"));
    expect(gridLayout(ids(3))).toEqual(row("s0", "s1", "s2"));
    expect(gridLayout(ids(4))).toEqual({ kind: "split", direction: "vertical", children: [row("s0", "s1"), row("s2", "s3")] });
    expect(gridLayout(ids(5))).toEqual({
      kind: "split",
      direction: "vertical",
      children: [row("s0", "s1", "s2"), row("s3", "s4")],
    });
    expect(gridLayout(ids(8)).kind).toBe("split");
  });
});
