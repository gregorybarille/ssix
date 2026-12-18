import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { GitSyncPromptDialog } from "@/components/views/GitSyncPromptDialog";
import { GIT_SYNC_PROMPT_EVENT } from "@/lib/events";
import { invoke } from "@/lib/tauri";
import { pullFromGit } from "@/services/gitPull";
import { SavedLogins } from "@/components/settings/GitSyncSection";
import { gitAnswerError, MAX_GIT_ANSWER_BYTES, useGitPromptStore } from "@/store/useGitPromptStore";
import { useSecretsStore } from "@/store/useSecretsStore";
import type { GitPrompt, GitPromptEvent, SecretsStatus } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn(async () => undefined) }));
const invokeMock = vi.mocked(invoke);

const user: GitPrompt = {
  id: "q1",
  prompt: "Username for 'https://git.example': ",
  command: "git fetch origin",
  secret: false,
  can_remember: false,
  remember_unavailable: null,
};
const password: GitPrompt = {
  id: "q2",
  prompt: "Password for 'https://alice@git.example': ",
  command: "git fetch origin",
  secret: true,
  can_remember: true,
  remember_unavailable: null,
};

const ask = (prompt: GitPrompt) =>
  act(() => useGitPromptStore.getState().receive({ kind: "ask", ...prompt }));
const input = () => screen.getByTestId("git-sync-prompt-input") as HTMLInputElement;

