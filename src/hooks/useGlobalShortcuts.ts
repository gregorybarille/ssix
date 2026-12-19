import { isTypingSurface } from "@/lib/focus";
import { useEffect, useRef } from "react";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { MAX_PANES } from "@/lib/paneLayout";
import { useViewStore } from "@/store/useViewStore";
// roadmap:snippets
import { useSnippetsStore } from "@/store/useSnippetsStore";
// roadmap:terminal-ux
import { copyLast } from "@/services/copyLastOutput";
import { openTerminalFind } from "@/services/terminalSearch";
import { terminalCloseRequests } from "@/hooks/useTerminalCloseRequests";

/**
 * Map of normalized shortcut → handler. Keys use this format:
 *
 *   "mod+k", "mod+shift+n", "mod+1"
 *
 * where `mod` is Cmd on macOS and Ctrl elsewhere. Modifiers are ordered
 * `mod`, `shift`, `alt`. The key is the lowercase value of `event.key`,
 * except on the digit row, which gives its digit whatever the layout types.
 *
 * Handlers receive the original event so they can `preventDefault()`.
 *
 * Shortcuts are skipped automatically when focus is in a typing surface
 * (input, textarea, contenteditable, or xterm's helper textarea), unless
 * `allowInTypingSurface` is set on the binding. On macOS the mod key is
 * Cmd, which neither the shell nor a text field ever consumes for the
 * combos bound here, so Cmd shortcuts fire everywhere; Ctrl combos on
 * other platforms stay out of typing surfaces because Ctrl+K, Ctrl+W
 * and friends are readline bindings inside the terminal.
 */
type ShortcutHandler = (e: KeyboardEvent) => void;
interface ShortcutBinding {
  handler: ShortcutHandler;
  allowInTypingSurface?: boolean;
}
type ShortcutMap = Record<string, ShortcutHandler | ShortcutBinding>;

/** Cmd is the modifier (macOS), not Ctrl. */
export const isMac = (() => {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || "");
})();

/**
 * What opens the find bar. Cmd+F is nobody else's on macOS. Elsewhere Ctrl+F is
 * the shell's ("forward one character" in readline) and that of programs such as
 * `less` and `vim`, so it stays theirs and this takes Ctrl+Shift+F.
 */
export const findCombo = (mac: boolean): string => (mac ? "mod+f" : "mod+shift+f");
export const FIND_COMBO = findCombo(isMac);

/**
 * Next and previous tab. Ctrl+Tab where Ctrl is `mod`; on macOS Cmd+Tab is the
 * system's, so Cmd+Shift+] and Cmd+Shift+[ as in Safari and Terminal.
 */
export const nextTabCombo = (mac: boolean): string => (mac ? "mod+shift+]" : "mod+tab");
export const previousTabCombo = (mac: boolean): string => (mac ? "mod+shift+[" : "mod+shift+tab");
export const NEXT_TAB_COMBO = nextTabCombo(isMac);
export const PREVIOUS_TAB_COMBO = previousTabCombo(isMac);
export const SPLIT_RIGHT_COMBO = "mod+shift+e";
export const SPLIT_DOWN_COMBO = "mod+shift+o";
export const BROADCAST_GROUP_COMBO = "mod+shift+b";
export const COPY_OUTPUT_COMBO = "mod+shift+l";
export const MAXIMIZE_PANE_COMBO = "mod+shift+enter";

/**
 * The tab `delta` places after the one on screen, round the ends. From another
 * view it first shows the terminals as they were: the tab on screen there.
 */
function stepTab(delta: number): void {
  const { tabs, activeTabId, selectTabByIndex } = useTerminalsStore.getState();
  if (tabs.length === 0) return;
  const at = tabs.findIndex((t) => t.id === activeTabId);
  if (useViewStore.getState().view !== "terminals" || at < 0) {
    selectTabByIndex(Math.max(0, at));
    return;
  }
  selectTabByIndex((at + delta + tabs.length) % tabs.length);
}

