import { describe, it, expect, vi, beforeEach } from "vitest";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { invoke } from "@/lib/tauri";
import type { Credential } from "@/types";

vi.mock("@/lib/tauri", () => ({
  invoke: vi.fn(),
}));

const redactedPassword: Credential = {
  id: "c1",
  name: "pw",
  username: "root",
  type: "password",
  password: "",
};

describe("useCredentialsStore — fetch-on-edit secrets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCredentialsStore.setState({ credentials: [], isLoading: false, error: null });
  });

  it("fetchCredentialSecrets invokes get_credential_secrets with the id and returns the secrets", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ password: "hunter2" });
    const secrets = await useCredentialsStore.getState().fetchCredentialSecrets("c1");
    expect(invoke).toHaveBeenCalledWith("get_credential_secrets", { id: "c1" });
    expect(secrets).toEqual({ password: "hunter2" });
  });

  it("fetchCredentialSecrets never caches secrets in store state", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ password: "hunter2", private_key: "KEY" });
    await useCredentialsStore.getState().fetchCredentialSecrets("c1");
    const snapshot = JSON.stringify(useCredentialsStore.getState());
    expect(snapshot).not.toContain("hunter2");
    expect(snapshot).not.toContain("KEY");
  });

  it("fetchCredentialSecrets rejects with the backend error", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("Credential not found");
    await expect(
      useCredentialsStore.getState().fetchCredentialSecrets("nope"),
    ).rejects.toBe("Credential not found");
  });

  it("fetchCredentials stores the redacted list as returned by the backend", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([redactedPassword]);
    await useCredentialsStore.getState().fetchCredentials();
    expect(invoke).toHaveBeenCalledWith("get_credentials");
    expect(useCredentialsStore.getState().credentials).toEqual([redactedPassword]);
  });

  it("updateCredential replaces the row with the redacted credential the backend returns", async () => {
    useCredentialsStore.setState({ credentials: [redactedPassword] });
    vi.mocked(invoke).mockResolvedValueOnce({ ...redactedPassword, username: "deploy" });
    await useCredentialsStore
      .getState()
      .updateCredential({ ...redactedPassword, username: "deploy", password: "new" });
    const [row] = useCredentialsStore.getState().credentials;
    expect(row.username).toBe("deploy");
    expect(row).toMatchObject({ type: "password", password: "" });
  });
});

describe("useCredentialsStore — a reload that started before a change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCredentialsStore.setState({ credentials: [redactedPassword], isLoading: false, error: null });
  });

  it("reads the list again instead of putting the change back", async () => {
    let answerLoad!: (list: Credential[]) => void;
    const renamed = { ...redactedPassword, name: "renamed" };
    vi.mocked(invoke)
      .mockImplementationOnce(() => new Promise((resolve) => (answerLoad = resolve)))
      .mockResolvedValueOnce(renamed)
      .mockResolvedValueOnce([renamed]);
    const load = useCredentialsStore.getState().fetchCredentials();
    await useCredentialsStore.getState().updateCredential({ ...renamed } as never);
    // Read before the rename was saved.
    answerLoad([redactedPassword]);
    await load;
    expect(vi.mocked(invoke).mock.calls.map((call) => call[0])).toEqual([
      "get_credentials",
      "update_credential",
      "get_credentials",
    ]);
    expect(useCredentialsStore.getState().credentials.map((c) => c.name)).toEqual(["renamed"]);
  });
});
