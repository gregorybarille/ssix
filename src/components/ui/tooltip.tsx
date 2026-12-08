import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { overlayHost } from "@/lib/overlayHost";

/**
 * Shared hover/focus label. Wrap a group of tooltips in one
 * `<TooltipProvider>` so moving between them skips the open delay.
 * A tooltip only adds a visible name and hint; the trigger keeps its own
 * `aria-label`.
 */
function TooltipProvider({
  delayDuration = 300,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />;
}

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal container={overlayHost()}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-w-64 rounded-md border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md",
          "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0",
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}

/**
 * A control's name on hover, as the browser's `title` gives it, only sooner.
 * Not on keyboard focus: an open tooltip is the top layer, so it would take the
 * Escape meant for the panel the control is in, and focus handed back by a
 * dialog that closed would leave it up. The pointer goes through it, since it can
 * lie over the button of the row above, which must still take the click: it
 * closes when the pointer leaves the control, and `[data-hint]` in `globals.css`
 * takes its box out of the pointer's way (Radix wraps it in one that is not).
 */
function Hint({
  label,
  children,
  ...content
}: { label: React.ReactNode; children: React.ReactElement } & Omit<
  React.ComponentProps<typeof TooltipContent>,
  "children"
>) {
  return (
    <TooltipProvider disableHoverableContent>
      <Tooltip>
        <TooltipTrigger asChild onFocus={(event) => event.preventDefault()}>
          {children}
        </TooltipTrigger>
        <TooltipContent data-hint="" {...content}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export { Hint, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
