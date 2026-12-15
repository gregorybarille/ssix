import { create } from "zustand";

/**
 * The terminal find bar (`FIND_COMBO`): which pane has it open. One pane at a
 * time, and only a pane the user can see. Opening and closing it, which reach
 * the terminals themselves, are `openTerminalFind` and `closeTerminalFind` in
 * `src/services/terminalSearch.ts`.
 */
interface TerminalSearchState {
  /** The pane whose find bar is open. */
  sessionId: string | null;
  /** Grows with every open, so a bar already open takes the keyboard back. */
  focusRequest: number;
}

export const useTerminalSearchStore = create<TerminalSearchState>(() => ({
  sessionId: null,
  focusRequest: 0,
}));
