import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { invoke } from "@/lib/tauri";
import { masterPasswordErrors, shouldOfferProtection } from "@/lib/secrets";
import { SecuritySection } from "@/components/settings/SecuritySection";
import { SecretsDialogs } from "@/components/secrets/SecretsDialogs";
import { useSecretsStore } from "@/store/useSecretsStore";
import { forgetAllSecrets } from "@/services/secrets";
import type { SecretsStatus } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const mockInvoke = vi.mocked(invoke);

const status = (overrides: Partial<SecretsStatus> = {}): SecretsStatus => ({
  store: "password",
  locked: false,
  keychain_available: true,
  default_store: "password",
  has_secrets: true,
  ...overrides,
});

function respond(handlers: Record<string, (args?: Record<string, unknown>) => unknown>) {
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const handler = handlers[cmd];
    return handler ? handler(args) : [];
  });
}

function renderAll() {
  return render(
    <>
      <SecuritySection />
      <SecretsDialogs />
    </>,
  );
}

beforeEach(() => {
  mockInvoke.mockReset();
  useSecretsStore.setState({ status: null, error: null, dialog: null, prompted: false });
});

describe("secrets helpers", () => {
  it("checks a new master password like the backend, by field", () => {
    expect(masterPasswordErrors("short", "short").password).toMatch(/at least 8/);
    expect(masterPasswordErrors("long enough", "long enoug")).toEqual({
      confirm: "The two passwords differ.",
    });
    expect(masterPasswordErrors("long enough", "long enough")).toEqual({});
  });

  it("offers a master password only for unencrypted secrets the keychain did not take", () => {
    expect(shouldOfferProtection(status({ store: "plain" }))).toBe(true);
    expect(shouldOfferProtection(status({ store: "plain", has_secrets: false }))).toBe(false);
    expect(shouldOfferProtection(status({ store: "plain", default_store: "keychain" }))).toBe(false);
    expect(
      shouldOfferProtection(
        status({ store: "plain", default_store: "keychain", keychain_available: false }),
      ),
    ).toBe(true);
    expect(shouldOfferProtection(status({ store: "keychain" }))).toBe(false);
  });
});

