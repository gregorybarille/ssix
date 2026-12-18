import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitSyncSection } from "@/components/settings/GitSyncSection";
import { invoke } from "@/lib/tauri";
import type { AppSettings, GitSyncRepoCheck } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
// The remembered logins below the check have their own tests (GitSyncPromptDialog.test.tsx).
vi.mock("@/store/useGitSyncStore", async (original) => ({
  ...(await original<typeof import("@/store/useGitSyncStore")>()),
  savedGitLogins: vi.fn(async () => 0),
}));
const invokeMock = vi.mocked(invoke);

const check = (patch: Partial<GitSyncRepoCheck>): GitSyncRepoCheck => ({
  path_exists: true,
  is_repo: true,
  remote_unknown: false,
  has_commit: true,
  remote_shown: "origin",
  ...patch,
});

function renderSection(settings: Partial<AppSettings>, errors = {}) {
  const form = { git_sync_remote: "origin", ...settings } as AppSettings;
  return render(
    <GitSyncSection form={form} errors={errors} applySettings={vi.fn()} commitTextSettings={vi.fn()} />,
  );
}

const shown = () => screen.getByTestId("settings-git-sync-check");

describe("the Git Sync settings check", () => {
  beforeEach(() => invokeMock.mockReset());

  it("asks nothing without a repository path", async () => {
    renderSection({});
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(invokeMock).not.toHaveBeenCalled();
    expect(shown()).toBeEmptyDOMElement();
  });

  it("offers to create a missing folder, and shows what the check says after", async () => {
    invokeMock.mockImplementation(async (command) => {
      if (command === "git_sync_check_repo") return check({ path_exists: false, is_repo: false });
      if (command === "git_sync_create_repo") return check({ branch: "main", branch_on_remote: true });
      // The status asked again after the create; its answer is not what is tested.
      return { configured: true, ahead: 0, behind: 0 };
    });
    renderSection({ git_sync_repo_path: " /tmp/cfg ", git_sync_branch: "main" });
    await waitFor(() => expect(shown()).toHaveTextContent("/tmp/cfg does not exist."));
    // Opening Settings asks nothing of the remote.
    expect(invokeMock).toHaveBeenCalledWith("git_sync_check_repo", {
      input: { repo_path: "/tmp/cfg", remote: "origin", branch: "main", ask_remote: false },
    });

    fireEvent.click(screen.getByTestId("settings-git-sync-create-repo"));
    await waitFor(() => expect(shown()).toHaveTextContent('Branch "main" found on origin.'));
    expect(invokeMock).toHaveBeenCalledWith("git_sync_create_repo", expect.anything());
  });

  it.each([
    [check({ is_repo: false }), "/r is not a git repository", "repo"],
    [check({ branch: "snap" }), "/r is a git repository.", "ask"],
    [check({ branch: "snap", branch_on_remote: false }), 'Branch "snap" does not exist on origin yet.', "branch"],
    [check({ branch: "snap", branch_on_remote: false, has_commit: false }), "the first Sync creates it", null],
    [check({ remote_unknown: true }), 'no remote named "origin"', null],
    [check({ branch: "snap", remote_error: "git ls-remote failed: nope" }), "git ls-remote failed: nope", null],
  ] as const)("says what is missing: %#", async (found, text, button) => {
    invokeMock.mockResolvedValue(found);
    renderSection({ git_sync_repo_path: "/r" });
    await waitFor(() => expect(shown()).toHaveTextContent(text));
    for (const part of ["repo", "branch", "ask"]) {
      const id = part === "ask" ? "settings-git-sync-ask-remote" : `settings-git-sync-create-${part}`;
      const offered = screen.queryByTestId(id);
      if (part === button) expect(offered).toBeInTheDocument();
      else expect(offered).toBeNull();
    }
  });

  it("checks nothing while the remote or branch typed is refused", async () => {
    renderSection({ git_sync_repo_path: "/r" }, { git_sync_branch: "bad" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("asks the remote once a field changed, or on its button", async () => {
    invokeMock.mockResolvedValue(check({ branch: "main" }));
    const { rerender } = renderSection({ git_sync_repo_path: "/r" });
    await waitFor(() => expect(screen.getByTestId("settings-git-sync-ask-remote")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("settings-git-sync-ask-remote"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenLastCalledWith("git_sync_check_repo", {
        input: expect.objectContaining({ ask_remote: true }),
      }),
    );

    invokeMock.mockClear();
    const form = { git_sync_remote: "origin", git_sync_repo_path: "/r", git_sync_branch: "next" } as AppSettings;
    rerender(<GitSyncSection form={form} errors={{}} applySettings={vi.fn()} commitTextSettings={vi.fn()} />);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("git_sync_check_repo", {
        input: expect.objectContaining({ branch: "next", ask_remote: true }),
      }),
    );
  });

  it("shows the remote without a URL's credentials", async () => {
    invokeMock.mockResolvedValue(
      check({ branch: "main", branch_on_remote: false, remote_shown: "https://host/r.git" }),
    );
    renderSection({ git_sync_repo_path: "/r", git_sync_remote: "https://me:tok@host/r.git" });
    await waitFor(() => expect(shown()).toHaveTextContent("does not exist on https://host/r.git yet"));
    expect(shown()).not.toHaveTextContent("tok");
  });
});
