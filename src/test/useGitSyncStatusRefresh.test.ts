import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { useGitSyncStatusRefresh } from "@/hooks/useGitSyncStatusRefresh";
import { useSettingsStore } from "@/store/useSettingsStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const STATUS = { configured: true, has_local_changes: false, has_remote_changes: false, ahead: 0, behind: 0, changed_files: [] };

describe("useGitSyncStatusRefresh", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useSettingsStore.setState({ loaded: true });
  });

  it("asks for the status only once the new repository is saved", async () => {
    const order: string[] = [];
    let finishSave!: () => void;
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      order.push(command);
      if (command === "git_sync_status") return STATUS;
      if (command === "save_settings") {
        await new Promise<void>((resolve) => (finishSave = resolve));
        order.push("saved");
        return (args as { settings: unknown }).settings;
      }
      throw new Error(`unexpected ${command}`);
    });
    renderHook(() => useGitSyncStatusRefresh());
    await waitFor(() => expect(order).toEqual(["git_sync_status"]));

    const settings = useSettingsStore.getState().settings;
    let save!: Promise<void>;
    act(() => {
      save = useSettingsStore.getState().saveSettings({ ...settings, git_sync_repo_path: "/new/repo" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    finishSave();
    await act(() => save);
    await waitFor(() => expect(order).toEqual(["git_sync_status", "save_settings", "saved", "git_sync_status"]));
  });
});
