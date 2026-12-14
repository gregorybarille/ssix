import { OPEN_COLORS, OpenColor, type Connection, type TagColor } from "@/types";

/**
 * Open Color hex values used for the color scheme picker, the per-connection
 * color accent, and any other place that needs to render an Open Color swatch.
 */
export const COLOR_VALUES: Record<OpenColor, string> = {
  blue: "#339af0",
  green: "#51cf66",
  red: "#ff6b6b",
  yellow: "#fcc419",
  grape: "#cc5de8",
  cyan: "#22b8cf",
  pink: "#f06595",
  orange: "#ff922b",
  teal: "#20c997",
  violet: "#7950f2",
  indigo: "#5c7cfa",
  lime: "#94d82d",
};

export function getColorHex(name?: string | null): string | undefined {
  if (!name) return undefined;
  return (COLOR_VALUES as Record<string, string>)[name];
}

/** The colour set for `tag`, ignoring case, if any that SSIX can show. */
export function tagColorName(tag: string, tagColors: readonly TagColor[] | undefined): string | undefined {
  const key = tag.toLowerCase();
  const color = tagColors?.find((entry) => entry.tag.toLowerCase() === key)?.color;
  return color && getColorHex(color) ? color : undefined;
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
