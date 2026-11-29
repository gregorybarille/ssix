import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CredentialList } from "@/components/CredentialList";
import { Credential } from "@/types";

const mockCredentials: Credential[] = [
  { id: "1", name: "prod-key", username: "ubuntu", type: "ssh_key", private_key_path: "/home/user/.ssh/id_rsa" },
  { id: "2", name: "dev-pass", username: "admin", type: "password", password: "secret" },
];

describe("CredentialList", () => {
  it("renders empty state when no credentials", () => {
    render(
      <CredentialList
        credentials={[]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText("No credentials yet")).toBeInTheDocument();
  });

  it("renders credentials", () => {
    render(
      <CredentialList
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText("prod-key")).toBeInTheDocument();
    expect(screen.getByText("dev-pass")).toBeInTheDocument();
  });

  it("shows SSH Key badge for key credentials", () => {
    render(
      <CredentialList
        credentials={[mockCredentials[0]]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText("SSH Key")).toBeInTheDocument();
  });

  it("marks a redacted ssh_key row without a path as inline, and shows the path otherwise", () => {
    render(
      <CredentialList
        credentials={[
          mockCredentials[0],
          { id: "3", name: "pasted-key", username: "deploy", type: "ssh_key" },
        ]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText(/\/home\/user\/\.ssh\/id_rsa/)).toBeInTheDocument();
    expect(screen.getByText(/· inline/)).toBeInTheDocument();
  });

  it("shows Password badge for password credentials", () => {
    render(
      <CredentialList
        credentials={[mockCredentials[1]]}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText("Password")).toBeInTheDocument();
  });

  // ─── Tile layout ──────────────────────────────────────────────────────────

  it("renders a grid container in tile layout", () => {
    render(
      <CredentialList
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByTestId("credential-grid")).toBeInTheDocument();
  });

  it("renders credential names in tile layout", () => {
    render(
      <CredentialList
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByText("prod-key")).toBeInTheDocument();
    expect(screen.getByText("dev-pass")).toBeInTheDocument();
  });

  it("shows SSH Key and Password badges in tile layout", () => {
    render(
      <CredentialList
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    expect(screen.getByText("SSH Key")).toBeInTheDocument();
    expect(screen.getByText("Password")).toBeInTheDocument();
  });

  it("calls onEdit when Edit is clicked in tile layout", () => {
    const onEdit = vi.fn();
    render(
      <CredentialList
        credentials={[mockCredentials[0]]}
        onEdit={onEdit}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Edit credential / }));
    expect(onEdit).toHaveBeenCalledWith(mockCredentials[0]);
  });

  it("calls onDelete when Delete is clicked in tile layout", () => {
    const onDelete = vi.fn();
    render(
      <CredentialList
        credentials={[mockCredentials[1]]}
        onEdit={vi.fn()}
        onDelete={onDelete}
        layout="tile"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Delete credential / }));
    expect(onDelete).toHaveBeenCalledWith(mockCredentials[1].id);
  });

  it("shows Install button only for SSH key credentials in tile layout", () => {
    render(
      <CredentialList
        credentials={mockCredentials}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    // Only the ssh_key credential should have an install button
    const installBtns = screen.getAllByRole("button", { name: /^Install public key for / });
    expect(installBtns).toHaveLength(1);
  });

  it("opens no other row's install while one is under way, which would drop its result", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<undefined>((res) => { finish = res; }));
    const keys: Credential[] = [
      { id: "k1", name: "key-one", username: "root", type: "ssh_key" },
      { id: "k2", name: "key-two", username: "root", type: "ssh_key" },
    ];
    render(<CredentialList credentials={keys} onEdit={vi.fn()} onDelete={vi.fn()} />);
    const other = screen.getByRole("button", { name: "Install public key for key-two on a remote host" });
    fireEvent.click(screen.getByRole("button", { name: "Install public key for key-one on a remote host" }));
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "a.example" } });
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));

    await waitFor(() => expect(other).toBeDisabled());
    finish(undefined);
    await waitFor(() => expect(other).toBeEnabled());
  });
});
