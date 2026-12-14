import { Pencil, Trash2 } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import type { ContextMenuItem } from "./ContextMenu";

/**
 * The menu of a saved script's or snippet's row: what it offers of its own
 * (`extra`), then Edit…, then Delete… apart. Test ids are `<prefix>-row-edit`
 * and `<prefix>-row-delete`.
 */
export function editDeleteItems(
  testIdPrefix: string,
  onEdit: () => void,
  onDelete: () => void,
  extra: ContextMenuItem[] = [],
): ContextMenuItem[] {
  return [
    ...extra,
    ...(extra.length > 0 ? [{ separator: true as const }] : []),
    {
      label: "Edit…",
      icon: <Pencil className="h-3.5 w-3.5" />,
      onClick: onEdit,
      testId: `${testIdPrefix}-row-edit`,
    },
    { separator: true },
    {
      label: "Delete…",
      icon: <Trash2 className="h-3.5 w-3.5" />,
      destructive: true,
      onClick: onDelete,
      testId: `${testIdPrefix}-row-delete`,
    },
  ];
}

interface DeleteItemDialogProps<T extends { name: string }> {
  /** The item to confirm deleting; the dialog is open while there is one. */
  item: T | null;
  /** "script", "snippet": names the title and the test id `<kind>-delete-dialog`. */
  kind: string;
  onClose: () => void;
  /** Rejecting keeps the dialog open and shows why. */
  onDelete: (item: T) => Promise<void>;
}

/** The confirmation before deleting a saved script or snippet. */
export function DeleteItemDialog<T extends { name: string }>({
  item,
  kind,
  onClose,
  onDelete,
}: DeleteItemDialogProps<T>) {
  return (
    <ConfirmDialog
      open={!!item}
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${kind}?`}
      description={
        <>
          Delete <strong>{item?.name}</strong>? This cannot be undone.
        </>
      }
      confirmLabel={`Delete ${kind}`}
      variant="destructive"
      testId={`${kind}-delete-dialog`}
      onConfirm={async () => {
        if (item) await onDelete(item);
      }}
    />
  );
}
