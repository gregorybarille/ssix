import { Import, Plus, type LucideIcon } from "lucide-react";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/EmptyState";
import { useTransferPanelStore } from "./ConnectionTransfer";
import { useDialogsStore } from "@/store/useDialogsStore";

/**
 * An empty Connections view, in any layout: what it is, and the two ways to
 * fill it, a new connection or an import of `~/.ssh/config`.
 */
export function NoConnectionsYet({ icon, hint }: { icon: LucideIcon; hint: string }) {
  return (
    <EmptyState
      icon={icon}
      title="No connections yet"
      hint={hint}
      actions={
        <>
          <Button
            size="sm"
            className="min-w-28"
            onClick={() => useDialogsStore.getState().openNewConnection()}
            data-testid="empty-add-connection"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Connection
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="min-w-28"
            onClick={() => useTransferPanelStore.getState().setOpen("config")}
            data-testid="empty-import-ssh-config"
          >
            <Import className="h-4 w-4" aria-hidden="true" />
            Import from SSH config
          </Button>
        </>
      }
    />
  );
}
