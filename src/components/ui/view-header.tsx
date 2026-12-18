import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A view's header: its title, then its buttons, on one line. It is the
 * container `HEADER_BUTTON` and `HEADER_WORDS` measure: narrow, as beside a
 * side panel, the buttons show their icon alone and the title keeps its words.
 */
export function ViewHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="view-header"
      className={cn(
        "@container flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-6 py-4",
        className,
      )}
      {...props}
    />
  );
}

/** A view's title: it never wraps or shortens; the buttons beside it give way. */
export const VIEW_TITLE = "shrink-0 whitespace-nowrap text-lg font-semibold";
