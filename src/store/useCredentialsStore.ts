import { create } from "zustand";
import { AgentKey, Credential, CredentialSecrets, UpdateCredentialPayload } from "@/types";
import { invoke } from "@/lib/tauri";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { freshListGuard } from "@/lib/freshList";

interface CredentialsState {
  credentials: Credential[];
  isLoading: boolean;
  /**
   * Why the last `fetchCredentials` failed, shown as a banner in the
   * Credentials view. Mutations report to their caller and leave it alone.
   */
  error: string | null;
  fetchCredentials: () => Promise<void>;
  /**
   * Read one credential's secrets. Called by the edit form when it opens
   * and deliberately not kept in store state: the list holds redacted
   * credentials only, so secrets never outlive the form.
   */
  fetchCredentialSecrets: (id: string) => Promise<CredentialSecrets>;
  /** The keys the SSH agent holds, for the form to pin one. Nothing is signed. */
  listAgentKeys: () => Promise<AgentKey[]>;
  addCredential: (input: Omit<Credential, "id">) => Promise<Credential>;
  /** Creates a private (inline) credential without adding it to the visible store state. */
  addInlineCredential: (input: Omit<Credential, "id">) => Promise<Credential>;
  updateCredential: (input: UpdateCredentialPayload) => Promise<void>;
  deleteCredential: (id: string) => Promise<void>;
}

// A reload read before a change was saved does not put it back.
const list = freshListGuard();
const getCredentials = () => invoke<Credential[]>("get_credentials");

// Same async-action pattern as useConnectionsStore.
export const useCredentialsStore = create<CredentialsState>((set) => ({
  credentials: [],
  isLoading: false,
  error: null,

  // `get_credentials` returns redacted credentials (password "", no inline
  // key / passphrase); only `private_key_path` survives because it is not
  // a secret.
  fetchCredentials: () =>
    runAsync(set, async () => {
      const credentials = await list.read(getCredentials, getCredentials);
      set({ credentials });
      list.changed();
    }).then(() => undefined),

  fetchCredentialSecrets: (id) => invoke<CredentialSecrets>("get_credential_secrets", { id }),

  listAgentKeys: () => invoke<AgentKey[]>("list_agent_keys"),

  addCredential: (input) =>
    runAsyncRethrow(set, async () => {
      const cred = await invoke<Credential>("add_credential", { input });
      set((state) => ({ credentials: [...state.credentials, cred] }));
      list.changed();
      return cred;
    }, { recordError: false }),

  // Inline (private) credentials skip the store-level loading/error
  // tracking because they're an implementation detail of save_connection
  // — the connection's own loading state covers the user-visible flow.
  addInlineCredential: (input) => invoke<Credential>("add_credential", { input }),

  updateCredential: (input) =>
    runAsyncRethrow(set, async () => {
      const cred = await invoke<Credential>("update_credential", { input });
      set((state) => ({
        credentials: state.credentials.map((c) => (c.id === cred.id ? cred : c)),
      }));
      list.changed();
    }, { recordError: false }),

  deleteCredential: (id) =>
    runAsyncRethrow(set, async () => {
      await invoke("delete_credential", { id });
      set((state) => ({ credentials: state.credentials.filter((c) => c.id !== id) }));
      list.changed();
    }, { recordError: false }),
}));
