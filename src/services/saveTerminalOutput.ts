import { showToast } from "./appToast";
import { pickSavePath } from "@/lib/dialog";
import { errorMessage } from "@/lib/errors";
import { invoke } from "@/lib/tauri";
import { terminalOutput } from "./terminalRegistry";

/** `web-01-2026-12-15-0942.txt`: the connection's name, then when, in local time. */
export function outputFileName(name: string, at: Date): string {
  const safe = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "terminal";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `${safe}-${stamp}.txt`;
}

/**
 * Save what a session's terminal holds (its scrollback and screen) to a text
 * file the user picks. The text is taken when asked, before the dialog: what
 * the session prints meanwhile is not in it. The result shows in the toast.
 */
export async function saveTerminalOutput(sessionId: string, name: string): Promise<void> {
  const text = terminalOutput(sessionId);
  if (text === null) return;
  const path = await pickSavePath({
    title: "Save the terminal's output",
    defaultPath: outputFileName(name, new Date()),
    filters: [{ name: "Text", extensions: ["txt", "log"] }],
  });
  if (!path) return;
  try {
    await invoke("save_terminal_output", { path, text });
    showToast("success", `Output saved to ${path}`);
  } catch (error) {
    showToast("error", errorMessage(error));
  }
}
