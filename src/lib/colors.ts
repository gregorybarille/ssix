import { OPEN_COLORS, type Connection, type TagColor } from "@/types";

/**
 * One of the twelve colors as CSS, for the theme on screen: `--oc-<name>` in
 * `src/styles/globals.css`, the one place their values live (a bright shade in
 * the dark theme, a deeper one in the light theme). The app's accent, the
 * swatches, and a connection's or a tag's color all read it.
 */
export function colorCss(name?: string | null): string | undefined {
  if (!name || !(OPEN_COLORS as readonly string[]).includes(name)) return undefined;
  return `hsl(var(--oc-${name}))`;
}

/** How much of the color, in percent: `themeContrast.test.ts` reads text on it. */
export const DONE_TINT = 20;

/** The background of what a long command ended in, until it is seen: a tint text stays readable on. */
export function doneTint(name: string): string {
  return `color-mix(in srgb, ${colorCss(name) ?? colorCss("green")} ${DONE_TINT}%, hsl(var(--card)))`;
}

/** The colour set for `tag`, ignoring case, if any that SSIX can show. */
export function tagColorName(tag: string, tagColors: readonly TagColor[] | undefined): string | undefined {
  const key = tag.toLowerCase();
  const color = tagColors?.find((entry) => entry.tag.toLowerCase() === key)?.color;
  return color && colorCss(color) ? color : undefined;
}

/**
 * A connection's colour: its own, else that of its first tag (in the order the
 * tags were given) that has one. What every accent of a connection shows.
 */
export function connectionColorName(
  conn: Pick<Connection, "color" | "tags"> | undefined,
  tagColors: readonly TagColor[] | undefined,
): string | undefined {
  if (!conn) return undefined;
  if (conn.color) return conn.color;
  if (!tagColors?.length) return undefined;
  for (const tag of conn.tags ?? []) {
    const color = tagColorName(tag, tagColors);
    if (color) return color;
  }
  return undefined;
}

/** `tagColors` with `tag` set to `color`, or taken out with none, keeping the first spelling. */
export function withTagColor(
  tagColors: readonly TagColor[] | undefined,
  tag: string,
  color: string | null,
): TagColor[] {
  const key = tag.toLowerCase();
  const others = (tagColors ?? []).filter((entry) => entry.tag.toLowerCase() !== key);
  if (!color) return others;
  const kept = tagColors?.find((entry) => entry.tag.toLowerCase() === key)?.tag ?? tag;
  return [...others, { tag: kept, color }];
}

export { OPEN_COLORS };
