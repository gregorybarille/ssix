import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TagColorDialog } from "@/components/connections/TagColorDialog";
import { invoke } from "@/lib/tauri";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { AppSettings } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

describe("TagColorDialog", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (_command, args) => (args as { settings: AppSettings }).settings);
    act(() =>
      useSettingsStore.setState((s) => ({
        loaded: true,
        settings: { ...s.settings, tag_colors: [{ tag: "prod", color: "red" }] },
      })),
    );
  });

  it("opens on the tag's colour and saves the one picked", async () => {
    const onClose = vi.fn();
    render(<TagColorDialog tag="Prod" onClose={onClose} />);
    expect(screen.getByRole("radio", { name: "red" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "green" }));
    fireEvent.click(screen.getByTestId("tag-color-dialog-confirm"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(useSettingsStore.getState().settings.tag_colors).toEqual([{ tag: "prod", color: "green" }]);
  });

  it("None takes the tag's colour away", async () => {
    render(<TagColorDialog tag="prod" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /no color/i }));
    fireEvent.click(screen.getByTestId("tag-color-dialog-confirm"));
    await waitFor(() => expect(useSettingsStore.getState().settings.tag_colors).toEqual([]));
  });
});