describe("Settings › Security", () => {
  it("unlocks from the panel, with the refusal under the field", async () => {
    respond({
      secrets_status: () => status({ locked: true }),
      secrets_unlock: (args) => {
        if (args?.password !== "correct horse") throw "That is not the master password";
        return status();
      },
      get_credentials: () => [],
    });
    renderAll();
    expect(await screen.findByTestId("secrets-store")).toHaveTextContent(/locked until you type it/);
    expect(screen.getByTestId("secrets-master-password")).toBeDisabled();

    fireEvent.click(screen.getByTestId("secrets-unlock"));
    fireEvent.click(await screen.findByTestId("secrets-unlock-submit"));
    expect(await screen.findByTestId("secrets-unlock-error")).toHaveTextContent("Type the master password.");
    expect(mockInvoke).not.toHaveBeenCalledWith("secrets_unlock", expect.anything());

    fireEvent.change(screen.getByTestId("secrets-unlock-input"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByTestId("secrets-unlock-submit"));
    expect(await screen.findByTestId("secrets-unlock-error")).toHaveTextContent(
      "That is not the master password",
    );

    fireEvent.change(screen.getByTestId("secrets-unlock-input"), { target: { value: "correct horse" } });
    fireEvent.click(screen.getByTestId("secrets-unlock-submit"));
    await waitFor(() => expect(screen.queryByTestId("secrets-unlock-dialog")).toBeNull());
    expect(screen.getByTestId("secrets-store")).toHaveTextContent("Encrypted with your master password.");
    expect(mockInvoke).toHaveBeenCalledWith("get_credentials");
  });

  it("checks a new master password in the form before sending it", async () => {
    respond({
      secrets_status: () => status({ store: "plain" }),
      secrets_change_store: () => status(),
      get_credentials: () => [],
    });
    renderAll();
    expect(await screen.findByTestId("secrets-store")).toHaveTextContent(/unencrypted file/);
    fireEvent.click(screen.getByTestId("secrets-master-password"));

    const password = await screen.findByTestId("master-password-password");
    fireEvent.change(password, { target: { value: "short" } });
    fireEvent.click(screen.getByTestId("master-password-submit"));
    expect(await screen.findByTestId("master-password-password-error")).toHaveTextContent(/at least 8/);

    fireEvent.change(password, { target: { value: "correct horse" } });
    fireEvent.change(screen.getByTestId("master-password-confirm"), { target: { value: "correct hose" } });
    fireEvent.click(screen.getByTestId("master-password-submit"));
    expect(await screen.findByTestId("master-password-confirm-error")).toHaveTextContent("differ");
    expect(mockInvoke).not.toHaveBeenCalledWith("secrets_change_store", expect.anything());

    fireEvent.change(screen.getByTestId("master-password-confirm"), { target: { value: "correct horse" } });
    fireEvent.click(screen.getByTestId("master-password-submit"));
    await waitFor(() => expect(screen.queryByTestId("master-password-dialog")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledWith("secrets_change_store", {
      store: "password",
      password: "correct horse",
    });
    expect(screen.getByTestId("secrets-store")).toHaveAttribute("data-store", "password");
  });

  it("moves to the keychain, and forgets only after confirming", async () => {
    respond({
      secrets_status: () => status(),
      secrets_change_store: () => status({ store: "keychain" }),
      secrets_forget_all: () => status({ store: "plain", has_secrets: false }),
      get_credentials: () => [],
    });
    renderAll();
    fireEvent.click(await screen.findByTestId("secrets-use-keychain"));
    await waitFor(() => expect(screen.getByTestId("secrets-store")).toHaveAttribute("data-store", "keychain"));
    expect(mockInvoke).toHaveBeenCalledWith("secrets_change_store", { store: "keychain", password: null });
    expect(screen.getByTestId("secrets-use-keychain")).toBeDisabled();

    fireEvent.click(screen.getByTestId("secrets-forget"));
    expect(mockInvoke).not.toHaveBeenCalledWith("secrets_forget_all", undefined);
    fireEvent.click(await screen.findByTestId("secrets-forget-dialog-confirm"));
    await waitFor(() => expect(screen.getByTestId("secrets-store")).toHaveTextContent("No password or key is saved yet."));
    expect(screen.getByTestId("secrets-forget")).toBeDisabled();
  });

  it("greys the keychain out where there is none", async () => {
    respond({ secrets_status: () => status({ store: "plain", keychain_available: false }) });
    renderAll();
    await screen.findByTestId("secrets-store");
    expect(screen.getByTestId("secrets-use-keychain")).toBeDisabled();
    expect(screen.getByTestId("secrets-master-password")).toBeInTheDocument();
  });

  it("says when the encrypted secrets cannot be read, and offers only to forget them", async () => {
    respond({ secrets_status: () => status({ store: "keychain", unreadable: true }) });
    renderAll();
    const where = await screen.findByTestId("secrets-store");
    expect(where).toHaveTextContent(/cannot be read here.*missing from the system keychain/);
    expect(where).not.toHaveTextContent(/^Encrypted, with the key in the system keychain\.$/);
    expect(screen.getByTestId("secrets-master-password")).toBeDisabled();
    expect(screen.getByTestId("secrets-use-keychain")).toBeDisabled();
    expect(screen.getByTestId("secrets-forget")).toBeInTheDocument();
  });

  it("keeps Forget within reach when the status cannot be read", async () => {
    respond({
      secrets_status: () => {
        throw "The secrets file was written by a newer version of SSIX (format 2)";
      },
    });
    renderAll();
    expect(await screen.findByTestId("secrets-forget")).toBeInTheDocument();
  });
});

describe("forgetting", () => {
  it("offers a new master password where the keychain will not take the next secrets", async () => {
    respond({
      secrets_forget_all: () => status_({ store: "plain", has_secrets: false }),
      get_credentials: () => [],
    });
    await forgetAllSecrets();
    expect(useSecretsStore.getState().dialog).toBe("master-password");
    // The "Before forget" backup shows in the list beside it.
    expect(mockInvoke).toHaveBeenCalledWith("list_backups");
  });

  it("offers nothing where the keychain seals the next secrets", async () => {
    respond({
      secrets_forget_all: () => status_({ store: "keychain", has_secrets: false, default_store: "keychain" }),
      get_credentials: () => [],
    });
    await useSecretsStore.getState().forgetAll();
    expect(useSecretsStore.getState().dialog).toBeNull();
  });
});

describe("protection check", () => {
  it("offers a master password once per run, at start or when the first secret is saved", async () => {
    let status = status_({ store: "plain", has_secrets: false });
    respond({ secrets_status: () => status });
    await useSecretsStore.getState().checkProtection();
    expect(useSecretsStore.getState().dialog).toBeNull();

    status = status_({ store: "plain", has_secrets: true });
    await useSecretsStore.getState().checkProtection();
    expect(useSecretsStore.getState().dialog).toBe("master-password");

    useSecretsStore.getState().openDialog(null);
    await useSecretsStore.getState().checkProtection();
    expect(useSecretsStore.getState().dialog).toBeNull();
  });

  it("stops asking once the store is encrypted", async () => {
    respond({ secrets_status: () => status_({ store: "keychain", has_secrets: true }) });
    await useSecretsStore.getState().checkProtection();
    await useSecretsStore.getState().checkProtection();
    expect(mockInvoke.mock.calls.filter(([c]) => c === "secrets_status")).toHaveLength(1);
    expect(useSecretsStore.getState().dialog).toBeNull();
  });

  it("asks to unlock a locked store", async () => {
    respond({ secrets_status: () => status_({ locked: true }) });
    await useSecretsStore.getState().checkProtection();
    expect(useSecretsStore.getState().dialog).toBe("unlock");
  });
});

const status_ = status;
