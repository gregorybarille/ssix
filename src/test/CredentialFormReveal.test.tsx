import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import type { Credential } from "@/types";

const a = { id: "a", name: "cred-a", username: "alice", type: "password", password: "" } as Credential;
const b = { id: "b", name: "cred-b", username: "bob", type: "password", password: "" } as Credential;

describe("the reveal toggle of the credential form", () => {
  it("does not show the next credential's saved password after a reveal on the last one", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation((cmd, args) =>
      Promise.resolve(
        cmd === "get_credential_secrets"
          ? { password: (args as { id: string }).id === "a" ? "secret-A" : "secret-B" }
          : undefined,
      ),
    );
    const props = { onSubmit: async () => {}, onOpenChange: () => {} };
    const view = render(<CredentialForm open credential={a} {...props} />);
    await act(async () => {});
    const field = () => screen.getByTestId("credential-form-password") as HTMLInputElement;
    fireEvent.click(screen.getByLabelText("Show password"));
    expect(field().type).toBe("text");

    // Edit on another row of the list beside the panel: nothing changed, so no question.
    view.rerender(<CredentialForm open credential={b} {...props} />);
    await act(async () => {});
    expect(field().value).toBe("secret-B");
    expect(field().type).toBe("password");
    vi.mocked(invoke).mockReset();
  });
});