const tabOnScreen = () => {
  const { tabs, activeTabId } = useTerminalsStore.getState();
  return tabs.find((t) => t.id === activeTabId);
};
const canSplit = () => (tabOnScreen()?.panes.length ?? MAX_PANES) < MAX_PANES;
const onTerminals = () => useViewStore.getState().view === "terminals" && !!tabOnScreen();

/** Split the tab on screen, as the menu beside + does: not with no tab, nor a full one. */
function split(mode: "split_right" | "split_down"): void {
  if (!canSplit()) return;
  useDialogsStore.getState().openPicker(mode);
}

/** Maximize the pane the keyboard was last in, or show its split again: the button in its header. */
function toggleMaximized(): void {
  if (useViewStore.getState().view !== "terminals") return;
  const { tabs, activeTabId, toggleMaximized: toggle } = useTerminalsStore.getState();
  const tab = tabs.find((t) => t.id === activeTabId);
  if (!tab || tab.panes.length < 2) return;
  const pane = tab.maximizedPaneId ?? tab.focusedPaneId ?? tab.panes[tab.panes.length - 1].sessionId;
  toggle(pane);
}

/** One row of the shortcut table. */
interface ShortcutEntry extends ShortcutBinding {
  /** Normalized as described above, e.g. `"mod+shift+n"`. */
  combo: string;
  /** What it does, in a few words. Users learn it from `docs/features.md`: add it there too. */
  description: string;
  /** Given, the command palette lists it too, while this says it can be done. */
  available?: () => boolean;
  /** Its name in the palette where that follows the state, as its button's does. */
  label?: () => string;
}

/**
 * The app's shortcuts. Add one with an entry under your stream's anchor: the
 * handler calls a store through `getState()` and the listener needs no change.
 * Only a shortcut that needs App's own handlers stays in the map App passes
 * to `useGlobalShortcuts`, which wins over this table for the same combo.
 */
export const SHORTCUTS: readonly ShortcutEntry[] = [
  {
    combo: "mod+k",
    description: "Command palette: connections, actions, snippets",
    handler: () => useDialogsStore.getState().openPicker("palette"),
  },
  {
    combo: "mod+,",
    description: "Open settings",
    handler: () => useViewStore.getState().setView("settings"),
  },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    combo: `mod+${n}`,
    description: `Go to terminal tab ${n}`,
    handler: () => useTerminalsStore.getState().selectTabByIndex(n - 1),
  })),
  // roadmap:snippets
  {
    combo: "mod+shift+s",
    description: "Paste a snippet into the active terminal",
    handler: () => useSnippetsStore.getState().openPalette(),
    // Its main use is from inside a terminal. xterm sends nothing for
    // Ctrl+Shift+S and no readline binding uses it, so the shell loses nothing.
    allowInTypingSurface: true,
  },
  // Panes and tabs, from anywhere: in a terminal is where they are wanted.
  // xterm sends nothing for Ctrl+Shift+E or Ctrl+Shift+O, and Ctrl+Tab is let
  // through to the window by `windowKeys` (components/terminal), so the shell
  // loses only a Tab it would take as a plain one.
  {
    combo: SPLIT_RIGHT_COMBO,
    description: "Split right…: open a connection beside the pane",
    handler: () => split("split_right"),
    available: canSplit,
    allowInTypingSurface: true,
  },
  {
    combo: SPLIT_DOWN_COMBO,
    description: "Split down…: open a connection under the pane",
    handler: () => split("split_down"),
    available: canSplit,
    allowInTypingSurface: true,
  },
  {
    combo: BROADCAST_GROUP_COMBO,
    description: "New broadcast group…: pick the hosts to open side by side and type into at once",
    handler: () => useDialogsStore.getState().openPicker("broadcast"),
    available: () => true,
    allowInTypingSurface: true,
  },
  {
    combo: MAXIMIZE_PANE_COMBO,
    description: "Maximize pane, or show every pane again",
    label: () => (tabOnScreen()?.maximizedPaneId ? "Show every pane" : "Maximize pane"),
    handler: toggleMaximized,
    available: () => onTerminals() && tabOnScreen()!.panes.length > 1,
    allowInTypingSurface: true,
  },
  {
    combo: "mod+w",
    description: "Close tab",
    handler: () => onTerminals() && terminalCloseRequests.closeTab(tabOnScreen()!.id),
    available: onTerminals,
  },
  {
    combo: NEXT_TAB_COMBO,
    description: "Next terminal tab",
    handler: () => stepTab(1),
    allowInTypingSurface: true,
  },
  {
    combo: PREVIOUS_TAB_COMBO,
    description: "Previous terminal tab",
    handler: () => stepTab(-1),
    allowInTypingSurface: true,
  },
  // roadmap:terminal-ux
  {
    combo: FIND_COMBO,
    description: "Find…: in the visible terminal",
    handler: () => openTerminalFind(),
    available: onTerminals,
    // Its main use is from inside a terminal: `terminalSearch.ts` keeps the key
    // from the program in it.
    allowInTypingSurface: true,
  },
  {
    combo: COPY_OUTPUT_COMBO,
    description: "Copy last output: what the last command in the terminal printed",
    handler: () => void copyLast("output"),
    available: onTerminals,
    allowInTypingSurface: true,
  },
];

