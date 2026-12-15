import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";

/** The question before closing a pane, a tab or several tabs that have a shell. */
export function ClosePaneConfirm() {
  const target = useDialogsStore((state) => state.confirmClosePane);
  const turn = useDialogsStore((state) => state.closePaneTurn);
  const answered = useDialogsStore((state) => state.closePaneAnswered);
  return (
    // Each question starts afresh, with the focus on Cancel, not on the Close just pressed.
    <ConfirmDialog
      key={turn}
      open={!!target}
      onOpenChange={(o) => !o && answered()}
      title={target?.kind === "tabs" ? `Close ${target.tabIds.length} tabs?` : "Close terminal?"}
      description={
        target?.kind === "tabs" ? (
          "Their sessions will be disconnected. Any unsaved work in the shells will be lost."
        ) : target ? (
          <>
            The session for <strong>{target.name}</strong> will be disconnected. Any unsaved work
            in the shell will be lost.
          </>
        ) : null
      }
      confirmLabel={target?.kind === "tabs" ? `Close ${target.tabIds.length} tabs` : target?.kind === "tab" ? "Close tab" : "Close terminal"}
      variant="destructive"
      testId="confirm-close-pane"
      onConfirm={async () => {
        const { closePane, closeTab } = useTerminalsStore.getState();
        if (!target) return;
        if (target.kind === "tabs") await Promise.all(target.tabIds.map(closeTab));
        else if (target.kind === "tab") await closeTab(target.tabId);
        else await closePane(target.sessionId);
      }}
    />
  );
}
