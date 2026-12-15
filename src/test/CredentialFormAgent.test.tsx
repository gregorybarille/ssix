import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuthOptions } from "@/components/connections/form/AuthOptions";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import { invoke } from "@/lib/tauri";
import type { AgentKey, Credential } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const agentCredential: Credential = {
  id: "cred-agent",
  name: "laptop-agent",
  username: "deploy",
  type: "agent",
};

const tab = () => screen.getByTestId("credential-form-kind-agent");

/** A new credential's form, with its name and username filled in. */
async function startNewCredential() {
  const onSubmit = vi.fn(async () => {});
  render(<CredentialForm open onOpenChange={vi.fn()} credential={null} onSubmit={onSubmit} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/credential name/i), "agent");
  await user.type(screen.getByTestId("credential-form-username"), "me");
  return { onSubmit, user };
}

const WORK_KEY: AgentKey = {
  fingerprint: "SHA256:z/fSv0Z0RZS+Lccbc6ZoOWwt/fbj1VFJGSBKQbo4icE",
  key_type: "ssh-ed25519",
  comment: "work",
};
const HOME_KEY: AgentKey = {
  fingerprint: "SHA256:soBJZJ5WAYfm1U0HPyNVHmlbZDVjvaLrk8hq6j1ia2w",
  key_type: "ssh-ed25519",
  comment: "home",
};

/** What `list_agent_keys` answers, set per test. */
let agentKeys: () => Promise<AgentKey[]>;

function answerInvoke() {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(((command: string) =>
    command === "list_agent_keys" ? agentKeys() : Promise.resolve({})) as typeof invoke);
}

// What Radix Select calls and jsdom does not have.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const keySelect = () => screen.getByTestId("credential-form-agent-key");

async function pickKey(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(keySelect());
  await user.click(await screen.findByRole("option", { name }));
}

