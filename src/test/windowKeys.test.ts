import { describe, expect, it } from "vitest";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { windowKeys } from "@/components/terminal/windowKeys";
import { NEXT_TAB_COMBO, PREVIOUS_TAB_COMBO } from "@/hooks/useGlobalShortcuts";

const ctx = {} as TerminalExtensionContext;
const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
const mac = NEXT_TAB_COMBO.startsWith("mod+shift");
const mod = (init: KeyboardEventInit): KeyboardEventInit => (mac ? { ...init, metaKey: true } : { ...init, ctrlKey: true });

describe("windowKeys", () => {
  it("keeps next and previous tab from the terminal, so the window gets them", () => {
    const next = mac ? mod({ key: "]", code: "BracketRight", shiftKey: true }) : mod({ key: "Tab" });
    const previous = mac ? mod({ key: "[", code: "BracketLeft", shiftKey: true }) : mod({ key: "Tab", shiftKey: true });
    expect(PREVIOUS_TAB_COMBO).not.toBe(NEXT_TAB_COMBO);
    expect(windowKeys.onKey!(ctx, key(next))).toBe(false);
    expect(windowKeys.onKey!(ctx, key(previous))).toBe(false);
  });

  it("keeps the split shortcuts from the terminal", () => {
    expect(windowKeys.onKey!(ctx, key(mod({ key: "E", shiftKey: true })))).toBe(false);
    expect(windowKeys.onKey!(ctx, key(mod({ key: "O", shiftKey: true })))).toBe(false);
    expect(windowKeys.onKey!(ctx, key(mod({ key: "B", shiftKey: true })))).toBe(false);
    expect(windowKeys.onKey!(ctx, key(mod({ key: "Enter", shiftKey: true })))).toBe(false);
  });

  it("keeps the menu keys from the terminal, for its menu, but not Shift+F10 with another key", () => {
    expect(windowKeys.onKey!(ctx, key({ key: "ContextMenu" }))).toBe(false);
    expect(windowKeys.onKey!(ctx, key({ key: "F10", shiftKey: true }))).toBe(false);
    expect(windowKeys.onKey!(ctx, key({ key: "F10", shiftKey: true, ctrlKey: true }))).toBeUndefined();
    expect(windowKeys.onKey!(ctx, key({ key: "F10" }))).toBeUndefined();
  });

  it("leaves every other key to the terminal", () => {
    expect(windowKeys.onKey!(ctx, key({ key: "Tab" }))).toBeUndefined();
    expect(windowKeys.onKey!(ctx, key({ key: "e", ctrlKey: true }))).toBeUndefined();
    expect(windowKeys.onKey!(ctx, key({ key: "a" }))).toBeUndefined();
  });
});
