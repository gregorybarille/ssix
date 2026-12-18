import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGitSyncPullOnStart } from "@/hooks/useGitSyncStatusRefresh";
import { invoke } from "@/lib/tauri";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useToastStore } from "@/store/useToastStore";
import { useViewStore } from "@/store/useViewStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const pulls = () => invokeMock.mock.calls.filter(([command]) => command === "git_sync_pull");
const toast = () => useToastStore.getState().toast;

/** The app starts: the hook is there before the settings are. */
function start(settings: { git_sync_pull_on_start: boolean; git_sync_repo_path?: string }) {
  useSettingsStore.setState((s) => ({ loaded: false, settings: { ...s.settings, ...settings } }));
  const { rerender } = renderHook(() => useGitSyncPullOnStart());
  expect(pulls()).toHaveLength(0);
  useSettingsStore.setState({ loaded: true });
  rerender();
}

function pullAnswers(answer: () => unknown) {
  invokeMock.mockImplementation(async (command: string) => (command === "git_sync_pull" ? answer() : []));
}

describe("useGitSyncPullOnStart", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useToastStore.setState({ toast: null });
  });

  it("pulls once when it is on, and says what came in", async () => {
    pullAnswers(() => ({ steps: ["Pulled 2 commits"], at_risk: [], incoming: 0 }));
    start({ git_sync_pull_on_start: true, git_sync_repo_path: "/repo" });
    await waitFor(() => expect(toast()).toMatchObject({ kind: "success", message: "Git Sync: Pulled 2 commits" }));
    useSettingsStore.setState({ loaded: false });
    useSettingsStore.setState({ loaded: true });
    expect(pulls()).toHaveLength(1);
    // Nobody started it: git's questions are not asked.
    expect(pulls()[0][1]).toEqual({ ask: false });
  });

  it("says nothing when there was nothing to pull", async () => {
    pullAnswers(() => ({ steps: [], at_risk: [], incoming: 0 }));
    start({ git_sync_pull_on_start: true, git_sync_repo_path: "/repo" });
    await waitFor(() => expect(pulls()).toHaveLength(1));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("git_sync_status"));
    expect(toast()).toBeNull();
  });

  it("says why it could not, files with edits it would lose included", async () => {
    pullAnswers(() => ({ steps: [], at_risk: ["notes.txt"], incoming: 0 }));
    start({ git_sync_pull_on_start: true, git_sync_repo_path: "/repo" });
    await waitFor(() => expect(toast()).toMatchObject({ kind: "error" }));
    expect(toast()!.message).toContain("notes.txt");
  });

  it("offers to review what came in, and opens nothing by itself", async () => {
    pullAnswers(() => ({ steps: ["Pulled 1 commit"], at_risk: [], incoming: 2 }));
    start({ git_sync_pull_on_start: true, git_sync_repo_path: "/repo" });
    await waitFor(() => expect(toast()?.message).toBe("Git Sync: 2 changes from another computer"));
    expect(invokeMock).not.toHaveBeenCalledWith("git_sync_incoming");
    toast()!.action!.run();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("git_sync_incoming"));
    expect(useViewStore.getState().view).toBe("git_sync");
  });

  it("leaves the repository alone when it is off, or there is none", () => {
    start({ git_sync_pull_on_start: false, git_sync_repo_path: "/repo" });
    start({ git_sync_pull_on_start: true, git_sync_repo_path: undefined });
    expect(pulls()).toHaveLength(0);
  });
});
