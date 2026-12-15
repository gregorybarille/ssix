import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useDialogsStore } from "@/store/useDialogsStore";
import { runningForwardCount, usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { editUnsaved, useSftpStore } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useUndoDeleteStore } from "@/store/useUndoDeleteStore";
import { invoke } from "@/lib/tauri";
import { unsavedFormCount } from "@/hooks/useUnsavedChangesGuard";
import { isDetachedWindow } from "@/lib/windowLabel";

/**
 * What closing the window now would lose, one phrase each; empty when nothing.
 * `elsewhere`: shells in detached windows, which close with the main one.
 */
function windowCloseRisks(elsewhere: number): string[] {
  const { edit, transfers } = useSftpStore.getState();
  const risks: string[] = [];
  if (edit && editUnsaved(edit)) risks.push("an edit not uploaded");
  if (
    edit?.saving ||
    transfers.some((t) => t.status === "running") ||
    useDialogsStore.getState().scpBusy
  ) {
    risks.push("a running transfer");
  }
  // As for closing a tab: a pane still connecting or failed has no shell.
  const shells = useTerminalsStore
    .getState()
    .tabs.flatMap((t) => t.panes)
    .filter((p) => !p.error && !p.ended && !(p.retrying && !p.reconnect)).length;
  if (shells > 0) risks.push(shells === 1 ? "an open shell" : `${shells} open shells`);
  if (elsewhere > 0) {
    risks.push(elsewhere === 1 ? "a shell in another window" : `${elsewhere} shells in other windows`);
  }
  // Stopping one forward asks, since it drops its clients: so does stopping them all.
  const forwards = runningForwardCount(usePortForwardsStore.getState().sessions);
  if (forwards > 0) {
    risks.push(forwards === 1 ? "a running port forward" : `${forwards} running port forwards`);
  }
  if (useScriptsStore.getState().running) risks.push("a running script");
  if (unsavedFormCount() > 0) risks.push("unsaved changes in a form");
  return risks;
}

const sentence = (risks: string[]) =>
  risks.length === 1 ? risks[0] : `${risks.slice(0, -1).join(", ")} and ${risks[risks.length - 1]}`;

/**
 * Closing the window (its close button, Alt+F4, Cmd+Q on macOS: see `lib.rs`)
 * asks first when it would lose something; otherwise it closes at once. With a
 * close-requested listener here, Tauri keeps the window until this answers; a
 * second close while a request went unheard for a second closes it anyway, so
 * a frozen page cannot keep the app open (`window/close.rs`).
 */
export function CloseWindowGuard() {
  const [risks, setRisks] = useState<string[] | null>(null);
  // A detached window closes alone; the main one takes the app with it.
  const [detached] = useState(isDetachedWindow);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const off = await getCurrentWindow().onCloseRequested(async (event) => {
          // Heard, first thing: a page that is alive keeps the say (`window/close.rs`).
          void invoke("window_close_heard").catch(() => {});
          try {
            // The editor may have saved since the last poll, two seconds ago.
            await useSftpStore.getState().pollEdit();
            // Closing the main window ends the app, and every window with it.
            // Not known, it is not asked about: the window must still close.
            const elsewhere = detached
              ? 0
              : Number(await invoke<number>("ssh_sessions_elsewhere").catch(() => 0)) || 0;
            const found = windowCloseRisks(elsewhere);
            if (found.length === 0) {
              // Closing: connections deleted with Undo still offered go now, or they would come back.
              await useUndoDeleteStore.getState().flush();
              return;
            }
            event.preventDefault();
            setRisks(found);
          } catch {
            // A window that cannot be closed is worse: let it close.
          }
        });
        if (cancelled) off();
        else unlisten = off;
      } catch {
        // Not in the desktop app: nothing to guard.
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [detached]);

  return (
    <ConfirmDialog
      open={risks !== null}
      onOpenChange={(open) => !open && setRisks(null)}
      title={detached ? "Close window?" : "Close SSIX?"}
      description={
        risks
          ? `${detached ? "This window" : "SSIX"} still has ${sentence(risks)}, lost if the window closes now.`
          : null
      }
      confirmLabel={detached ? "Close window" : "Close SSIX"}
      variant="destructive"
      testId="confirm-close-window"
      onConfirm={async () => {
        // Closing after all: what waits for Undo is deleted first. Cancel keeps it waiting.
        await useUndoDeleteStore.getState().flush();
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().destroy();
      }}
    />
  );
}
