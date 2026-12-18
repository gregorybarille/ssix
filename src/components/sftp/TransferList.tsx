import { memo, useMemo, type MouseEvent } from "react";
import { ArrowDown, ArrowUp, RotateCw, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "../ui/button";
import { useAnchoredMenu } from "../common/AnchoredMenu";
import { isContextMenuKey, type ContextMenuItem } from "../common/ContextMenu";
import { formatSize } from "@/lib/sftp";
import { cn } from "@/lib/utils";
import { useSftpStore, type Transfer } from "@/store/useSftpStore";

function percent(transfer: Transfer): number {
  if (transfer.status === "done") return 100;
  if (transfer.bytesTotal <= 0) return 0;
  return Math.min(100, Math.floor((transfer.bytesDone / transfer.bytesTotal) * 100));
}

/** The bar's colour says how the copy ended. */
const BAR_COLOR: Record<Transfer["status"], string> = {
  running: "bg-primary",
  done: "bg-success",
  failed: "bg-destructive",
  cancelled: "bg-muted-foreground",
  conflict: "",
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function statusText(transfer: Transfer): string {
  switch (transfer.status) {
    case "running":
      if (transfer.cancelling) return "Cancelling…";
      if (transfer.bytesTotal === 0 && transfer.filesTotal === 0) return "Starting…";
      return `${percent(transfer)}%, ${formatSize(transfer.bytesDone)} of ${formatSize(transfer.bytesTotal)}`;
    case "conflict":
      return "Already exists, waiting for your answer";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return transfer.error ?? "Failed";
    case "done": {
      const copied = `${plural(transfer.filesDone, "file")}, ${formatSize(transfer.bytesDone)}`;
      // Notes explain their own skips; the rest are links and special files.
      const unexplained = transfer.skipped - transfer.notes.length - transfer.notesDropped;
      const kept = transfer.kept > 0 ? `${copied}, ${transfer.kept} already there` : copied;
      return [
        unexplained > 0
          ? `${kept}, ${unexplained} skipped (symbolic links and special files)`
          : kept,
        ...transfer.notes,
        ...(transfer.notesDropped > 0 ? [`${transfer.notesDropped} more skipped`] : []),
      ].join(". ");
    }
  }
}

/** A row's buttons, as its menu lists them: what cannot be done now is left out. */
function transferItems(transfer: Transfer): ContextMenuItem[] {
  const { cancelTransfer, dismissTransfer, retryTransfer } = useSftpStore.getState();
  return [
    {
      label: "Retry",
      icon: <RotateCw className="h-3.5 w-3.5" />,
      disabled: transfer.status !== "failed",
      onClick: () => void retryTransfer(transfer.id),
      testId: "files-transfer-menu-retry",
    },
    {
      label: "Cancel",
      icon: <X className="h-3.5 w-3.5" />,
      disabled: transfer.status !== "running" || transfer.cancelling,
      onClick: () => void cancelTransfer(transfer.id),
      testId: "files-transfer-menu-cancel",
    },
    {
      label: "Dismiss",
      icon: <X className="h-3.5 w-3.5" />,
      disabled: transfer.status === "running" || transfer.status === "conflict",
      onClick: () => dismissTransfer(transfer.id),
      testId: "files-transfer-menu-dismiss",
    },
  ];
}

interface RowMenu {
  openAtPointer: (transfer: Transfer, event: MouseEvent) => void;
  openUnder: (transfer: Transfer, element: HTMLElement, fromButton: boolean) => void;
}

// Memoized: with thousands of rows, each event only changes one of them.
const TransferRow = memo(function TransferRow({ transfer, menu }: { transfer: Transfer; menu: RowMenu }) {
  const { cancelTransfer, dismissTransfer, retryTransfer } = useSftpStore(
    useShallow((s) => ({
      cancelTransfer: s.cancelTransfer,
      dismissTransfer: s.dismissTransfer,
      retryTransfer: s.retryTransfer,
    })),
  );
  const Icon = transfer.input.direction === "upload" ? ArrowUp : ArrowDown;
  const value = percent(transfer);
  return (
    <li
      className="flex items-center gap-2 text-xs"
      data-testid="files-transfer"
      data-name={transfer.name}
      data-status={transfer.status}
      onContextMenu={(event) => menu.openAtPointer(transfer, event)}
      // The row takes no focus: Shift+F10 on one of its buttons opens the row's menu.
      onKeyDown={(event) => {
        if (!isContextMenuKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        menu.openUnder(transfer, event.currentTarget, false);
      }}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-medium">{transfer.name}</span>
          <span
            className={
              transfer.status === "failed"
                ? "text-destructive break-words min-w-0"
                : "text-muted-foreground shrink-0"
            }
            data-testid="files-transfer-status"
          >
            {statusText(transfer)}
          </span>
        </div>
        {/* On every row but a question: a small file is done before a bar shown only while it runs is seen. */}
        {transfer.status !== "conflict" && (
          <div
            role="progressbar"
            aria-label={`Copying ${transfer.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value}
            className="h-1.5 overflow-hidden rounded bg-muted"
            data-testid="files-transfer-progress"
          >
            <div className={cn("h-full", BAR_COLOR[transfer.status])} style={{ width: `${value}%` }} />
          </div>
        )}
      </div>
      {transfer.status === "failed" && (
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0"
          onClick={() => void retryTransfer(transfer.id)}
          aria-label={`Retry copying ${transfer.name}`}
          title="Retry"
          data-testid="files-transfer-retry"
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      {transfer.status === "running" ? (
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0"
          disabled={transfer.cancelling}
          onClick={() => void cancelTransfer(transfer.id)}
          aria-label={`Cancel copying ${transfer.name}`}
          title="Cancel"
          data-testid="files-transfer-cancel"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      ) : (
        transfer.status !== "conflict" && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0"
            onClick={() => dismissTransfer(transfer.id)}
            aria-label={`Dismiss ${transfer.name}`}
            title="Dismiss"
            data-testid="files-transfer-dismiss"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )
      )}
    </li>
  );
});

/** What is being copied, what was, and how each one ended. */
export function TransferList() {
  const transfers = useSftpStore((s) => s.transfers);
  const clearFinished = useSftpStore((s) => s.clearFinished);
  const anchored = useAnchoredMenu<Transfer>({
    // As it is now, not as it was when the menu opened.
    itemsFor: (opened) => transferItems(transfers.find((t) => t.id === opened.id) ?? opened),
    keyOf: (transfer) => transfer.id,
    labelFor: (transfer) => `Actions for ${transfer.name}`,
  });
  const { openAtPointer, openUnder } = anchored;
  // Its functions keep their identity, so the rows stay memoized.
  const rowMenu = useMemo(() => ({ openAtPointer, openUnder }), [openAtPointer, openUnder]);
  if (transfers.length === 0) return null;
  const anyFinished = transfers.some((t) => t.status !== "running" && t.status !== "conflict");
  return (
    <section
      className="border-t border-border px-6 py-2 max-h-44 overflow-y-auto"
      aria-label="Transfers"
      data-testid="files-transfers"
    >
      <div className="flex items-center justify-between pb-1">
        <h2 className="text-xs font-semibold text-muted-foreground">Transfers</h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 text-xs"
          disabled={!anyFinished}
          onClick={clearFinished}
          aria-label="Clear finished"
          data-testid="files-transfers-clear"
        >
          Clear
        </Button>
      </div>
      <ul className="space-y-1.5">
        {transfers.map((transfer) => (
          <TransferRow key={transfer.id} transfer={transfer} menu={rowMenu} />
        ))}
      </ul>
      {anchored.menu}
    </section>
  );
}
