import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/tauri";
import { useGitSyncStore } from "@/store/useGitSyncStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const STATUS = { configured: true, has_local_changes: true, has_remote_changes: true, ahead: 0, behind: 1, changed_files: [], unexported_files: [] };
const runResult = (at_risk: string[]) => ({
  steps: at_risk.length ? ["Fetched origin"] : ["Pulled 1 commit(s) from origin/main"],
  output: { stdout: at_risk.length ? "" : "committed", stderr: "" },
  at_risk,
});
const README = ".ssix-sync/README.md";

function answerRun(at_risk: string[]) {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "git_sync_run" || command === "git_sync_commit") return runResult(at_risk);
    if (command === "git_sync_export_snapshot") {
      return { repo_path: "/repo", exported_files: at_risk.length ? [] : [README], at_risk };
    }
    if (command === "git_sync_status") return STATUS;
    if (command === "git_sync_diff") return { staged: "", unstaged: "", at_risk: [] };
    throw new Error(`unexpected ${command}`);
  });
}

const called = (command: string) => invokeMock.mock.calls.some(([name]) => name === command);

describe("useGitSyncStore agreement", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useGitSyncStore.setState({ atRisk: [], rerunAgreed: null, actionOutput: null, error: null });
  });

  // Each action that overwrites: the command it calls and its input, agreed or not.
  const ACTIONS = [
    {
      name: "Sync",
      start: () => useGitSyncStore.getState().runSync(),
      command: "git_sync_run",
      input: (agreed: string[]) => ({ agreed }),
    },
    {
      name: "Export",
      start: () => useGitSyncStore.getState().exportSnapshot(),
      command: "git_sync_export_snapshot",
      input: (agreed: string[]) => ({ agreed }),
    },
    {
      name: "Commit",
      start: () => useGitSyncStore.getState().commitSnapshot("my message"),
      command: "git_sync_commit",
      input: (agreed: string[]) => ({ message: "my message", agreed }),
    },
  ];

  describe.each(ACTIONS)("$name", ({ start, command, input }) => {
    it("does not agree to anything by itself", async () => {
      answerRun([]);
      await start();
      expect(invokeMock).toHaveBeenCalledWith(command, { input: input([]) });
      const statusCalls = invokeMock.mock.calls.filter(([name]) => name === "git_sync_status");
      expect(statusCalls).toHaveLength(1);
    });

    // git_sync_diff exports the files not in question, and Cancel promises nothing changed.
    it("waits for an answer without exporting anything", async () => {
      answerRun([README]);
      await start();
      const state = useGitSyncStore.getState();
      expect(state.atRisk).toEqual([README]);
      expect(state.actionOutput).toBeNull();
      expect(state.error).toBeNull();
      expect(called("git_sync_status")).toBe(true);
      expect(called("git_sync_diff")).toBe(false);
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
      expect(called("git_sync_diff")).toBe(true);
    });

    it("a rerun that finds another file asks again about all of them", async () => {
      answerRun([README]);
      await start();
      answerRun([README, ".ssix-sync/data.json"]);
      await useGitSyncStore.getState().confirmAtRisk();
      expect(useGitSyncStore.getState().atRisk).toEqual([README, ".ssix-sync/data.json"]);
      expect(called("git_sync_diff")).toBe(false);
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

  it("a refresh keeps what the backend held back, and asks nothing", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_diff") return { staged: "", unstaged: "edit", at_risk: [README] };
      if (command === "git_sync_status") return STATUS;
      throw new Error(`unexpected ${command}`);
    });
    await useGitSyncStore.getState().fetchDiff();
    const state = useGitSyncStore.getState();
    expect(state.diff.at_risk).toEqual([README]);
    expect(state.atRisk).toEqual([]);
  });
});

describe("useGitSyncStore busy flag", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("stays busy through an export while a status refresh ends", async () => {
    let finishExport!: () => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_export_snapshot") {
        await new Promise<void>((resolve) => (finishExport = resolve));
        return { repo_path: "/repo", exported_files: [README], at_risk: [] };
      }
      if (command === "git_sync_status") return STATUS;
      if (command === "git_sync_diff") return { staged: "", unstaged: "", at_risk: [] };
      throw new Error(`unexpected ${command}`);
    });
    const exporting = useGitSyncStore.getState().exportSnapshot();
    await useGitSyncStore.getState().fetchStatus();
    expect(useGitSyncStore.getState().isLoading).toBe(true);
    finishExport();
    await exporting;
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
    expect(useGitSyncStore.getState().changedConnections).toEqual(new Set(["new"]));
  });

  it("fetches the changes and history only for a configured repository, and drops them on failure", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_changes") return [{ list: "connections", name: "web", change: "changed", fields: [] }];
      if (command === "git_sync_history") return [];
      throw new Error(`unexpected ${command}`);
    });
    useGitSyncStore.setState({ status: { ...STATUS, configured: true }, error: null });
    await useGitSyncStore.getState().fetchChanges();
    expect(useGitSyncStore.getState().changedConnections).toEqual(new Set(["web"]));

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
