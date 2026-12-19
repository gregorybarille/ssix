import { expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { useGitSyncStore } from "@/store/useGitSyncStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@/store/reloadSavedData", () => ({ reloadSavedData: async () => {} }));
const invokeMock = vi.mocked(invoke);

it("a status read that ends during Apply leaves the panel busy", async () => {
  let finishApply!: (v: unknown) => void;
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "git_sync_apply") return new Promise((done) => (finishApply = done));
    if (command === "git_sync_status") return { configured: true, has_local_changes: false, has_remote_changes: false, ahead: 0, behind: 0, incoming: 0 };
    throw new Error(command);
  });
  useGitSyncStore.setState({ incoming: { token: "t", changes: [] } as never, isLoading: false });
  const apply = useGitSyncStore.getState().applyIncoming([]);
  expect(useGitSyncStore.getState().isLoading).toBe(true);
  // useGitSyncStatusRefresh: saved data changed meanwhile
  await useGitSyncStore.getState().fetchStatus();
  // Apply still running: the panel's buttons read isLoading
  expect(useGitSyncStore.getState().isLoading).toBe(true);
  finishApply({ name: "b" });
  expect(await apply).toBe(true);
  expect(useGitSyncStore.getState().isLoading).toBe(false);
});
