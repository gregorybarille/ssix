/**
 * The credential form checks what `add_credential` / `update_credential`
 * refuse, under the field, before anything is sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { invoke } from "@/lib/tauri";
import type { Credential } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const prod: Credential = { id: "c1", name: "prod", username: "root", type: "agent" };
const staging: Credential = { id: "c2", name: "staging", username: "root", type: "agent" };

function submit(name: string, username: string) {
  fireEvent.change(screen.getByLabelText(/Credential Name/i), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/^Username/i), { target: { value: username } });
  fireEvent.click(screen.getByTestId("credential-form-submit"));
}

describe("CredentialForm backend rules", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "list_agent_keys" ? [] : {},
    );
    useCredentialsStore.setState({ credentials: [prod, staging] });
  });

  it("refuses a name another credential has, under the name field", async () => {
    const onSubmit = vi.fn();
    render(<CredentialForm open onOpenChange={() => {}} credential={null} onSubmit={onSubmit} />);
    submit(" prod ", "root");
    expect(await screen.findByText("A credential named 'prod' already exists")).toHaveAttribute(
      "id",
      "cred-name-error",
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("focuses the refused field, with the message beside the buttons", async () => {
    render(<CredentialForm open onOpenChange={() => {}} credential={null} onSubmit={vi.fn()} />);
    submit("new-one", "");
    const username = screen.getByLabelText(/^Username/i);
    await waitFor(() => expect(username).toHaveFocus());
    expect(username).toHaveAttribute("aria-invalid", "true");
  });

  it("lets the credential being edited keep its own name, not take another's", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <CredentialForm open onOpenChange={() => {}} credential={prod} onSubmit={onSubmit} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("credential-form")).toHaveAttribute("data-secrets-state", "loaded"),
    );
    submit("prod", "admin");
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    unmount();

    render(<CredentialForm open onOpenChange={() => {}} credential={prod} onSubmit={onSubmit} />);
    await waitFor(() =>
      expect(screen.getByTestId("credential-form")).toHaveAttribute("data-secrets-state", "loaded"),
    );
    onSubmit.mockClear();
    submit("staging", "root");
    expect(await screen.findByText("A credential named 'staging' already exists")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("refuses a name over 128 characters and a username over 256", async () => {
    const onSubmit = vi.fn();
    render(<CredentialForm open onOpenChange={() => {}} credential={null} onSubmit={onSubmit} />);
    submit("n".repeat(129), "u".repeat(257));
    expect(await screen.findByText("Credential name must be 128 characters or fewer")).toHaveAttribute(
      "id",
      "cred-name-error",
    );
    expect(screen.getByTestId("credential-form-username-error")).toHaveTextContent(
      "Username must be 256 characters or fewer",
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
