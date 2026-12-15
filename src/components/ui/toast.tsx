import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The box every toast is drawn in: a quiet popover for a result, the
 * destructive tint for a failure. Where it sits and what it announces is the
 * toast's own business (`AppToast`, `UndoDeleteToast`).
 */
export function ToastBox({
  error = false,
  className,
  children,
  ...rest
}: {
  error?: boolean;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">) {
  return (
    <div
      {...rest}
      className={cn(
        "rounded-md border px-4 py-2 text-sm shadow-lg",
        error ? "border-destructive/40 bg-destructive/10 text-destructive" : "bg-popover text-popover-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}
