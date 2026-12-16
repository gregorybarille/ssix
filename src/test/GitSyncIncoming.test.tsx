import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GitSyncIncomingPanel } from "@/components/views/GitSyncIncomingPanel";
import { invoke } from "@/lib/tauri";
import { useGitSyncStore } from "@/store/useGitSyncStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const item = (name: string, change = "changed") => ({ list: "connections", name, change, fields: [] });
const INCOMING = {
  token: "t1",
  changes: [
    { key: "connections/web", item: item("web"), both_changed: true, notes: [] },
    { key: "connections/db", item: item("db", "removed"), both_changed: true, notes: [] },
    { key: "connections/new", item: item("new", "added"), both_changed: false, notes: ["Its proxy command runs on this computer: nc"] },
  ],
};
/** What waits, until it is applied. */
let waiting: number;
let applyFails: boolean;
const calls = (command: string) => invokeMock.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  waiting = 3;
  applyFails = false;
  invokeMock.mockReset().mockImplementation(async (command: string) => {
    if (command === "git_sync_run") return { steps: [], at_risk: [], incoming: waiting };
    if (command === "git_sync_incoming") return INCOMING;
    if (command === "git_sync_status") return { configured: true, incoming: waiting };
    if (command === "git_sync_apply") {
      if (applyFails) throw { code: "other", message: "changed since this list was made" };
      waiting = 0;
      return { name: "ssix-backup-1.zip" };
    }
    return [];
  });
  useGitSyncStore.setState({ incoming: null, incomingError: null, rerunApplied: null, error: null, isLoading: false, atRisk: [] });
});

const rowOf = (name: string) =>
  screen.getAllByTestId("git-sync-incoming-item").find((row) => row.dataset.name === name)!;

describe("changes pulled from Git", () => {
  it("shows what a new item holds", async () => {
    const added = { ...item("new", "added"), fields: [{ field: "host", restored: "10.0.0.9", secret: false }] };
    useGitSyncStore.setState({
      incoming: { token: "t", changes: [{ key: "connections/new", item: added, both_changed: false, notes: [] }] } as never,
    });
    render(<GitSyncIncomingPanel />);
    expect(rowOf("new")).toHaveTextContent("host10.0.0.9");
    expect(rowOf("new")).not.toHaveTextContent("not set");
  });

  it("stops a Sync to show them, and goes on with it once they are applied", async () => {
    render(<GitSyncIncomingPanel />);
    await useGitSyncStore.getState().runSync();
    await screen.findByTestId("git-sync-incoming");
    expect(rowOf("new")).toHaveTextContent("Its proxy command runs on this computer: nc");
    // This computer's version unless another is picked.
    expect(within(rowOf("web")).getByTestId("git-sync-incoming-here")).toBeChecked();
    expect(within(rowOf("db")).getByTestId("git-sync-incoming-there")).toHaveTextContent("Delete");
    fireEvent.click(within(rowOf("web")).getByTestId("git-sync-incoming-there"));
    fireEvent.click(screen.getByTestId("git-sync-incoming-apply"));

    await waitFor(() => expect(calls("git_sync_run")).toHaveLength(2));
    expect(invokeMock).toHaveBeenCalledWith("git_sync_apply", {
      input: { past: undefined, token: "t1", take: ["connections/web"] },
    });
    // The screens show what came in.
    expect(calls("get_connections")).toHaveLength(1);
    expect(calls("get_snippets")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByTestId("git-sync-incoming")).toBeNull());
  });

  it("changes nothing on Cancel, and forgets the Sync", async () => {
    render(<GitSyncIncomingPanel />);
    await useGitSyncStore.getState().runSync();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(calls("git_sync_apply")).toHaveLength(0);
    expect(useGitSyncStore.getState()).toMatchObject({ incoming: null, rerunApplied: null });
  });

  it("says why it was refused, with the list as it is now", async () => {
    applyFails = true;
    render(<GitSyncIncomingPanel />);
    await useGitSyncStore.getState().reviewIncoming();
    fireEvent.click(await screen.findByTestId("git-sync-incoming-apply"));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed since this list was made");
    expect(calls("git_sync_incoming")).toHaveLength(2);
    expect(screen.getByTestId("git-sync-incoming-apply")).toBeEnabled();
  });

  it("answers for all of them at once, and one can still differ", async () => {
    render(<GitSyncIncomingPanel />);
    await useGitSyncStore.getState().reviewIncoming();
    fireEvent.click(await screen.findByTestId("git-sync-incoming-all-there"));
    expect(within(rowOf("web")).getByTestId("git-sync-incoming-there")).toBeChecked();
    expect(within(rowOf("db")).getByTestId("git-sync-incoming-there")).toBeChecked();
    fireEvent.click(within(rowOf("db")).getByTestId("git-sync-incoming-here"));
    expect(screen.getByTestId("git-sync-incoming-all-there")).not.toBeChecked();
    expect(screen.getByTestId("git-sync-incoming-all-here")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("git-sync-incoming-apply"));
    await waitFor(() => expect(calls("git_sync_apply")).toHaveLength(1));
    expect(calls("git_sync_apply")[0][1]).toMatchObject({ input: { take: ["connections/web"] } });
  });

  it("undoes a commit from the same panel, and sends nothing by itself", async () => {
    const commit = { hash: "a".repeat(40), subject: "sync: add web", author: "me", date: "2026-12-14T10:00:00Z", first: false };
    const past = { action: "undo", commit: commit.hash };
    render(<GitSyncIncomingPanel />);
    await useGitSyncStore.getState().reviewGoBack({ action: "undo", commit });
    expect(await screen.findByText('Undo "sync: add web"')).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("git_sync_incoming", { past });
    expect(within(rowOf("web")).getByTestId("git-sync-incoming-there")).toHaveTextContent("Undo");
    fireEvent.click(screen.getByTestId("git-sync-incoming-apply"));
    await waitFor(() => expect(calls("git_sync_apply")).toHaveLength(1));
    expect(calls("git_sync_apply")[0][1]).toEqual({ input: { past, token: "t1", take: [] } });
    await waitFor(() => expect(useGitSyncStore.getState().actionOutput).toMatch(/Undid "sync: add web".*ssix-backup-1\.zip/));
    expect(calls("git_sync_run")).toHaveLength(0);
    expect(useGitSyncStore.getState().goBack).toBeNull();
  });
});
