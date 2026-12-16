import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, renderHook } from "@testing-library/react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { isTypingSurface } from "@/lib/focus";
import {
  useGlobalShortcuts,
  blockedByTypingSurface,
  SHORTCUTS,
  FIND_COMBO,
  findCombo,
  TABLE_SHORTCUTS,
  NEXT_TAB_COMBO,
  PREVIOUS_TAB_COMBO,
  formatCombo,
  shortcutHelp,
} from "@/hooks/useGlobalShortcuts";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useTerminalSearchStore } from "@/store/useTerminalSearchStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";

const { openTerminalFind } = vi.hoisted(() => ({ openTerminalFind: vi.fn() }));
vi.mock("@/services/terminalSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/terminalSearch")>()),
  openTerminalFind,
}));
import { MAX_PANES } from "@/lib/paneLayout";

// Mirror the same platform detection used by the hook so tests are
// platform-independent: on macOS jsdom/CI the mod key is Meta, elsewhere Ctrl.
const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || "");
const MOD = isMac ? "metaKey" : "ctrlKey";

function dispatch(opts: Partial<KeyboardEventInit & { key: string; target?: HTMLElement }>) {
  const { target, ...init } = opts;
  const event = new KeyboardEvent("keydown", {
    key: "k",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (target) {
    Object.defineProperty(event, "target", { value: target });
    target.dispatchEvent(event);
  } else {
    window.dispatchEvent(event);
  }
  return event;
}

describe("SHORTCUTS", () => {
  it("binds each combo once, none of them the ones App.tsx handles itself", () => {
    const app = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    const own = [...app.matchAll(/"(mod\+[^"]+)"\s*:/g)].map((match) => match[1]);
    expect(own).toEqual(expect.arrayContaining(["mod+n", "mod+w"]));
    const combos = [...SHORTCUTS.map((s) => s.combo), ...own];
    expect(combos.filter((combo, i) => combos.indexOf(combo) !== i)).toEqual([]);
  });

  it("takes Cmd+F on macOS and Ctrl+Shift+F elsewhere, clear of every other combo", () => {
    expect(findCombo(true)).toBe("mod+f");
    expect(findCombo(false)).toBe("mod+shift+f");
    const others = SHORTCUTS.map((s) => s.combo).filter((combo) => combo !== FIND_COMBO);
    expect(others).not.toContain(findCombo(true));
    expect(others).not.toContain(findCombo(false));
  });

  it("opens the find bar from inside a terminal, the one place it is any use", () => {
    const find = SHORTCUTS.find((s) => s.combo === FIND_COMBO);
    expect(find?.allowInTypingSurface).toBe(true);
    useViewStore.setState({ view: "terminals" });
    useTerminalSearchStore.setState({ sessionId: null });
    find?.handler(new KeyboardEvent("keydown"));
    expect(openTerminalFind).toHaveBeenCalledOnce();
  });
});

describe("useGlobalShortcuts", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("fires the matching mod+key handler and prevents default", () => {
    const onK = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+k": onK }));
    const evt = dispatch({ key: "k", [MOD]: true });
    expect(onK).toHaveBeenCalledTimes(1);
    expect(evt.defaultPrevented).toBe(true);
  });

  it("ignores keystrokes without the platform mod key", () => {
    const onK = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+k": onK }));
    dispatch({ key: "k" });
    expect(onK).not.toHaveBeenCalled();
  });

  it("respects shift modifier", () => {
    const plain = vi.fn();
    const shifted = vi.fn();
    renderHook(() =>
      useGlobalShortcuts({ "mod+n": plain, "mod+shift+n": shifted }),
    );
    dispatch({ key: "n", [MOD]: true, shiftKey: true });
    expect(plain).not.toHaveBeenCalled();
    expect(shifted).toHaveBeenCalledTimes(1);
  });

  it("skips shortcuts when focus is in an input by default", () => {
    const onK = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+k": onK }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    dispatch({ key: "k", [MOD]: true, target: input });
    expect(onK).not.toHaveBeenCalled();
  });

  it("fires inside an input when allowInTypingSurface is set", () => {
    const handler = vi.fn();
    renderHook(() =>
      useGlobalShortcuts({ "mod+k": { handler, allowInTypingSurface: true } }),
    );
    const input = document.createElement("input");
    document.body.appendChild(input);
    dispatch({ key: "k", [MOD]: true, target: input });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("skips Ctrl shortcuts inside xterm but lets Cmd shortcuts through on macOS", () => {
    const onW = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+w": onW }));
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const helper = document.createElement("textarea");
    helper.className = "xterm-helper-textarea";
    xterm.appendChild(helper);
    document.body.appendChild(xterm);
    dispatch({ key: "w", [MOD]: true, target: helper });
    // Cmd+W is never a readline binding, so on macOS the app shortcut
    // must work while the shell has focus. Ctrl+W elsewhere is
    // "delete word" in the shell and must pass through untouched.
    if (isMac) expect(onW).toHaveBeenCalledTimes(1);
    else expect(onW).not.toHaveBeenCalled();
  });

  it("blockedByTypingSurface honours allowInTypingSurface and the platform rule", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const ev = new KeyboardEvent("keydown", { key: "k", [MOD]: true });
    Object.defineProperty(ev, "target", { value: input });
    expect(blockedByTypingSurface(ev, { handler: vi.fn(), allowInTypingSurface: true })).toBe(false);
    expect(blockedByTypingSurface(ev, { handler: vi.fn() })).toBe(!isMac);
  });

  it("uses the latest map without re-registering the listener", () => {
    const first = vi.fn();
    const second = vi.fn();
    const add = vi.spyOn(window, "addEventListener");
    const { rerender } = renderHook(({ m }) => useGlobalShortcuts(m), {
      initialProps: { m: { "mod+k": first } },
    });
    const registered = add.mock.calls.filter((c) => c[0] === "keydown").length;
    rerender({ m: { "mod+k": second } });
    expect(add.mock.calls.filter((c) => c[0] === "keydown").length).toBe(registered);
    dispatch({ key: "k", [MOD]: true });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    add.mockRestore();
  });

  it("isTypingSurface returns true for contentEditable elements", () => {
    const div = document.createElement("div");
    div.setAttribute("contenteditable", "true");
    document.body.appendChild(div);
    expect(isTypingSurface(div)).toBe(true);
  });

  it("ignores combos that mix Ctrl and Cmd to avoid swallowing readline shortcuts", () => {
    const onK = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+k": onK }));
    // On any platform a Ctrl+Cmd combo is unusual; we don't want to claim it.
    dispatch({ key: "k", ctrlKey: true, metaKey: true });
    expect(onK).not.toHaveBeenCalled();
  });
});

describe("tabs, splits and the shortcut list", () => {
  it("steps to the next and previous tab, round the ends", () => {
    const selectTabByIndex = vi.fn();
    const original = useTerminalsStore.getState().selectTabByIndex;
    useTerminalsStore.setState({
      selectTabByIndex,
      tabs: [{ id: "a", panes: [] }, { id: "b", panes: [] }, { id: "c", panes: [] }] as never,
      activeTabId: "c",
    });
    const view = useViewStore.getState().view;
    useViewStore.setState({ view: "terminals" });
    SHORTCUTS.find((s) => s.combo === NEXT_TAB_COMBO)!.handler(new KeyboardEvent("keydown"));
    SHORTCUTS.find((s) => s.combo === PREVIOUS_TAB_COMBO)!.handler(new KeyboardEvent("keydown"));
    expect(selectTabByIndex.mock.calls).toEqual([[0], [1]]);
    // From another view it shows the tab that was on screen, without stepping.
    selectTabByIndex.mockClear();
    useViewStore.setState({ view: "connections" });
    SHORTCUTS.find((s) => s.combo === NEXT_TAB_COMBO)!.handler(new KeyboardEvent("keydown"));
    expect(selectTabByIndex.mock.calls).toEqual([[2]]);
    useViewStore.setState({ view });
    useTerminalsStore.setState({ selectTabByIndex: original, tabs: [], activeTabId: null });
  });

  it("splits right and down through the picker, from inside a terminal too", () => {
    useTerminalsStore.setState({ tabs: [{ id: "a", panes: [{}] }] as never, activeTabId: "a" });
    for (const [combo, mode] of [
      ["mod+shift+e", "split_right"],
      ["mod+shift+o", "split_down"],
    ] as const) {
      const entry = SHORTCUTS.find((s) => s.combo === combo)!;
      expect(entry.allowInTypingSurface).toBe(true);
      useDialogsStore.getState().setPickerOpen(false);
      entry.handler(new KeyboardEvent("keydown"));
      expect(useDialogsStore.getState()).toMatchObject({ pickerOpen: true, pickerMode: mode });
    }
    useDialogsStore.getState().setPickerOpen(false);
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
  });

  it("opens the picker for a new broadcast group, from inside a terminal too", () => {
    const entry = SHORTCUTS.find((s) => s.combo === "mod+shift+b")!;
    expect(entry.allowInTypingSurface).toBe(true);
    useDialogsStore.getState().setPickerOpen(false);
    entry.handler(new KeyboardEvent("keydown"));
    expect(useDialogsStore.getState()).toMatchObject({ pickerOpen: true, pickerGroup: true });
    useDialogsStore.getState().setPickerOpen(false);
  });

  it("does not split with no tab, nor a full one, as the menu does not", () => {
    const entry = SHORTCUTS.find((s) => s.combo === "mod+shift+e")!;
    useDialogsStore.getState().setPickerOpen(false);
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
    entry.handler(new KeyboardEvent("keydown"));
    expect(useDialogsStore.getState().pickerOpen).toBe(false);
    useTerminalsStore.setState({
      tabs: [{ id: "a", panes: Array.from({ length: MAX_PANES }, () => ({})) }] as never,
      activeTabId: "a",
    });
    entry.handler(new KeyboardEvent("keydown"));
    expect(useDialogsStore.getState().pickerOpen).toBe(false);
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
  });

  it("lists the asked platform's keys, not those of the one it runs on", () => {
    expect(shortcutHelp(true).map((r) => r.keys)).toEqual(
      expect.arrayContaining(["⇧⌘]", "⇧⌘[", "⌘F"]),
    );
    expect(shortcutHelp(false).map((r) => r.keys)).toEqual(
      expect.arrayContaining(["Ctrl+Tab", "Ctrl+Shift+Tab", "Ctrl+Shift+F"]),
    );
  });

  it("reads Ctrl+Shift+] by position, whatever the bracket key types with Shift", () => {
    const handler = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+shift+]": handler }));
    dispatch({ key: "}", code: "BracketRight", shiftKey: true, [MOD]: true });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("reads Shift+Tab by position, whatever the system calls the key", () => {
    const handler = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+shift+tab": { handler, allowInTypingSurface: true } }));
    dispatch({ key: "ISO_Left_Tab", code: "Tab", shiftKey: true, [MOD]: true });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("writes combos the platform's way", () => {
    expect(formatCombo("mod+shift+e", true)).toBe("⇧⌘E");
    expect(formatCombo("mod+shift+e", false)).toBe("Ctrl+Shift+E");
    expect(formatCombo("mod+alt+arrows", true)).toBe("⌥⌘ arrows");
    expect(formatCombo("mod+tab", false)).toBe("Ctrl+Tab");
  });

  it("lists every shortcut once, the table's included, the digits as one row", () => {
    const rows = shortcutHelp(false);
    const keys = rows.map((r) => r.keys);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("Ctrl+1 … Ctrl+9");
    expect(keys).not.toContain("Ctrl+5");
    for (const s of SHORTCUTS.filter((s) => !/^mod\+[1-9]$/.test(s.combo))) {
      expect(rows.some((r) => r.description === s.description)).toBe(true);
    }
    // Ctrl+K waits outside a terminal on Linux; the find bar works from one.
    expect(rows.find((r) => r.keys === "Ctrl+K")?.inTerminal).toBe(false);
    expect(rows.find((r) => r.keys === "Ctrl+Shift+F")?.inTerminal).toBe(true);
    expect(rows.find((r) => r.keys === "Ctrl+Shift+A")?.inTerminal).toBe(true);
    expect(shortcutHelp(true).every((r) => r.inTerminal)).toBe(true);
  });
});

describe("shortcut table", () => {
  it("has one row per combo, each described", () => {
    const combos = SHORTCUTS.map((s) => s.combo);
    expect(new Set(combos).size).toBe(combos.length);
    for (const shortcut of SHORTCUTS) expect(shortcut.description).not.toBe("");
  });

  it("mod+k opens the quick connect picker", () => {
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    useDialogsStore.getState().setPickerOpen(false);
    dispatch({ key: "k", [MOD]: true });
    expect(useDialogsStore.getState().pickerOpen).toBe(true);
    useDialogsStore.getState().setPickerOpen(false);
  });

  it("mod+k opens the picker in tab mode after a split opened it", () => {
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    useDialogsStore.getState().openPicker("split_right");
    useDialogsStore.getState().setPickerOpen(false);
    dispatch({ key: "k", [MOD]: true });
    expect(useDialogsStore.getState().pickerMode).toBe("tab");
    useDialogsStore.getState().setPickerOpen(false);
  });

  it("mod+k leaves a picker that is open as it is: a group being ticked stays a group", () => {
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    useDialogsStore.getState().setPickerOpen(false);
    useDialogsStore.getState().openPicker("broadcast", 2);
    expect(useDialogsStore.getState()).toMatchObject({ pickerGroup: true, pickerJoins: 2 });
    dispatch({ key: "k", [MOD]: true });
    expect(useDialogsStore.getState()).toMatchObject({ pickerGroup: true, pickerJoins: 2 });
    // Closed and opened again by the shortcut, it picks one connection.
    useDialogsStore.getState().setPickerOpen(false);
    dispatch({ key: "k", [MOD]: true });
    expect(useDialogsStore.getState()).toMatchObject({ pickerOpen: true, pickerGroup: false, pickerMode: "tab" });
    // Which group to join is forgotten with the picker that asked it.
    expect(useDialogsStore.getState().pickerJoins).toBeUndefined();
    useDialogsStore.getState().setPickerOpen(false);
  });

  it("mod+comma opens settings", () => {
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    useViewStore.setState({ view: "connections", leaveGuard: null });
    dispatch({ key: ",", [MOD]: true });
    expect(useViewStore.getState().view).toBe("settings");
    useViewStore.setState({ view: "connections" });
  });

  it("mod+shift+enter maximizes the pane the keyboard was last in, and back", () => {
    const p = (sessionId: string) => ({ sessionId, connectionName: sessionId });
    useViewStore.setState({ view: "terminals" });
    useTerminalsStore.setState({ tabs: [{ id: "t", panes: [p("a"), p("b")], focusedPaneId: "a" }], activeTabId: "t" });
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    dispatch({ key: "Enter", shiftKey: true, [MOD]: true });
    expect(useTerminalsStore.getState().tabs[0].maximizedPaneId).toBe("a");
    dispatch({ key: "Enter", shiftKey: true, [MOD]: true });
    expect(useTerminalsStore.getState().tabs[0].maximizedPaneId).toBeUndefined();
    useViewStore.setState({ view: "connections" });
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
  });

  it("mod+1 to mod+9 select the matching terminal tab", () => {
    const selectTabByIndex = vi.fn();
    const original = useTerminalsStore.getState().selectTabByIndex;
    useTerminalsStore.setState({ selectTabByIndex });
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    dispatch({ key: "1", [MOD]: true });
    dispatch({ key: "9", [MOD]: true });
    expect(selectTabByIndex.mock.calls).toEqual([[0], [8]]);
    useTerminalsStore.setState({ selectTabByIndex: original });
  });

  it("selects a tab from the digit key on a layout where it types something else", () => {
    const selectTabByIndex = vi.fn();
    const original = useTerminalsStore.getState().selectTabByIndex;
    useTerminalsStore.setState({ selectTabByIndex });
    renderHook(() => useGlobalShortcuts(TABLE_SHORTCUTS));
    // AZERTY: the 1 and 9 keys type "&" and "ç" without Shift.
    dispatch({ key: "&", code: "Digit1", [MOD]: true });
    dispatch({ key: "ç", code: "Digit9", [MOD]: true });
    expect(selectTabByIndex.mock.calls).toEqual([[0], [8]]);
    useTerminalsStore.setState({ selectTabByIndex: original });
  });

  it("mod+1 changes no tab behind a form the user keeps editing", () => {
    const tab = (id: string) => ({ id, panes: [] });
    useTerminalsStore.setState({ tabs: [tab("t1"), tab("t2")], activeTabId: "t1" });
    let leave: (() => void) | null = null;
    useViewStore.setState({ view: "settings", leaveGuard: (proceed) => { leave = proceed; } });
    useTerminalsStore.getState().selectTabByIndex(1);
    expect(leave).not.toBeNull();
    expect(useTerminalsStore.getState().activeTabId).toBe("t1");
    leave!();
    expect(useViewStore.getState().view).toBe("terminals");
    expect(useTerminalsStore.getState().activeTabId).toBe("t2");
    useViewStore.setState({ view: "connections", leaveGuard: null });
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
  });

  it("runs no shortcut while a centred confirmation is open", () => {
    const handler = vi.fn();
    renderHook(() => useGlobalShortcuts({ "mod+k": handler }));
    const props = { onOpenChange: () => {}, title: "Close terminal?", description: "d", onConfirm: () => {} };
    const view = render(<ConfirmDialog open {...props} />);
    dispatch({ key: "k", [MOD]: true });
    expect(handler).not.toHaveBeenCalled();
    view.unmount();
    dispatch({ key: "k", [MOD]: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("lets a map passed to the hook override a table row", () => {
    const override = vi.fn();
    renderHook(() => useGlobalShortcuts({ ...TABLE_SHORTCUTS, "mod+k": override }));
    useDialogsStore.getState().setPickerOpen(false);
    dispatch({ key: "k", [MOD]: true });
    expect(override).toHaveBeenCalledTimes(1);
    expect(useDialogsStore.getState().pickerOpen).toBe(false);
  });
});
