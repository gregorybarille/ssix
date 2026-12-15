import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Tabs as TabsPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-md p-0.5 text-muted-foreground group-data-[orientation=horizontal]/tabs:h-9 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col",
  {
    variants: {
      variant: {
        // Inactive triggers get a subtle vertical separator between
        // each option (skipping the first child) so the segmented
        // control reads as a clear set of choices instead of one
        // continuous bar. Active triggers cancel the separator on
        // both themselves and the next sibling so the highlight isn't
        // bisected by a divider.
        // Drawn as the view switcher of a list is (`ui/layout-toggle.tsx`): the
        // choice picked is a neutral fill, as everywhere "picked" is shown; the
        // accent stays for actions and focus.
        default:
          "border border-input bg-background [&_[data-slot=tabs-trigger]:not(:first-child)]:border-l [&_[data-slot=tabs-trigger]:not(:first-child)]:border-border/60 [&_[data-slot=tabs-trigger][data-state=active]]:border-l-transparent [&_[data-slot=tabs-trigger][data-state=active]+[data-slot=tabs-trigger]]:border-l-transparent group-data-[orientation=vertical]/tabs:[&_[data-slot=tabs-trigger]:not(:first-child)]:border-l-0 group-data-[orientation=vertical]/tabs:[&_[data-slot=tabs-trigger]:not(:first-child)]:border-t group-data-[orientation=vertical]/tabs:[&_[data-slot=tabs-trigger]:not(:first-child)]:border-border/60",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-sm border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "data-[state=active]:bg-accent data-[state=active]:text-foreground dark:data-[state=active]:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
