import { create } from "zustand";
import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import type { UpdateCheck } from "@/types";

interface UpdateState {
  /** The last answer, or null before the first one. */
  result: UpdateCheck | null;
  checking: boolean;
  /** Why the last check failed. */
  error: string | null;
  /** Ask GitHub once; a check already running is not doubled. */
  check: () => Promise<void>;
}

/** The update check (`check_for_update`): one request, nothing installed. */
export const useUpdateStore = create<UpdateState>((set, get) => ({
  result: null,
  checking: false,
  error: null,
  check: async () => {
    if (get().checking) return;
    set({ checking: true, error: null });
    try {
      const result = await invoke<UpdateCheck>("check_for_update");
      set({ result, checking: false });
    } catch (err) {
      const error = errorMessage(err);
      appLog.warn("updates", `Could not check for updates: ${error}`);
      set({ error, checking: false });
    }
  },
}));
