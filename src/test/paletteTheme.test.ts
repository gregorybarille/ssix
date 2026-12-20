import { describe, expect, it, vi } from "vitest";
import { paletteCommands } from "@/services/commands";
import { useSettingsStore } from "@/store/useSettingsStore";

describe("the palette's theme action", () => {
  // The list is built when the palette opens; a setting saved after must not be sent back.
  it("keeps a setting changed after the palette opened", () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const settings = useSettingsStore.getState().settings;
    useSettingsStore.setState({ settings: { ...settings, theme: "dark", auto_copy_selection: true }, saveSettings });
    const theme = paletteCommands().find((command) => command.id === "theme")!;
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, auto_copy_selection: false } });
    theme.run();
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ theme: "light", auto_copy_selection: false }));
  });
});
