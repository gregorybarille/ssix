import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { useGitSyncStatusRefresh } from "@/hooks/useGitSyncStatusRefresh";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const STATUS = { configured: true, has_local_changes: false, has_remote_changes: false, ahead: 0, behind: 0, changed_files: [], unexported_files: [] };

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

  it("asks again when only a connection's tags change", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_status") return STATUS;
      throw new Error(`unexpected ${command}`);
    });
    const conn = { id: "c1", name: "web", host: "h", port: 22, type: "direct", verbosity: 0, tags: [] };
    useConnectionsStore.setState({ connections: [conn] as never });
    renderHook(() => useGitSyncStatusRefresh());
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    act(() => {
      useConnectionsStore.setState({ connections: [{ ...conn, tags: ["prod"] }] as never });
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
  });

  it("asks nothing when a list is fetched again unchanged", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_status") return STATUS;
      throw new Error(`unexpected ${command}`);
    });
    const conn = { id: "c2", name: "db", host: "h", port: 22, type: "direct", verbosity: 0, tags: [] };
    useConnectionsStore.setState({ connections: [conn] as never });
    renderHook(() => useGitSyncStatusRefresh());
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    act(() => {
      useConnectionsStore.setState({ connections: [{ ...conn }] as never });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
