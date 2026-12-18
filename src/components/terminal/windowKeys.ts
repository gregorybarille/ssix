import {
  MAXIMIZE_PANE_COMBO,
  NEXT_TAB_COMBO,
  normalizeEvent,
  PREVIOUS_TAB_COMBO,
  SPLIT_DOWN_COMBO,
  BROADCAST_GROUP_COMBO,
  SPLIT_RIGHT_COMBO,
} from "@/hooks/useGlobalShortcuts";
import { isContextMenuKey } from "@/components/common/ContextMenu";
import type { TerminalExtension } from "./extensions";

/**
 * The window's tab and split shortcuts, kept from xterm so they reach the
 * window. xterm takes Ctrl+Tab as a plain Tab and Ctrl+Shift+Tab as a
 * back-tab, and stops them there; the shell would complete a word instead of
 * the tab changing (in every pane of a broadcast group). The split and
 * broadcast-group combos already pass, as xterm sends nothing for them; they are here so that stays
 * true whatever xterm does.
 */
const WINDOW_COMBOS = new Set([
  NEXT_TAB_COMBO,
  PREVIOUS_TAB_COMBO,
  SPLIT_RIGHT_COMBO,
  SPLIT_DOWN_COMBO,
  BROADCAST_GROUP_COMBO,
  // xterm would send a Return, and run what is typed.
  MAXIMIZE_PANE_COMBO,
]);

export const windowKeys: TerminalExtension = {
  id: "window-keys",
  onKey(_ctx, event) {
    if (WINDOW_COMBOS.has(normalizeEvent(event) ?? "")) return false;
    // It opens the terminal's menu (`TerminalMenu.tsx`), on the way up from xterm. Shift+F10
    // with no other key only: a program still gets Ctrl+Shift+F10 and the rest.
    if (isContextMenuKey(event) && !event.ctrlKey && !event.altKey && !event.metaKey) return false;
  },
};
