import { Import, Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useTransferPanelStore } from "@/store/useTransferPanelStore";

/** One width for the pair, as AGENTS.md asks of buttons side by side. */
const ACTION = "min-w-48";

/**
 * An empty Connections view, in any layout: what it is, and the two ways to
 * fill it, a new connection or an import of `~/.ssh/config`. None while the
 * list is loading or failed to load: it may not be empty.
 */
export function NoConnectionsYet({ icon, hint }: { icon: LucideIcon; hint: string }) {
  const unknown = useConnectionsStore((s) => s.isLoading || s.error !== null);
  return (
    <EmptyState
      icon={icon}
      title="No connections yet"
      hint={hint}
      actions={
        !unknown && (
          <>
            <Button
              size="sm"
              className={ACTION}
              onClick={() => useDialogsStore.getState().openNewConnection()}
              aria-label="New connection"
              data-testid="empty-add-connection"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Connection
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={ACTION}
              onClick={() => useTransferPanelStore.getState().setOpen("config")}
              data-testid="empty-import-ssh-config"
            >
              <Import className="h-4 w-4" aria-hidden="true" />
              Import from SSH config
            </Button>
          </>
        )
      }
    />
  );
}