describe("GitSyncPromptDialog", () => {
  beforeEach(() => {
    invokeMock.mockClear();
    useGitPromptStore.setState({ prompts: [] });
  });

  it("listens for git's questions and shows nothing until one comes", async () => {
    render(<GitSyncPromptDialog />);
    await waitFor(() => expect(listen).toHaveBeenCalledWith(GIT_SYNC_PROMPT_EVENT, expect.any(Function)));
    const handler = vi.mocked(listen).mock.calls.at(-1)![1] as (e: { payload: GitPromptEvent }) => void;
    expect(screen.queryByTestId("git-sync-prompt-dialog")).toBeNull();
    act(() => handler({ payload: { kind: "ask", ...user } }));
    expect(screen.getByTestId("git-sync-prompt-dialog")).toBeTruthy();
    act(() => handler({ payload: { kind: "closed", id: user.id } }));
    expect(screen.queryByTestId("git-sync-prompt-dialog")).toBeNull();
  });

  it("asks a user name in plain text, as git asked it, and sends the answer", async () => {
    render(<GitSyncPromptDialog />);
    ask(user);
    expect(screen.getByText("Username for 'https://git.example':")).toBeTruthy();
    expect(screen.getByText(/git fetch origin waits for your answer/)).toBeTruthy();
    expect(input().type).toBe("text");
    expect(screen.queryByTestId("git-sync-prompt-remember")).toBeNull();
    fireEvent.change(input(), { target: { value: "alice" } });
    fireEvent.click(screen.getByTestId("git-sync-prompt-submit"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("git_sync_prompt_answer", { id: "q1", answer: "alice", remember: false }),
    );
    await waitFor(() => expect(screen.queryByTestId("git-sync-prompt-dialog")).toBeNull());
    // Answered, not cancelled.
    expect(invokeMock).not.toHaveBeenCalledWith("git_sync_prompt_cancel", expect.anything());
  });

  it("hides a password and offers to remember it", async () => {
    render(<GitSyncPromptDialog />);
    ask(password);
    expect(input().type).toBe("password");
    fireEvent.change(input(), { target: { value: "tok" } });
    fireEvent.click(screen.getByTestId("git-sync-prompt-remember"));
    fireEvent.click(screen.getByTestId("git-sync-prompt-submit"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("git_sync_prompt_answer", { id: "q2", answer: "tok", remember: true }),
    );
  });

  it("leaves Remember off with the reason while the saved passwords are locked", async () => {
    render(<GitSyncPromptDialog />);
    ask({ ...password, remember_unavailable: "Saved passwords are locked." });
    const remember = screen.getByTestId("git-sync-prompt-remember");
    expect(remember.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("git-sync-prompt-remember-reason").textContent).toBe("Saved passwords are locked.");
    fireEvent.change(input(), { target: { value: "tok" } });
    fireEvent.click(screen.getByTestId("git-sync-prompt-submit"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("git_sync_prompt_answer", { id: "q2", answer: "tok", remember: false }),
    );
  });

  it("cancels, which fails the git command", async () => {
    render(<GitSyncPromptDialog />);
    ask(user);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("git-sync-prompt-dialog")).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("git_sync_prompt_cancel", { id: "q1" });
  });

  it("refuses an answer too long before sending it", async () => {
    render(<GitSyncPromptDialog />);
    ask(password);
    fireEvent.change(input(), { target: { value: "x".repeat(MAX_GIT_ANSWER_BYTES + 1) } });
    fireEvent.click(screen.getByTestId("git-sync-prompt-submit"));
    expect((await screen.findByTestId("git-sync-prompt-error")).textContent).toBe("That answer is too long.");
    expect(invokeMock).not.toHaveBeenCalledWith("git_sync_prompt_answer", expect.anything());
  });

  it("keeps the question and shows why when the answer is refused", async () => {
    invokeMock.mockRejectedValueOnce(new Error("This question is no longer waiting for an answer"));
    render(<GitSyncPromptDialog />);
    ask(user);
    fireEvent.change(input(), { target: { value: "alice" } });
    fireEvent.click(screen.getByTestId("git-sync-prompt-submit"));
    expect((await screen.findByTestId("git-sync-prompt-error")).textContent).toContain("no longer waiting");
    expect(screen.getByTestId("git-sync-prompt-dialog")).toBeTruthy();
  });

  it("shows the questions one at a time, oldest first", () => {
    render(<GitSyncPromptDialog />);
    ask(user);
    ask(password);
    expect(screen.getByText("Username for 'https://git.example':")).toBeTruthy();
    act(() => useGitPromptStore.getState().receive({ kind: "closed", id: user.id }));
    expect(screen.getByText("Password for 'https://alice@git.example':")).toBeTruthy();
  });
});

describe("a remembered login", () => {
  it("offers to protect the saved passwords, as a credential's password does", () => {
    const checkProtection = vi.fn(async () => {});
    useSecretsStore.setState({ checkProtection });
    act(() => useGitPromptStore.getState().receive({ kind: "remembered" }));
    expect(checkProtection).toHaveBeenCalledTimes(1);
  });
});

describe("SavedLogins", () => {
  beforeEach(() => invokeMock.mockReset());

  it("forgets the remembered logins after asking, and is off with none", async () => {
    let count = 2;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_saved_logins") return count;
      if (command === "git_sync_forget_logins") count = 0;
      return undefined;
    });
    render(<SavedLogins />);
    const forget = screen.getByTestId("settings-git-sync-forget-logins");
    await waitFor(() => expect(screen.getByTestId("settings-git-sync-login-count").textContent).toBe("2"));
    expect(forget.hasAttribute("disabled")).toBe(false);
    fireEvent.click(forget);
    expect(invokeMock).not.toHaveBeenCalledWith("git_sync_forget_logins");
    fireEvent.click(await screen.findByRole("button", { name: "Forget" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("git_sync_forget_logins"));
    await waitFor(() => expect(screen.getByTestId("settings-git-sync-login-count").textContent).toBe("0"));
    expect(forget.hasAttribute("disabled")).toBe(true);
  });

  it("is off while the saved passwords are locked", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "git_sync_saved_logins") throw new Error("SECRETS_LOCKED: locked");
      return undefined;
    });
    act(() => useSecretsStore.setState({ status: { locked: true } as SecretsStatus }));
    render(<SavedLogins />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("git_sync_saved_logins"));
    const count = screen.getByTestId("settings-git-sync-login-count");
    // Not "0": the count is not known while locked.
    expect(count.textContent).toBe("Unknown: the saved passwords are locked");
    expect(screen.getByTestId("settings-git-sync-forget-logins").hasAttribute("disabled")).toBe(true);
    // Unlocked: read again.
    invokeMock.mockImplementation(async (command: string) => (command === "git_sync_saved_logins" ? 3 : undefined));
    act(() => useSecretsStore.setState({ status: { locked: false } as SecretsStatus }));
    await waitFor(() => expect(count.textContent).toBe("3"));
    expect(screen.getByTestId("settings-git-sync-forget-logins").hasAttribute("disabled")).toBe(false);
  });
});

describe("gitAnswerError", () => {
  it("takes one line within the size the backend takes", () => {
    expect(gitAnswerError("tok")).toBeNull();
    expect(gitAnswerError("")).toBeNull();
    expect(gitAnswerError("a\nb")).toBe("An answer is one line.");
    // Bytes, not characters, as the backend counts.
    expect(gitAnswerError("é".repeat(MAX_GIT_ANSWER_BYTES / 2 + 1))).toBe("That answer is too long.");
  });
});

describe("pullFromGit", () => {
  it("asks git's questions when the user starts it", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "git_sync_pull" ? { steps: [], at_risk: [], incoming: 0 } : undefined,
    );
    await pullFromGit();
    expect(invokeMock).toHaveBeenCalledWith("git_sync_pull", { ask: true });
  });
});
