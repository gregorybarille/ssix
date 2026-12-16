import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { gitSyncSummary, useGitSyncStore } from "@/store/useGitSyncStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const STATUS = { configured: true, has_local_changes: true, has_remote_changes: true, ahead: 0, behind: 1, incoming: 0 };
const runResult = (at_risk: string[]) => ({
  steps: at_risk.length ? [] : ["Pulled 1 commit from origin/main"],
  at_risk,
  incoming: 0,
});
const README = ".ssix-sync/README.md";

function answerRun(at_risk: string[]) {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "git_sync_run") return runResult(at_risk);
    if (command === "git_sync_status") return STATUS;
    throw new Error(`unexpected ${command}`);
  });
}

const called = (command: string) => invokeMock.mock.calls.some(([name]) => name === command);

describe("useGitSyncStore agreement", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useGitSyncStore.setState({ atRisk: [], rerunAgreed: null, actionOutput: null, error: null });
  });

  describe("Sync", () => {
    const start = () => useGitSyncStore.getState().runSync();
    const command = "git_sync_run";
    const input = (agreed: string[]) => ({ agreed });

    it("does not agree to anything by itself", async () => {
      answerRun([]);
      await start();
      expect(invokeMock).toHaveBeenCalledWith(command, { input: input([]) });
      const statusCalls = invokeMock.mock.calls.filter(([name]) => name === "git_sync_status");
      expect(statusCalls).toHaveLength(1);
    });

    it("waits for an answer", async () => {
      answerRun([README]);
      await start();
      const state = useGitSyncStore.getState();
      expect(state.atRisk).toEqual([README]);
      expect(state.actionOutput).toBeNull();
      expect(state.error).toBeNull();
      expect(called("git_sync_status")).toBe(true);
    });

    it("confirming reruns the same action with the listed files, then clears the question", async () => {
      answerRun([README]);
      await start();
      answerRun([]);
      await useGitSyncStore.getState().confirmAtRisk();
      expect(invokeMock).toHaveBeenCalledWith(command, { input: input([README]) });
      const state = useGitSyncStore.getState();
      expect(state.atRisk).toEqual([]);
      expect(state.actionOutput).toBeTruthy();
    });

    it("a rerun that finds another file asks again about all of them", async () => {
      answerRun([README]);
      await start();
      answerRun([README, ".ssix-sync/data.json"]);
      await useGitSyncStore.getState().confirmAtRisk();
      expect(useGitSyncStore.getState().atRisk).toEqual([README, ".ssix-sync/data.json"]);
    });
  });

  it("declining calls nothing and leaves no question or error", () => {
    useGitSyncStore.setState({ atRisk: [README], rerunAgreed: vi.fn() });
    useGitSyncStore.getState().declineAtRisk();
    const state = useGitSyncStore.getState();
    expect(state.atRisk).toEqual([]);
    expect(state.rerunAgreed).toBeNull();
    expect(state.error).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("says so when there was nothing to do", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "git_sync_run" ? { steps: [], at_risk: [], incoming: 0 } : STATUS,
    );
    await useGitSyncStore.getState().runSync();
    expect(useGitSyncStore.getState().actionOutput).toBe("Everything is up to date.");
  });
});

describe("useGitSyncStore busy flag", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("stays busy through a sync while a status refresh ends", async () => {
    let finishSync!: () => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_run") {
        await new Promise<void>((resolve) => (finishSync = resolve));
        return runResult([]);
      }
      if (command === "git_sync_status") return STATUS;
        throw new Error(`unexpected ${command}`);
    });
    const syncing = useGitSyncStore.getState().runSync();
    await useGitSyncStore.getState().fetchStatus();
    expect(useGitSyncStore.getState().isLoading).toBe(true);
    finishSync();
    await syncing;
    expect(useGitSyncStore.getState().isLoading).toBe(false);
  });

  it("keeps only the latest answer when two requests cross", async () => {
    let answerFirst!: (value: unknown) => void;
    invokeMock.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
    invokeMock.mockImplementationOnce(async () => []);
    invokeMock.mockImplementation(async (command: string) =>
      command === "git_sync_changes" ? [{ list: "connections", name: "new", change: "added", fields: [] }] : [],
    );
    useGitSyncStore.setState({ status: { ...STATUS, configured: true } });
    const first = useGitSyncStore.getState().fetchChanges();
    await useGitSyncStore.getState().fetchChanges();
    answerFirst([{ list: "connections", name: "old", change: "added", fields: [] }]);
    await first;
    expect(useGitSyncStore.getState().changedItems).toContain("connections/new");
  });

  it("fetches the changes and history only for a configured repository, and drops them on failure", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_changes") return [{ list: "connections", name: "web", change: "changed", fields: [] }];
      if (command === "git_sync_history") return [];
      throw new Error(`unexpected ${command}`);
    });
    useGitSyncStore.setState({ status: { ...STATUS, configured: true }, error: null });
    await useGitSyncStore.getState().fetchChanges();
    expect(useGitSyncStore.getState().changedItems).toContain("connections/web");

    invokeMock.mockRejectedValue(new Error("no repository"));
    await useGitSyncStore.getState().fetchChanges();
    expect(useGitSyncStore.getState().changes).toEqual([]);
    expect(useGitSyncStore.getState().changesError).toBe("no repository");
    expect(useGitSyncStore.getState().error).toBeNull();

    invokeMock.mockClear();
    useGitSyncStore.setState({ status: { ...STATUS, configured: false } });
    await useGitSyncStore.getState().fetchChanges();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

it("says what waits in the words of the page", () => {
  const changes = [{ list: "connections", name: "web", change: "added" as const, fields: [] }];
  const status = { ...STATUS, ahead: 1, behind: 2, incoming: 1 };
  expect(gitSyncSummary({ status, changes })).toBe("1 pulled change to review, 1 change to send, 1 commit to send, 2 commits to receive");
});
