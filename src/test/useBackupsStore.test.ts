import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@/lib/tauri";
import { useBackupsStore } from "@/store/useBackupsStore";
import type { BackupInfo, BackupList } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const mockInvoke = vi.mocked(invoke);

const backup = (name: string): BackupInfo => ({
  name,
  created_at: 0,
  size: 1,
  reason: "manual",
  files: ["data.json"],
  error: null,
});

describe("useBackupsStore", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useBackupsStore.setState({ dir: "", backups: [], error: null, isLoading: false });
  });

  it("keeps a new backup when the list asked for on opening answers last", async () => {
    const old: BackupList = { dir: "/b", backups: [backup("old.zip")] };
    const fresh: BackupList = { dir: "/b", backups: [backup("new.zip"), backup("old.zip")] };
    let answerOpening!: (list: BackupList) => void;
    let lists = 0;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "create_backup") return backup("new.zip");
      lists += 1;
      // The first read, from the view opening, is answered only after the backup's own read.
      if (lists === 1) return new Promise<BackupList>((resolve) => (answerOpening = resolve));
      return fresh;
    });
    const opening = useBackupsStore.getState().fetchBackups();
    await useBackupsStore.getState().createBackup();
    expect(useBackupsStore.getState().backups.map((b) => b.name)).toEqual(["new.zip", "old.zip"]);
    answerOpening(old);
    await opening;
    expect(useBackupsStore.getState().backups.map((b) => b.name)).toEqual(["new.zip", "old.zip"]);
  });
});
