/**
 * Where a tab's panes are: a tree of splits whose leaves are session ids. See
 * "L2a" in docs/windows.md. The tab's flat `panes` list stays what the rest of
 * the app reads; this only places them.
 */

/** `horizontal` lays its children side by side, `vertical` one above the other. */
export type SplitDirection = "horizontal" | "vertical";

export type PaneLayout =
  | { kind: "pane"; sessionId: string }
  | { kind: "split"; direction: SplitDirection; children: PaneLayout[] };

/** shortcut: a pane's minimum shrinks below 15% of its split past 6 in a row; raise it if 8 is too few. */
export const MAX_PANES = 8;

const leaf = (sessionId: string): PaneLayout => ({ kind: "pane", sessionId });

/** A tab's layout: its own, or one row of its panes when it has none. */
export function layoutOf(tab: { layout?: PaneLayout; panes: { sessionId: string }[] }): PaneLayout {
  if (tab.layout) return tab.layout;
  if (tab.panes.length === 1) return leaf(tab.panes[0].sessionId);
  return { kind: "split", direction: "horizontal", children: tab.panes.map((p) => leaf(p.sessionId)) };
}

/** What a tab is called, in the tab bar and wherever tabs are listed: its panes' connections. */
export function tabLabel(tab: { panes: { connectionName: string }[] }): string {
  return tab.panes.map((pane) => pane.connectionName).join(" | ");
}

/** The session ids of a layout, in reading order. */
export function paneIds(layout: PaneLayout): string[] {
  return layout.kind === "pane" ? [layout.sessionId] : layout.children.flatMap(paneIds);
}

/**
 * Split the pane `target` in two, `added` after it in `direction`. Beside a
 * split of that direction already, `added` joins it rather than nesting, so
 * three panes in a row are one split of three. An unknown `target` leaves the
 * layout as it was.
 */
export function splitPane(
  layout: PaneLayout,
  target: string,
  added: string,
  direction: SplitDirection,
): PaneLayout {
  if (layout.kind === "pane") {
    return layout.sessionId === target
      ? { kind: "split", direction, children: [layout, leaf(added)] }
      : layout;
  }
  const at = layout.children.findIndex((c) => c.kind === "pane" && c.sessionId === target);
  if (at >= 0 && layout.direction === direction) {
    const children = [...layout.children];
    children.splice(at + 1, 0, leaf(added));
    return { ...layout, children };
  }
  return { ...layout, children: layout.children.map((c) => splitPane(c, target, added, direction)) };
}

/**
 * The layout without `sessionId`; `null` when it was the last pane. A split
 * left with one child becomes that child, which joins its parent when they
 * go the same way.
 */
export function removePane(layout: PaneLayout, sessionId: string): PaneLayout | null {
  if (layout.kind === "pane") return layout.sessionId === sessionId ? null : layout;
  const children = layout.children
    .map((c) => removePane(c, sessionId))
    .filter((c): c is PaneLayout => c !== null)
    .flatMap((c) => (c.kind === "split" && c.direction === layout.direction ? c.children : [c]));
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...layout, children };
}

/** The layout with the pane `from` now showing session `to` (a retry's new session). */
export function renamePane(layout: PaneLayout, from: string, to: string): PaneLayout {
  if (layout.kind === "pane") return layout.sessionId === from ? leaf(to) : layout;
  return { ...layout, children: layout.children.map((c) => renamePane(c, from, to)) };
}

export type PaneDirection = "left" | "right" | "up" | "down";

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The pane nearest to `from` in `direction`, among those that overlap it
 * across that direction (beside it for left and right, above or below it for
 * up and down); `undefined` when there is none.
 */
export function paneToward(boxes: Map<string, Box>, from: string, direction: PaneDirection): string | undefined {
  const start = boxes.get(from);
  if (!start) return undefined;
  const across = direction === "left" || direction === "right";
  let best: { id: string; distance: number; offset: number } | undefined;
  for (const [id, box] of boxes) {
    if (id === from) continue;
    const overlaps = across
      ? box.top < start.bottom && box.bottom > start.top
      : box.left < start.right && box.right > start.left;
    if (!overlaps) continue;
    const distance = {
      left: start.left - box.right,
      right: box.left - start.right,
      up: start.top - box.bottom,
      down: box.top - start.bottom,
    }[direction];
    if (distance < -1) continue;
    // Of panes as near, the one level with this pane's top or left edge.
    const offset = across ? Math.abs(box.top - start.top) : Math.abs(box.left - start.left);
    if (!best || distance < best.distance || (distance === best.distance && offset < best.offset)) {
      best = { id, distance, offset };
    }
  }
  return best?.id;
}

/** The numbers of the broadcast groups there are, lowest first. */
export const broadcastGroups = (tabs: { broadcast?: number }[]): number[] =>
  [...new Set(tabs.flatMap((t) => (t.broadcast ? [t.broadcast] : [])))].sort((a, b) => a - b);

/**
 * The group a tab's broadcast button is about: its own; outside any, the one it
 * left last while that group has a tab, else the lowest there is, else the first.
 */
export function broadcastTarget(
  tabs: { broadcast?: number }[],
  tab: { broadcast?: number; broadcastWas?: number },
): number {
  const groups = broadcastGroups(tabs);
  return tab.broadcast ?? groups.find((group) => group === tab.broadcastWas) ?? groups[0] ?? 1;
}

/**
 * The number a new broadcast group takes: the lowest that no group has, nor had
 * in a tab's memory, so a tab's button never puts it "back" in a group it was not in.
 */
export function freeBroadcastGroup(tabs: { broadcast?: number; broadcastWas?: number }[]): number {
  const used = tabs.map((t) => t.broadcast ?? t.broadcastWas);
  let free = 1;
  while (used.includes(free)) free += 1;
  return free;
}