/** `SHORTCUTS` in the form `useGlobalShortcuts` takes. */
export const TABLE_SHORTCUTS: ShortcutMap = Object.fromEntries(
  SHORTCUTS.map(({ combo, handler, allowInTypingSurface }) => [
    combo,
    { handler, allowInTypingSurface },
  ]),
);

/**
 * Whether a shortcut must stay out of the focused typing surface.
 * Exported for tests; `isMac` is fixed per process.
 */
export function blockedByTypingSurface(e: KeyboardEvent, binding: ShortcutBinding): boolean {
  if (binding.allowInTypingSurface) return false;
  if (isMac && e.metaKey) return false;
  return isTypingSurface(e.target);
}


export function normalizeEvent(e: KeyboardEvent): string | null {
  // We only care about combos that include the platform mod key OR are bare
  // function keys; everything else is normal typing.
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod) return null;
  // Don't fire for the *other* primary modifier — Ctrl+K on macOS is a
  // legitimate readline binding inside the terminal and must pass through.
  if (isMac && e.ctrlKey) return null;
  if (!isMac && e.metaKey) return null;
  const parts = ["mod"];
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");
  // The digit row by position: on AZERTY its keys type "&", "é"… without Shift.
  // The brackets too: with Shift they type "{" and "}".
  const key = /^Digit[0-9]$/.test(e.code)
    ? e.code.slice(5)
    : e.code === "BracketLeft"
      ? "["
      : e.code === "BracketRight"
        ? "]"
        : // Shift+Tab is "ISO_Left_Tab" to some GTK builds: the key by position.
          e.code === "Tab"
          ? "tab"
          : e.key.toLowerCase();
  parts.push(key);
  return parts.join("+");
}

export function useGlobalShortcuts(map: ShortcutMap, enabled = true): void {
  // Callers build the map inline on every render; keep the latest one in
  // a ref so the window listener is registered once per `enabled` flip
  // instead of torn down and re-added on each render.
  const mapRef = useRef(map);
  mapRef.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const combo = normalizeEvent(e);
      if (!combo) return;
      const entry = mapRef.current[combo];
      if (!entry) return;
      const binding: ShortcutBinding =
        typeof entry === "function" ? { handler: entry } : entry;
      if (blockedByTypingSurface(e, binding)) return;
      e.preventDefault();
      e.stopPropagation();
      // A centred confirmation waits for its answer: nothing opens or switches behind it.
      if (document.querySelector('[data-kind="confirm"][data-state="open"]')) return;
      binding.handler(e);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}