describe("CredentialForm's SSH agent tab", () => {
  beforeEach(() => {
    agentKeys = () => Promise.resolve([HOME_KEY, WORK_KEY]);
    answerInvoke();
  });

  it("tells apart two keys with the same comment and type", async () => {
    agentKeys = () => Promise.resolve([WORK_KEY, { ...HOME_KEY, comment: "work" }]);
    const { onSubmit, user } = await startNewCredential();
    await user.click(tab());
    await pickKey(user, "work (ssh-ed25519) …q6j1ia2w");
    await user.click(screen.getByTestId("credential-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(JSON.stringify(onSubmit.mock.calls[0])).toContain(HOME_KEY.fingerprint);
  });

  it("offers any key by default and pins the key picked from the agent", async () => {
    const { onSubmit, user } = await startNewCredential();
    await user.click(tab());

    expect(keySelect()).toHaveTextContent("Any key in the agent");
    await pickKey(user, "work (ssh-ed25519)");
    expect(screen.getByTestId("credential-form-agent-key-fingerprint")).toHaveTextContent(
      WORK_KEY.fingerprint,
    );

    await user.click(screen.getByTestId("credential-form-submit"));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        name: "agent",
        username: "me",
        type: "agent",
        key_fingerprint: WORK_KEY.fingerprint,
        key_comment: "work",
      }),
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("list_agent_keys");
  });

  it("goes back to any key", async () => {
    const onSubmit = vi.fn(async () => {});
    const pinned = { ...agentCredential, key_fingerprint: WORK_KEY.fingerprint, key_comment: "work" };
    render(<CredentialForm open onOpenChange={vi.fn()} credential={pinned} onSubmit={onSubmit} />);
    await waitFor(() => expect(keySelect()).toHaveTextContent("work (ssh-ed25519)"));

    const user = userEvent.setup();
    await pickKey(user, "Any key in the agent");
    await user.click(screen.getByTestId("credential-form-submit"));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        id: "cred-agent",
        name: "laptop-agent",
        username: "deploy",
        type: "agent",
        keep_secrets: true,
      }),
    );
  });

  it("keeps a pinned key the agent does not hold, and says so", async () => {
    agentKeys = () => Promise.resolve([HOME_KEY]);
    answerInvoke();
    const onSubmit = vi.fn(async () => {});
    const pinned = { ...agentCredential, key_fingerprint: WORK_KEY.fingerprint, key_comment: "work" };
    render(<CredentialForm open onOpenChange={vi.fn()} credential={pinned} onSubmit={onSubmit} />);

    await waitFor(() => expect(keySelect()).toHaveTextContent("work (not in the agent)"));
    await userEvent.setup().click(screen.getByTestId("credential-form-submit"));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ key_fingerprint: WORK_KEY.fingerprint, key_comment: "work" }),
      ),
    );
  });

  it("refreshes the list, and says when the agent cannot be read or is empty", async () => {
    agentKeys = () => Promise.reject("Could not reach an SSH agent");
    answerInvoke();
    const { user } = await startNewCredential();
    await user.click(tab());
    expect(await screen.findByTestId("credential-form-agent-key-list-error")).toHaveTextContent(
      "Could not reach an SSH agent",
    );

    agentKeys = () => Promise.resolve([]);
    await user.click(screen.getByRole("button", { name: "Refresh the agent's keys" }));
    expect(await screen.findByTestId("credential-form-agent-key-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("credential-form-agent-key-list-error")).toBeNull();

    agentKeys = () => Promise.resolve([WORK_KEY]);
    await user.click(screen.getByRole("button", { name: "Refresh the agent's keys" }));
    await waitFor(() => expect(screen.queryByTestId("credential-form-agent-key-empty")).toBeNull());
    await pickKey(user, "work (ssh-ed25519)");
  });

  it("refuses a malformed saved fingerprint under the field, without saving", async () => {
    const onSubmit = vi.fn(async () => {});
    const broken = { ...agentCredential, key_fingerprint: "laptop", key_comment: "laptop" };
    render(<CredentialForm open onOpenChange={vi.fn()} credential={broken} onSubmit={onSubmit} />);
    await waitFor(() =>
      expect(screen.getByTestId("credential-form")).toHaveAttribute("data-secrets-state", "loaded"),
    );

    await userEvent.setup().click(screen.getByTestId("credential-form-submit"));
    const error = await screen.findByTestId("credential-form-agent-key-error");
    expect(error).toHaveTextContent("SHA256 fingerprint");
    expect(keySelect()).toHaveAttribute("aria-invalid", "true");
    // The error first, then the help behind the "?".
    expect(keySelect().getAttribute("aria-describedby")?.split(" ")).toEqual([error.id, "cred-agent-key-help"]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("asks before closing after a key was picked", async () => {
    const onOpenChange = vi.fn();
    render(
      <CredentialForm open onOpenChange={onOpenChange} credential={agentCredential} onSubmit={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("credential-form")).toHaveAttribute("data-secrets-state", "loaded"),
    );
    const user = userEvent.setup();
    await pickKey(user, "home (ssh-ed25519)");
    await user.click(screen.getByTestId("credential-form-cancel"));
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("creates an agent credential with no secret in it", async () => {
    const { onSubmit, user } = await startNewCredential();
    await user.click(tab());

    expect(screen.getByTestId("credential-form-agent-hint")).toHaveTextContent("SSH_AUTH_SOCK");
    expect(screen.queryByTestId("credential-form-password")).toBeNull();

    await user.click(screen.getByTestId("credential-form-submit"));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({ name: "agent", username: "me", type: "agent" }),
    );
  });

  it("does not ask for a password typed on another tab", async () => {
    const { onSubmit, user } = await startNewCredential();
    await user.type(screen.getByTestId("credential-form-password"), "typed-by-mistake");
    await user.click(tab());
    await user.click(screen.getByTestId("credential-form-submit"));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(JSON.stringify(onSubmit.mock.calls)).not.toContain("typed-by-mistake");
  });

  it("opens an agent credential on its own tab and saves it unchanged", async () => {
    const onSubmit = vi.fn(async () => {});
    render(
      <CredentialForm open onOpenChange={vi.fn()} credential={agentCredential} onSubmit={onSubmit} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("credential-form")).toHaveAttribute("data-secrets-state", "loaded"),
    );
    expect(tab()).toHaveAttribute("aria-selected", "true");

    await userEvent.setup().click(screen.getByTestId("credential-form-submit"));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        id: "cred-agent",
        name: "laptop-agent",
        username: "deploy",
        type: "agent",
        keep_secrets: true,
      }),
    );
  });
});

describe("AuthOptions", () => {
  const checkbox = () => screen.getByTestId("connection-form-agent-forwarding");

  it("is off unless the connection enables it, and says what it risks", () => {
    render(<AuthOptions advanced={{}} onChange={vi.fn()} connectionType="direct" />);
    expect(checkbox()).toHaveAttribute("aria-checked", "false");
    const hint = document.getElementById(checkbox().getAttribute("aria-describedby")!);
    expect(hint).toHaveTextContent(/anyone with root on that server/i);
    expect(screen.getByLabelText(/forward ssh agent/i)).toBe(checkbox());
  });

  it("reports both directions", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<AuthOptions advanced={{}} onChange={onChange} />);
    const user = userEvent.setup();
    await user.click(checkbox());
    expect(onChange).toHaveBeenLastCalledWith({ agent_forwarding: true });

    rerender(<AuthOptions advanced={{ agent_forwarding: true }} onChange={onChange} />);
    expect(checkbox()).toHaveAttribute("aria-checked", "true");
    await user.click(checkbox());
    expect(onChange).toHaveBeenLastCalledWith({ agent_forwarding: false });
  });

  it("is offered for shells only", () => {
    const { rerender } = render(
      <AuthOptions advanced={{}} onChange={vi.fn()} connectionType="jump_shell" />,
    );
    expect(checkbox()).toBeInTheDocument();
    for (const connectionType of ["port_forward", "remote_forward", "dynamic_forward"] as const) {
      rerender(<AuthOptions advanced={{}} onChange={vi.fn()} connectionType={connectionType} />);
      expect(screen.queryByTestId("connection-form-agent-forwarding")).toBeNull();
    }
  });
});
