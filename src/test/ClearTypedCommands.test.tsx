import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ClearTypedCommands } from "@/components/common/ClearTypedCommands";
import { TerminalSection } from "@/components/settings/TerminalSection";
import { invoke } from "@/lib/tauri";
import { paletteCommands } from "@/services/commands";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const inPalette = () => paletteCommands().some((c) => c.id === "clear-typed-commands");

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(undefined);
  useTypedCommandsStore.setState({ commands: [], clearing: false });
});

it("forgets the typed commands once confirmed, and offers it only when there are some", async () => {
  const applySettings = vi.fn();
  render(
    <>
      <TerminalSection form={useSettingsStore.getState().settings} errors={{}} applySettings={applySettings} commitTextSettings={vi.fn()} />
      <ClearTypedCommands />
    </>,
  );
  const clear = screen.getByTestId("settings-typed-commands-clear");
  expect(clear).toBeDisabled();
  expect(inPalette()).toBe(false);
  useTypedCommandsStore.getState().changed({ command: "ls", connection_id: "a", by_hand: true });
  await waitFor(() => expect(clear).toBeEnabled());
  expect(inPalette()).toBe(true);
  fireEvent.click(clear);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByTestId("typed-commands-clear-dialog-confirm"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("clear_typed_commands"));
  fireEvent.click(screen.getByTestId("settings-suggest-commands"));
  expect(applySettings).toHaveBeenCalledWith({ suggest_commands: false });
});
