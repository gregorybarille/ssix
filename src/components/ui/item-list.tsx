import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "./badge";

/** The box a page's list of rows sits in, a line between each; its rows have no outline of their own. */
export const LIST_BOX = "max-w-5xl overflow-clip rounded-lg border bg-card divide-y";
/** The same items as tiles: one column in a narrow window, as many as fit in a wide one. */
export const TILE_GRID = "grid items-start gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,var(--item-tile)),1fr))]";
export const TILE = "rounded-lg border bg-card";
/** An item, in a row or a tile. The ring is inside: the box cuts what reaches past it. */
export const ITEM =
  "px-3 py-(--item-pad) transition-colors hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** Its name, and what is written smaller under or beside it; a list's sizes are `--item-*` in globals.css. */
export const ITEM_NAME = "text-(length:--item-name)/(--item-name-line) font-medium";
export const ITEM_TEXT = "text-(length:--item-text)/(--item-text-line)";
/** Its buttons, and their icons. */
export const ITEM_BUTTON = "size-(--item-button) [&_svg]:size-(--item-button-glyph)!";

const DOTS = { success: "bg-success", destructive: "bg-destructive" };

/**
 * What starts every row and tile: the item's icon in a square tinted with its
 * color, gray without one. `dot` says in its corner that something is open or
 * failed, and `busy` turns in place of the icon.
 */
export function ItemIcon({
  icon: Icon,
  color,
  dot,
  dotProps,
  busy = false,
  className,
  ...props
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: "true" }>;
  color?: string;
  dot?: keyof typeof DOTS;
  dotProps?: React.ComponentProps<"span"> & { "data-testid"?: string };
  busy?: boolean;
} & Omit<React.ComponentProps<"span">, "color">) {
  return (
    <span
      data-item-icon=""
      className={cn(
        "relative flex size-(--item-icon) shrink-0 items-center justify-center rounded-md text-muted-foreground",
        className,
      )}
      style={{ color, backgroundColor: "color-mix(in srgb, currentColor 14%, hsl(var(--card)))" }}
      {...props}
    >
      {busy ? (
        <Loader2 className="size-(--item-glyph) animate-spin text-warning" aria-hidden="true" />
      ) : (
        <Icon className="size-(--item-glyph)" aria-hidden="true" />
      )}
      {dot && (
        <span
          aria-hidden="true"
          className={cn("absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card", DOTS[dot])}
          {...dotProps}
        />
      )}
    </span>
  );
}

/** Its tags, beside its name in a row. */
export function TagBadges({ tags }: { tags?: string[] }) {
  return (
    <>
      {tags?.map((t) => (
        <Badge key={t} variant="outline" className="text-(length:--item-badge) py-0 px-1.5">
          {t}
        </Badge>
      ))}
    </>
  );
}
