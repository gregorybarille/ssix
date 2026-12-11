import type * as React from "react";
import { Button } from "./button";
import { cn } from "@/lib/utils";

interface ErrorBannerProps {
  message: React.ReactNode;
  /** When set, a Retry button calls it. */
  onRetry?: () => void;
  /** When set, a Dismiss button calls it: for an error nothing can try again. */
  onDismiss?: () => void;
  className?: string;
  /**
   * Optional `data-testid` prefix: the banner gets `${testId}` and its
   * Retry button `${testId}-retry`, its Dismiss button `${testId}-dismiss`.
   */
  testId?: string;
}

/**
 * Inline error region for a failed load or action. Errors are urgent and
 * must interrupt, so it is role=alert + aria-live=assertive;
 * `text-destructive` resolves to the AA-safe destructive-text token.
 */
export function ErrorBanner({ message, onRetry, onDismiss, className, testId }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={cn(
        "flex items-start gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive",
        className,
      )}
      data-testid={testId}
    >
      <p className="min-w-0 flex-1 break-words">{message}</p>
      {onRetry && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={onRetry}
          data-testid={testId ? `${testId}-retry` : undefined}
        >
          Retry
        </Button>
      )}
      {onDismiss && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={onDismiss}
          data-testid={testId ? `${testId}-dismiss` : undefined}
        >
          Dismiss
        </Button>
      )}
    </div>
  );
}
