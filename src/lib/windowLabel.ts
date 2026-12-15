import { getCurrentWindow } from "@tauri-apps/api/window";

/** The main window's label; a detached window's starts with `detached-` (`window/detached.rs`). */
export const MAIN_WINDOW = "main";

/** This window's label: `main`, or a detached window's. */
export function windowLabel(): string {
  try {
    return getCurrentWindow().label ?? MAIN_WINDOW;
  } catch {
    // Not in the desktop app.
    return MAIN_WINDOW;
  }
}

export const isDetachedWindow = (): boolean => windowLabel() !== MAIN_WINDOW;
