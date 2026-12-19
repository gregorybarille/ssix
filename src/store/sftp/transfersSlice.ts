import { invoke } from "@/lib/tauri";
import type { TransferDirection } from "@/types";
import { SftpState } from "./model";
import { SftpGet, SftpHelpers, SftpSet } from "./context";

/** Copies between the panes: started, answered, cancelled, retried. */
export function createTransfersSlice(
  set: SftpSet,
  get: SftpGet,
  { conflictAnswered, forgetAnswerWhenIdle, startTransfer }: SftpHelpers,
): Pick<SftpState, "transfer" | "uploadPaths" | "cancelTransfer" | "dismissTransfer" | "clearFinished" | "resolveConflict" | "retryTransfer"> {
  return {
    transfer: async (side, entries, targetDir) => {
      const { connectionId, local, remote } = get();
      if (!connectionId) return;
      const direction: TransferDirection = side === "local" ? "upload" : "download";
      const target_dir = targetDir ?? (side === "local" ? remote.path : local.path);
      if (!target_dir) return;
      // In order and one at a time: each start is a blocking call in the
      // backend, and thousands at once would take a thread each.
      for (const { path } of entries) {
        await startTransfer({
          connection_id: connectionId,
          direction,
          source: path,
          target_dir,
          on_conflict: "ask",
        });
      }
    },

    uploadPaths: (paths, targetDir) =>
      get().transfer(
        "local",
        paths.map((path) => ({ path })),
        targetDir,
      ),

    cancelTransfer: async (id) => {
      set((state) => ({
        transfers: state.transfers.map((t) => (t.id === id ? { ...t, cancelling: true } : t)),
      }));
      await invoke("sftp_cancel_transfer", { id }).catch(() => {});
    },

    dismissTransfer: (id) =>
      set((state) => ({ transfers: state.transfers.filter((t) => t.id !== id) })),

    clearFinished: () =>
      set((state) => ({
        transfers: state.transfers.filter(
          (t) => t.status === "running" || t.status === "conflict",
        ),
      })),

    resolveConflict: async (id, answer, forOthers = false) => {
      const { transfers } = get();
      const transfer = transfers.find((t) => t.id === id && t.status === "conflict");
      if (!transfer) return;
      const answered = forOthers
        ? [transfer, ...transfers.filter((t) => t.status === "conflict" && t !== transfer)]
        : [transfer];
      if (forOthers) {
        const running = transfers.filter((t) => t.status === "running").map((t) => t.id);
        set({ conflictAnswer: { answer, for: running } });
      }
      // Every answered row goes first: one left waiting while another starts
      // would show its question again, and a click on it would start it twice.
      set((state) => ({ transfers: state.transfers.filter((t) => !answered.includes(t)) }));
      for (const t of answered) void conflictAnswered(t.id, answer);
      if (answer !== "skip") {
        for (const t of answered) await startTransfer({ ...t.input, on_conflict: answer });
      }
      forgetAnswerWhenIdle();
    },

    retryTransfer: async (id) => {
      const transfer = get().transfers.find((t) => t.id === id && t.status === "failed");
      if (!transfer) return;
      get().dismissTransfer(id);
      // Past its plan, the first try had found the name free, and what is there
      // now is its own: keep it and add the rest. Failed before, it must ask.
      const { on_conflict } = transfer.input;
      await startTransfer({
        ...transfer.input,
        on_conflict: on_conflict === "ask" && transfer.planned ? "add_missing" : on_conflict,
      });
    },
  };
}
