import { describe, it, expect, vi, beforeAll } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HighlightRules } from "@/components/settings/HighlightRules";
import { DEFAULT_HIGHLIGHT_RULES, HIGHLIGHT_RULES_MAX, highlightWordError } from "@/lib/settingsValidation";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { AppSettings, HighlightRule } from "@/types";

function setup(highlight_rules: HighlightRule[]) {
  const applySettings = vi.fn();
  const form = { ...useSettingsStore.getState().settings, highlight_rules } as AppSettings;
  render(
    <HighlightRules form={form} errors={{}} applySettings={applySettings} commitTextSettings={vi.fn()} />,
  );
  return applySettings;
}

/** Radix Select opens on Enter; a click needs pointer capture, which jsdom lacks. */
function choose(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: option }));
}

describe("Settings › Highlighted words", () => {
  beforeAll(() => {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  });

  it("adds a trimmed word in the chosen colour", async () => {
    const user = userEvent.setup();
    const applySettings = setup([{ word: "error", color: "red" }]);
    await user.type(screen.getByTestId("settings-highlight-word"), "  permission denied ");
    choose(screen.getByTestId("settings-highlight-color"), "Yellow");
    await user.click(screen.getByTestId("settings-highlight-add"));
    expect(applySettings).toHaveBeenCalledWith({
      highlight_rules: [
        { word: "error", color: "red" },
        { word: "permission denied", color: "yellow" },
      ],
    });
    expect(screen.getByTestId("settings-highlight-word")).toHaveValue("");
  });

  it("refuses an empty or repeated word under the field, before any save", async () => {
    const user = userEvent.setup();
    const applySettings = setup([{ word: "error", color: "red" }]);
    const field = screen.getByTestId("settings-highlight-word");
    expect(screen.getByTestId("settings-highlight-add")).toBeDisabled();
    await user.type(field, "{Enter}");
    expect(screen.getByTestId("settings-highlight-error")).toHaveTextContent("Type a word to highlight.");
    await user.type(field, "ERROR{Enter}");
    expect(screen.getByTestId("settings-highlight-error")).toHaveTextContent('"ERROR" is already highlighted.');
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(applySettings).not.toHaveBeenCalled();
    // Removing the word it repeats takes the error away.
    await user.click(screen.getByRole("button", { name: "Stop highlighting error" }));
    expect(screen.queryByTestId("settings-highlight-error")).toBeNull();
  });

  it("leaves the Enter that picks an input method's candidate alone", () => {
    const applySettings = setup([]);
    const field = screen.getByTestId("settings-highlight-word");
    fireEvent.change(field, { target: { value: "にほん" } });
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229, isComposing: true });
    expect(applySettings).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(applySettings).toHaveBeenCalledWith({ highlight_rules: [{ word: "にほん", color: "red" }] });
  });

  it("changes a word's colour and removes a word", async () => {
    const user = userEvent.setup();
    const applySettings = setup([
      { word: "error", color: "red" },
      { word: "ok", color: "green" },
    ]);
    choose(screen.getAllByTestId("settings-highlight-rule-color")[1], "Cyan");
    expect(applySettings).toHaveBeenLastCalledWith({
      highlight_rules: [
        { word: "error", color: "red" },
        { word: "ok", color: "cyan" },
      ],
    });
    await user.click(screen.getByRole("button", { name: "Stop highlighting error" }));
    expect(applySettings).toHaveBeenLastCalledWith({ highlight_rules: [{ word: "ok", color: "green" }] });
  });

  it("removes a word from its row's menu, as its ✕ does", () => {
    const applySettings = setup([
      { word: "error", color: "red" },
      { word: "ok", color: "green" },
    ]);
    const [, ok] = screen.getAllByTestId("settings-highlight-rule");
    fireEvent.contextMenu(ok);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Remove"]);
    fireEvent.click(screen.getByTestId("settings-highlight-menu-remove"));
    // Not over its open colour list.
    fireEvent.keyDown(screen.getAllByTestId("settings-highlight-rule-color")[0], { key: "Enter" });
    fireEvent.contextMenu(screen.getByRole("option", { name: "Cyan" }));
    expect(screen.queryByRole("menu")).toBeNull();
    return waitFor(() =>
      expect(applySettings).toHaveBeenLastCalledWith({ highlight_rules: [{ word: "error", color: "red" }] }),
    );
  });

  it("adds back only the default words the list lacks", async () => {
    const user = userEvent.setup();
    const kept = { word: "ERROR", color: "blue" as const };
    const applySettings = setup([kept]);
    await user.click(screen.getByTestId("settings-highlight-defaults"));
    const saved = applySettings.mock.calls[0][0].highlight_rules as HighlightRule[];
    expect(saved[0]).toEqual(kept);
    expect(saved.slice(1)).toEqual(DEFAULT_HIGHLIGHT_RULES.filter((r) => r.word !== "error"));
  });

  it("greys the default words out when the list has them all", () => {
    setup(DEFAULT_HIGHLIGHT_RULES);
    expect(screen.getByTestId("settings-highlight-defaults")).toBeDisabled();
  });

  it("turns timestamps off", async () => {
    const user = userEvent.setup();
    const applySettings = setup([]);
    await user.click(screen.getByTestId("settings-highlight-timestamps"));
    expect(applySettings).toHaveBeenCalledWith({ highlight_timestamps: false });
  });

  // The cases of `highlight_rules_the_form_cannot_make_are_refused_and_dropped_on_load`.
  it("refuses what the backend refuses", () => {
    expect(highlightWordError("error", [])).toBeUndefined();
    expect(highlightWordError("x".repeat(64), [])).toBeUndefined();
    expect(highlightWordError("x".repeat(65), [])).toMatch(/at most 64/);
    expect(highlightWordError("a\u0007b", [])).toMatch(/control/);
    const full = Array.from({ length: HIGHLIGHT_RULES_MAX }, (_, i) => ({ word: `w${i}`, color: "red" as const }));
    expect(highlightWordError("one more", full)).toMatch(/At most 50/);
  });
});