/** A shortcut as the Shortcuts page lists it. */
export interface ShortcutHelp {
  keys: string;
  description: string;
  /** Works while typing in a terminal or a field too (always so on macOS, where Cmd is nobody's). */
  inTerminal?: boolean;
}

/** `"mod+shift+e"` as the platform writes it: ⇧⌘E on macOS, Ctrl+Shift+E elsewhere. */
export function formatCombo(combo: string, mac: boolean = isMac): string {
  const names: Record<string, [string, string]> = {
    mod: ["⌘", "Ctrl"],
    shift: ["⇧", "Shift"],
    alt: ["⌥", "Alt"],
    tab: ["Tab", "Tab"],
    enter: ["↩", "Enter"],
    up: ["↑", "Up"],
    down: ["↓", "Down"],
    arrows: ["arrows", "arrows"],
  };
  const parts = combo.split("+").map((part) => {
    const name = names[part];
    if (name) return mac ? name[0] : name[1];
    return part.length === 1 ? part.toUpperCase() : part;
  });
  // macOS writes its modifiers Shift before Cmd, with no plus.
  if (mac) {
    const order = ["⌃", "⌥", "⇧", "⌘"];
    const mods = parts.filter((p) => order.includes(p)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const rest = parts.filter((p) => !order.includes(p));
    const tail = rest.join(" ");
    // A word after the symbols reads apart from them: "⌥⌘ arrows".
    return mods.join("") + (tail.length > 1 && tail === tail.toLowerCase() ? " " : "") + tail;
  }
  return parts.join("+");
}

/**
 * Every shortcut, for the Shortcuts page in Settings: the table above, and
 * those handled elsewhere (by `App.tsx` and the terminal). A shortcut added to
 * `SHORTCUTS` shows here by itself.
 */
export function shortcutHelp(mac: boolean = isMac): ShortcutHelp[] {
  // The table holds the combos of the platform it runs on; the page asked for may be another's.
  const forPlatform: Record<string, string> = {
    [NEXT_TAB_COMBO]: nextTabCombo(mac),
    [PREVIOUS_TAB_COMBO]: previousTabCombo(mac),
    [FIND_COMBO]: findCombo(mac),
  };
  const fromTable = SHORTCUTS.filter(({ combo }) => !/^mod\+[2-9]$/.test(combo)).map(
    ({ combo, description, allowInTypingSurface }) => ({
      keys:
        combo === "mod+1"
          ? `${formatCombo("mod+1", mac)} … ${formatCombo("mod+9", mac)}`
          : formatCombo(forPlatform[combo] ?? combo, mac),
      description: combo === "mod+1" ? "Go to terminal tab 1 to 9" : description,
      inTerminal: mac || !!allowInTypingSurface,
    }),
  );
  return [
    ...fromTable,
    { keys: formatCombo("mod+n", mac), description: "New connection…", inTerminal: mac },
    { keys: formatCombo("mod+shift+p", mac), description: "Screenshot of the window, saved to the desktop", inTerminal: true },
    { keys: formatCombo(mac ? "mod+c" : "mod+shift+c", mac), description: "Copy the terminal's selection", inTerminal: true },
    { keys: formatCombo(mac ? "mod+v" : "mod+shift+v", mac), description: "Paste into the terminal", inTerminal: true },
    { keys: formatCombo(mac ? "mod+a" : "mod+shift+a", mac), description: "Select everything in the terminal, scrollback included", inTerminal: true },
    {
      keys: `${formatCombo("mod+shift+up", mac)} / ${formatCombo("mod+shift+down", mac)}`,
      description: "Previous or next prompt in the terminal",
      inTerminal: true,
    },
    { keys: formatCombo("mod+alt+arrows", mac), description: "Move to the pane that way, from a terminal", inTerminal: true },
  ];
}
