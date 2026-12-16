import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TerminalLook } from "@/components/settings/TerminalLook";
import type { AppSettings } from "@/types";

// What Radix Select calls and jsdom does not have.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const settings = { theme: "dark", font_family: "Fira Code", font_size: 14 } as AppSettings;
const show = (partial: Partial<AppSettings> = {}) => {
  const applySettings = vi.fn();
  render(
    <TerminalLook form={{ ...settings, ...partial }} errors={{}} applySettings={applySettings} commitTextSettings={vi.fn()} />,
  );
  return applySettings;
};
const pick = async (testId: string, name: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByTestId(testId));
  await user.click(await screen.findByRole("option", { name }));
};
const preview = () => screen.getByRole("img", { name: "Preview of a terminal" });

describe("the terminals' look in Settings", () => {
  it("follows the app until something is picked", async () => {
    const applySettings = show();
    expect(screen.getByTestId("settings-terminal-font-family")).toHaveTextContent("Same as the app");
    expect(screen.getByTestId("settings-terminal-font-size")).toHaveTextContent("Same as the app");
    expect(screen.getByTestId("settings-terminal-color-scheme")).toHaveTextContent("Follow the app theme");
    expect(preview().style.fontFamily).toContain("Fira Code");

    await pick("settings-terminal-font-family", "Hack");
    expect(applySettings).toHaveBeenLastCalledWith({ terminal_font_family: "Hack" });
    await pick("settings-terminal-font-size", "18px");
    expect(applySettings).toHaveBeenLastCalledWith({ terminal_font_size: 18 });
    await pick("settings-terminal-color-scheme", "Nord");
    expect(applySettings).toHaveBeenLastCalledWith({ terminal_color_scheme: "nord" });
  });

  it("previews what is chosen, and goes back to the app's", async () => {
    const applySettings = show({ terminal_font_family: "Hack", terminal_font_size: 18, terminal_color_scheme: "dracula" });
    expect(preview()).toHaveStyle({ fontSize: "18px", backgroundColor: "#282a36" });
    expect(preview().style.fontFamily).toContain("Hack");
    await pick("settings-terminal-color-scheme", "Follow the app theme");
    expect(applySettings).toHaveBeenLastCalledWith({ terminal_color_scheme: undefined });
  });
});
