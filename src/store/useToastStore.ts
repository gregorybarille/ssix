import { create } from "zustand";

/** The result of an action, shown in the app's toast (`AppToast`). */
export interface Toast {
  kind: "success" | "error";
  message: string;
}

/** The one toast on screen; `showToast` in `src/services/appToast.ts` shows it and takes it away. */
export const useToastStore = create<{ toast: Toast | null }>(() => ({ toast: null }));
