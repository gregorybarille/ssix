import { create } from "zustand";
import type { AuthEvent, AuthPromptRequest } from "@/lib/authPrompt";
import { invoke } from "@/lib/tauri";

/**
 * The keyboard-interactive prompt each terminal pane is showing, by pane id: the
 * placeholder while a pane first logs in, its session id when a dropped shell
 * logs in again. Holds what the server asked, never what the user answers.
 */
interface AuthPromptState {
  prompts: Record<string, AuthPromptRequest>;
  receive: (paneId: string, event: AuthEvent) => void;
  /** Send the answers. Rejects when the backend refuses them; the prompt stays. */
  answer: (paneId: string, answers: string[]) => Promise<void>;
  /** Give up on the pane's prompt, if it has one. That ends the connection attempt. */
  cancel: (paneId: string) => void;
  /** Give up on a prompt that arrived for a pane that is already gone. */
  refuse: (event: AuthEvent) => void;
  /**
   * Ask in the pane for a user name and password, for a connection saved
   * without a credential. Null when the pane's prompt is cancelled or closed.
   * Asked here, not by the server: nothing is sent until both are typed.
   */
  askLogin: (paneId: string, host: string) => Promise<AskedLogin | null>;
}

/** What a connection without a credential logs in with; sent once, never stored. */
export interface AskedLogin {
  username: string;
  password: string;
}

/** The prompt ids of the login asks, which no server is waiting on. */
const LOGIN_PREFIX = "login:";
const loginAnswers = new Map<string, (login: AskedLogin | null) => void>();
let loginSeq = 0;

const cancelPrompt = (promptId: string) => {
  invoke("ssh_auth_cancel", { promptId }).catch(() => {});
};

const without = (prompts: Record<string, AuthPromptRequest>, paneId: string) => {
  const { [paneId]: _removed, ...rest } = prompts;
  return rest;
};

export const useAuthPromptStore = create<AuthPromptState>((set, get) => ({
  prompts: {},

  receive: (paneId, event) => {
    set((state) => {
      if (event.kind === "auth_prompt") {
        const { kind: _kind, ...request } = event;
        return { prompts: { ...state.prompts, [paneId]: request } };
      }
      // By the prompt's id: a later round may already be showing, which only
      // its own close removes, and `ssh_connect` can resolve ahead of this event,
      // leaving the prompt under the id the pane just stopped using.
      const shownBy = Object.keys(state.prompts).find(
        (pane) => state.prompts[pane].prompt_id === event.prompt_id,
      );
      return shownBy === undefined ? state : { prompts: without(state.prompts, shownBy) };
    });
  },

  answer: async (paneId, answers) => {
    const prompt = get().prompts[paneId];
    if (!prompt) return;
    const resolve = loginAnswers.get(prompt.prompt_id);
    if (resolve) {
      const [username = "", password = ""] = answers;
      // The prompt stays, with this beside it, as when a server refuses an answer.
      if (!username.trim()) throw new Error("Type a user name");
      loginAnswers.delete(prompt.prompt_id);
      set((state) => ({ prompts: without(state.prompts, paneId) }));
      resolve({ username: username.trim(), password });
      return;
    }
    await invoke("ssh_auth_answer", { promptId: prompt.prompt_id, answers });
  },

  cancel: (paneId) => {
    const prompt = get().prompts[paneId];
    if (!prompt) return;
    set((state) => ({ prompts: without(state.prompts, paneId) }));
    const resolve = loginAnswers.get(prompt.prompt_id);
    if (resolve) {
      loginAnswers.delete(prompt.prompt_id);
      resolve(null);
      return;
    }
    cancelPrompt(prompt.prompt_id);
  },

  askLogin: (paneId, host) =>
    new Promise((resolve) => {
      const promptId = `${LOGIN_PREFIX}${++loginSeq}`;
      loginAnswers.set(promptId, resolve);
      const request: AuthPromptRequest = {
        prompt_id: promptId,
        host,
        username: "",
        instructions: "This connection has no saved credential. Log in to open it.",
        prompts: [
          { text: "User name", echo: true, required: true },
          { text: "Password", echo: false },
        ],
      };
      set((state) => ({ prompts: { ...state.prompts, [paneId]: request } }));
    }),

  refuse: (event) => {
    if (event.kind === "auth_prompt") cancelPrompt(event.prompt_id);
  },
}));
