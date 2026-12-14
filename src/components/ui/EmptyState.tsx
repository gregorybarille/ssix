import type React from "react";
import { LucideIcon } from "lucide-react";

/**
 * Audit-4 Dup H1: shared empty-state for list views.
 *
 * Both ConnectionList and CredentialList rendered identical
 * "centered icon + heading + hint" blocks. The icon was the only
 * variation.
 *
 * The words are a live region, so screen readers announce the empty
 * state when the list updates from non-empty → empty. `actions` (the
 * view's way to make its first item) sit under it, outside that region:
 * a status holds no controls.
 */
interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  hint?: string;
  /** Buttons that fill the empty list: its "+ Item", an import. */
  actions?: React.ReactNode;
}

export function EmptyState({ icon: Icon, title, hint, actions }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
      <div className="flex flex-col items-center" role="status" aria-live="polite">
        <Icon className="h-12 w-12 mb-3 opacity-30" aria-hidden="true" />
        <p className="text-sm">{title}</p>
        {hint && <p className="text-xs mt-1">{hint}</p>}
      </div>
      {actions && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2" data-testid="empty-state-actions">
          {actions}
        </div>
      )}
    </div>
  );
}
