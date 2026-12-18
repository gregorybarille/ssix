import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { GitSyncView } from "@/components/views/GitSyncView";
import { invoke } from "@/lib/tauri";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useViewStore } from "@/store/useViewStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

describe("GitSyncView", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useGitSyncStore.setState({
      status: {
        configured: true,
        repo_path: "/tmp/repo",
        branch: "main",
        remote: "origin",
        has_local_changes: true,
        has_remote_changes: true,
        ahead: 1,
        behind: 2,
        incoming: 0,
      },
      changes: [],
      history: [],
      changesError: null,
      isLoading: false,
      actionOutput: null,
      error: null,
      fetchStatus: vi.fn().mockResolvedValue(undefined),
      runSync: vi.fn().mockResolvedValue(undefined),
      atRisk: [],
      rerunAgreed: null,
    });
  });

  it("says where it syncs and what waits, with one button", () => {
    render(<GitSyncView />);
    expect(screen.getByRole("heading", { name: "Git Sync" })).toBeInTheDocument();
    expect(screen.getByTestId("git-sync-repo-path")).toHaveTextContent("tmp/repo · main · origin");
    expect(screen.getByTestId("git-sync-commits")).toHaveTextContent("1 commit to send, 2 commits to receive");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("says that it only commits when the repository has no remote", () => {
    const { status } = useGitSyncStore.getState();
    useGitSyncStore.setState({ status: { ...status, remote: null } });
    render(<GitSyncView />);
    expect(screen.getByTestId("git-sync-repo-path")).toHaveTextContent("no remote");
    expect(screen.getByText("No changes to commit")).toBeInTheDocument();
  });

  it("reads the repository again on coming back to the window, not during a sync", () => {
    render(<GitSyncView />);
    const { fetchStatus } = useGitSyncStore.getState();
    fireEvent.focus(window);
    expect(fetchStatus).toHaveBeenCalledTimes(2);
    act(() => useGitSyncStore.setState({ isLoading: true }));
    fireEvent.focus(window);
    expect(fetchStatus).toHaveBeenCalledTimes(2);
  });

  it("offers to configure it when no repository is chosen, at the field to fill", () => {
    const { status } = useGitSyncStore.getState();
    useGitSyncStore.setState({ status: { ...status, configured: false } });
    render(<GitSyncView />);
    fireEvent.click(screen.getByTestId("git-sync-configure"));
    expect(useViewStore.getState()).toMatchObject({
      view: "settings",
      settingsTab: "sync",
      settingsField: "git-sync-repo-path",
    });
  });

  it("invokes the consolidated runSync action when Sync is clicked", async () => {
    const runSync = vi.fn().mockResolvedValue(undefined);
    useGitSyncStore.setState({ runSync });
    render(<GitSyncView />);
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    await waitFor(() => expect(runSync).toHaveBeenCalledTimes(1));
  });

  it("asks before losing edits, naming each file and what happens to it", () => {
    useGitSyncStore.setState({ atRisk: [".ssix-sync/README.md", ".ssix-sync/mine.txt"] });
    render(<GitSyncView />);
    const dialog = screen.getByTestId("git-sync-discard");
    expect(dialog).toHaveTextContent(".ssix-sync/README.md");
    expect(dialog).toHaveTextContent(".ssix-sync/mine.txt");
    expect(dialog).toHaveTextContent("have edits that will be overwritten or removed");
    expect(dialog).toHaveTextContent("as they are not committed");
  });

  it("shows no dialog while nothing is at risk", () => {
    render(<GitSyncView />);
    expect(screen.queryByTestId("git-sync-discard")).toBeNull();
  });

  it("confirming reruns the action with the listed files as the agreement", async () => {
    const rerunAgreed = vi.fn().mockImplementation(async () => {
      useGitSyncStore.setState({ atRisk: [] });
    });
    useGitSyncStore.setState({ rerunAgreed, atRisk: [".ssix-sync/README.md"] });
    render(<GitSyncView />);
    fireEvent.click(screen.getByTestId("git-sync-discard-confirm"));
    await waitFor(() => expect(screen.queryByTestId("git-sync-discard")).toBeNull());
    expect(rerunAgreed).toHaveBeenCalledTimes(1);
    expect(rerunAgreed).toHaveBeenCalledWith([".ssix-sync/README.md"]);
  });

  // ConfirmDialog closes itself after onConfirm: that must not answer the new question.
  it("asks again when the rerun finds a file that was not listed, and Cancel still declines", async () => {
    const rerunAgreed = vi.fn().mockImplementation(async () => {
      useGitSyncStore.setState({ atRisk: [".ssix-sync/README.md", ".ssix-sync/data.json"] });
    });
    useGitSyncStore.setState({ rerunAgreed, atRisk: [".ssix-sync/README.md"] });
    render(<GitSyncView />);
    fireEvent.click(screen.getByTestId("git-sync-discard-confirm"));
    await waitFor(() => expect(screen.getByTestId("git-sync-discard")).toHaveTextContent("data.json"));
    await waitFor(() => expect(screen.getByTestId("git-sync-discard-cancel")).toBeEnabled());
    expect(useGitSyncStore.getState().atRisk).toHaveLength(2);

    fireEvent.click(screen.getByTestId("git-sync-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("git-sync-discard")).toBeNull());
    expect(rerunAgreed).toHaveBeenCalledTimes(1);
  });

  it("cancelling closes the dialog without rerunning or an error", async () => {
    const rerunAgreed = vi.fn().mockResolvedValue(undefined);
    useGitSyncStore.setState({ rerunAgreed, atRisk: [".ssix-sync/README.md"] });
    render(<GitSyncView />);
    fireEvent.click(screen.getByTestId("git-sync-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("git-sync-discard")).toBeNull());
    expect(rerunAgreed).not.toHaveBeenCalled();
    expect(useGitSyncStore.getState().error).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed rerun keeps the question, and Cancel still declines it", async () => {
    const rerunAgreed = vi.fn().mockRejectedValue("git failed");
    useGitSyncStore.setState({ rerunAgreed, atRisk: [".ssix-sync/README.md"] });
    render(<GitSyncView />);
    fireEvent.click(screen.getByTestId("git-sync-discard-confirm"));
    await screen.findByTestId("git-sync-discard-error");
    fireEvent.click(screen.getByTestId("git-sync-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("git-sync-discard")).toBeNull());
  });

  /*
   * Every git operation runs against the
   * filesystem and possibly the network. AT users need:
   *  • A live region for the post-action info banner (actionOutput).
   *  • A separate live region for fatal errors that interrupts.
   *  • aria-busy on every toolbar button while isLoading.
   */
  it("actionOutput renders inside role=status + aria-live=polite", () => {
    useGitSyncStore.setState({ actionOutput: "Pulled 3 commits from origin/main" });
    render(<GitSyncView />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(status.textContent).toMatch(/Pulled 3 commits/);
  });

  it("error renders inside role=alert + aria-live=assertive", () => {
    useGitSyncStore.setState({ error: "remote: rejected" });
    render(<GitSyncView />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    expect(alert.textContent).toMatch(/remote: rejected/);
  });

  it("Sync toolbar button carries aria-busy while a sync is running", () => {
    // After collapsing the toolbar to a single bidirectional Sync action,
    // there is only one button to assert against — but the aria-busy
    // contract still matters: AT users need to know the action is in
    // flight before the result banner / error region updates.
    useGitSyncStore.setState({ isLoading: true });
    render(<GitSyncView />);
    const btn = screen.getByRole("button", { name: "Sync" });
    expect(btn).toHaveAttribute("aria-busy", "true");
  });

  const added = (list: string, name: string) => ({ list, name, change: "added" as const, fields: [] });

  it("gives one line to each kind of item, and the items on a click", () => {
    useGitSyncStore.setState({
      changes: [
        added("connections", "web-01"),
        { ...added("connections", "web-02"), change: "removed" },
        {
          list: "settings",
          name: "settings",
          change: "changed",
          fields: [{ field: "theme", now: "dark", restored: "light", secret: false }],
        },
      ],
    });
    render(<GitSyncView />);
    expect(screen.getByText("3 changes to send")).toBeInTheDocument();
    const rows = screen.getAllByTestId("git-sync-change");
    expect(rows.map((row) => row.textContent)).toEqual(["Connections1 added, 1 removed", "Settingschanged"]);
    const header = (row: HTMLElement) => within(row).getByRole("button");
    expect(header(rows[0])).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(header(rows[0]));
    expect(header(rows[0])).toHaveAttribute("aria-expanded", "true");
    const items = screen.getAllByTestId("git-sync-details-item");
    expect(items.map((el) => [el.dataset.name, el.dataset.change])).toEqual([["web-01", "added"], ["web-02", "removed"]]);
    expect(screen.getByText("Added")).toHaveClass("text-success");
    expect(screen.getByText("Removed")).toHaveClass("text-destructive");
    // Several can be open, and a second click closes one.
    fireEvent.click(header(rows[1]));
    expect(rows[1]).toHaveTextContent("dark → light");
    fireEvent.click(header(rows[0]));
    expect(screen.queryByText("web-01")).toBeNull();
    expect(rows[1]).toHaveTextContent("dark → light");
  });

  const commit = (n: number, first = false) => ({
    hash: String(n).repeat(40),
    subject: `sync: add web-${n}`,
    author: "me",
    date: "2026-12-14T10:00:00+01:00",
    first,
  });

  it("shows what a commit changed, and undoes or restores it from its menu", async () => {
    invokeMock.mockResolvedValue([added("connections", "web-2")]);
    const reviewGoBack = vi.fn();
    useGitSyncStore.setState({ history: [commit(2), commit(1, true)], reviewGoBack });
    render(<GitSyncView />);
    const rows = screen.getAllByTestId("git-sync-commit");
    expect(rows[0]).toHaveTextContent("sync: add web-2");
    fireEvent.click(within(rows[0]).getByRole("button", { expanded: false, name: /^sync: add web-2/ }));
    expect(await screen.findByTestId("git-sync-details-item")).toHaveTextContent("web-2");
    expect(invokeMock).toHaveBeenCalledWith("git_sync_commit_changes", { commit: commit(2).hash });

    const more = (row: HTMLElement) => fireEvent.click(within(row).getByTestId("git-sync-commit-more"));
    more(rows[0]);
    fireEvent.click(screen.getByTestId("git-sync-commit-undo"));
    await waitFor(() =>
      expect(reviewGoBack).toHaveBeenCalledWith({ action: "undo", commit: expect.objectContaining(commit(2)) }),
    );
    // Nothing came before the first: it can be gone back to, not undone.
    more(rows[1]);
    expect(screen.queryByTestId("git-sync-commit-undo")).toBeNull();
    fireEvent.click(screen.getByTestId("git-sync-commit-restore"));
    await waitFor(() =>
      expect(reviewGoBack).toHaveBeenLastCalledWith({ action: "restore", commit: expect.objectContaining(commit(1, true)) }),
    );
  });

  it("greys a commit's ⋯ out during a sync, when its menu would be empty", () => {
    invokeMock.mockResolvedValue([]);
    useGitSyncStore.setState({ history: [commit(2), commit(1, true)], isLoading: true });
    render(<GitSyncView />);
    for (const more of screen.getAllByTestId("git-sync-commit-more")) expect(more).toBeDisabled();
  });

  it("says why a commit could not be read", async () => {
    invokeMock.mockRejectedValue("This commit holds no snapshot");
    useGitSyncStore.setState({ history: [commit(1)] });
    render(<GitSyncView />);
    fireEvent.click(screen.getByRole("button", { name: /^sync: add web-1/, expanded: false }));
    expect(await screen.findByRole("alert")).toHaveTextContent("holds no snapshot");
  });

  it("says when nothing changed and nothing was committed", () => {
    useGitSyncStore.setState({ changes: [], history: [] });
    render(<GitSyncView />);
    expect(screen.getByText("No changes to send")).toBeInTheDocument();
    expect(screen.getByText(/Sync makes the first commit/)).toBeInTheDocument();
  });
});
