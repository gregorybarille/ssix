import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { cn } from "@/lib/utils";
import { Hint } from "./tooltip";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        // Audit: SSIX overrides `text-destructive` / destructive ring
        // tokens in globals.css to keep AA contrast on light theme.
        // Solid like `default`, only red: `--destructive` is tuned to be
        // a full-strength button background in both themes.
        destructive:
          "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        // An action to take with care, as trusting a changed host key: orange, not red, for it destroys nothing.
        warning:
          "bg-warning text-warning-foreground hover:bg-warning/90 focus-visible:ring-warning/30",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // Every button with words is as high as a field (`h-9`): `sm` is only narrower inside.
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-9 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * `title` shows as the shared tooltip on hover (see `Hint`): the browser's own
 * takes over a second to appear. It adds no accessible name, so an icon-only
 * button still needs its `aria-label`.
 */
function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  title,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";
  const button = (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
  // shortcut: a tooltip per button about doubles a list's first render (measured: 45 ms for 100 rows, 360 ms for 1000), fine for the dozens of rows a list holds; past that, one tooltip shared by the list.
  if (!title) return button;
  return <Hint label={title}>{button}</Hint>;
}

/**
 * A view header's buttons with words are all this wide, room for "+ Connection"
 * in the app's fixed-width font, while `ViewHeader` has room for every
 * header's title and full buttons on one line (40rem). Below that they show
 * their icon alone, `HEADER_WORDS` around their words.
 */
const HEADER_BUTTON = "@min-[40rem]:min-w-32";
/** A header button's words: said but not shown below 40rem, so the button keeps an `aria-label` and a `title` with them. */
const HEADER_WORDS = "@max-[40rem]:sr-only";

/**
 * Buttons side by side, on one line whatever the width: each 7rem wide (as
 * `min-w-28` gave) where there is room, narrower down to its own words where
 * there is not; never a second line.
 */
const BUTTON_ROW = "flex flex-nowrap items-center gap-2 [&>button]:shrink [&>button]:basis-28";

export { Button, BUTTON_ROW, HEADER_BUTTON, HEADER_WORDS };
