import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { showToast } from "@/services/appToast";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useViewStore } from "@/store/useViewStore";

function review(): void {
  useViewStore.getState().setView("git_sync", () => void useGitSyncStore.getState().reviewIncoming());
}

/**
 * The pull of a Sync alone, from anywhere in the app. What came in is listed for
 * the user at once, or at start only offered: nobody asked for a panel then.
 */
export async function pullFromGit({ atStart = false } = {}): Promise<void> {
  try {
    const { pulled, incoming } = await useGitSyncStore.getState().pull({ ask: !atStart });
    if (incoming > 0 && atStart) {
      showToast("success", `Git Sync: ${incoming} change${incoming === 1 ? "" : "s"} from another computer`, {
        label: "Review…",
        description: "Review the changes pulled from Git",
        run: review,
      });
    } else if (incoming > 0) {
      review();
    } else if (pulled || !atStart) {
      showToast("success", `Git Sync: ${pulled ?? "already up to date"}`);
    }
  } catch (err) {
    appLog.error("git_sync", `Pull failed: ${errorMessage(err)}`);
    showToast("error", `Git Sync could not pull: ${errorMessage(err)}`);
  }
}
