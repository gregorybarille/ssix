import { create } from "zustand";

/** The result of an action, shown in the app's toast (`AppToast`). */
export interface Toast {
  kind: "success" | "error";
  message: string;
  /** A button beside the message; it takes the toast away. */
  action?: { label: string; description: string; run: () => void };
}

/** The one toast on screen; `showToast` in `src/services/appToast.ts` shows it and takes it away. */
export const useToastStore = create<{ toast: Toast | null }>(() => ({ toast: null }));
