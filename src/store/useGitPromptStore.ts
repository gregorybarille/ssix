import { create } from "zustand";
import { GIT_SYNC_PROMPT_EVENT } from "@/lib/events";
import { invoke } from "@/lib/tauri";
import type { GitPrompt, GitPromptEvent } from "@/types";
import { useSecretsStore } from "./useSecretsStore";

/** Longest answer the backend takes: `MAX_ANSWER_BYTES` in `src-tauri/src/git_sync/askpass.rs`. */
export const MAX_GIT_ANSWER_BYTES = 16 * 1024;

/** What is wrong with an answer before it is sent, or null. */
export function gitAnswerError(answer: string): string | null {
  if (/[\r\n]/.test(answer)) return "An answer is one line.";
  if (new TextEncoder().encode(answer).length > MAX_GIT_ANSWER_BYTES) return "That answer is too long.";
  return null;
}

/**
 * The questions git asks during a Git Sync the user started (a user name, a
 * password or token, a key's passphrase), oldest first. Holds what git asked,
 * never the answers.
 */
interface GitPromptState {
  prompts: GitPrompt[];
  receive: (event: GitPromptEvent) => void;
  /** Send the answer. Rejects when the backend refuses it; the question stays. */
  answer: (id: string, answer: string, remember: boolean) => Promise<void>;
  /** Do not answer: the git command fails. */
  cancel: (id: string) => void;
}

const without = (prompts: GitPrompt[], id: string) => prompts.filter((p) => p.id !== id);

export const useGitPromptStore = create<GitPromptState>((set, get) => ({
  prompts: [],

  receive: (event) =>
    set((state) => {
      if (event.kind === "closed") return { prompts: without(state.prompts, event.id) };
      if (event.kind === "remembered") {
        // As for a credential's password: offer a master password if they are kept unencrypted.
        void useSecretsStore.getState().checkProtection();
        return state;
      }
      const { kind: _kind, ...prompt } = event;
      return { prompts: [...without(state.prompts, prompt.id), prompt] };
    }),

  answer: async (id, answer, remember) => {
    await invoke("git_sync_prompt_answer", { id, answer, remember });
    set((state) => ({ prompts: without(state.prompts, id) }));
  },

  cancel: (id) => {
    if (!get().prompts.some((p) => p.id === id)) return;
    set((state) => ({ prompts: without(state.prompts, id) }));
    invoke("git_sync_prompt_cancel", { id }).catch(() => {});
  },
}));

/** Hear git's questions; returns the function that stops. */
export async function listenForGitPrompts(): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<GitPromptEvent>(GIT_SYNC_PROMPT_EVENT, ({ payload }) => useGitPromptStore.getState().receive(payload));
}
