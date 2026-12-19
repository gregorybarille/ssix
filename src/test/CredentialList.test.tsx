import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CredentialList } from "@/components/credentials/CredentialList";
import { Credential } from "@/types";
import { chooseFromItemMenu } from "./itemMenu";
import { useViewStore } from "@/store/useViewStore";
import { useToastStore } from "@/store/useToastStore";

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

  it("edits a credential on a double-click, but not on one of its ⋯", () => {
    const onEdit = vi.fn();
    render(<CredentialList credentials={mockCredentials} onEdit={onEdit} onDelete={vi.fn()} />);
    fireEvent.doubleClick(screen.getByTestId("credential-more-1"));
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByText("prod-key"));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(mockCredentials[0]);
  });

  it("asks to delete the row in focus on Delete or Cmd+Backspace, not from one of its buttons", () => {
    const onDelete = vi.fn();
    render(<CredentialList credentials={mockCredentials} onEdit={vi.fn()} onDelete={onDelete} />);
    fireEvent.keyDown(screen.getByTestId("credential-more-1"), { key: "Delete" });
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("credential-row-1"), { key: "Delete" });
    expect(onDelete).toHaveBeenCalledExactlyOnceWith("1");
    fireEvent.keyDown(screen.getByTestId("credential-row-2"), { key: "Backspace", metaKey: true });
    expect(onDelete).toHaveBeenLastCalledWith("2");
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

  it("calls onEdit when Edit… is chosen in tile layout", async () => {
    const onEdit = vi.fn();
    render(
      <CredentialList
        credentials={[mockCredentials[0]]}
        onEdit={onEdit}
        onDelete={vi.fn()}
        layout="tile"
      />
    );
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for prod-key" }), "edit-credential-1");
    expect(onEdit).toHaveBeenCalledWith(mockCredentials[0]);
  });

  it("calls onDelete when Delete… is chosen in tile layout", async () => {
    const onDelete = vi.fn();
    render(
      <CredentialList
        credentials={[mockCredentials[1]]}
        onEdit={vi.fn()}
        onDelete={onDelete}
        layout="tile"
      />
    );
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for dev-pass" }), "delete-credential-2");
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
    // Only the ssh_key credential's menu offers to install its key.
    fireEvent.click(screen.getByRole("button", { name: "More actions for prod-key" }));
    expect(screen.getByTestId("install-key-1")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.contextMenu(screen.getByTestId("credential-row-2"));
    expect(screen.getByRole("menu", { name: "Actions for dev-pass" })).toBeInTheDocument();
    expect(screen.queryByTestId("install-key-2")).toBeNull();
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
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for key-one" }), "install-key-k1");
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "a.example" } });
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));

    // key-two's menu offers no install while key-one's is under way.
    const otherInstall = async () => {
      fireEvent.click(screen.getByRole("button", { name: "More actions for key-two" }));
      await screen.findByRole("menu");
      const offered = screen.queryByTestId("install-key-k2") !== null;
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      return offered;
    };
    await waitFor(async () => expect(await otherInstall()).toBe(false));
    finish(undefined);
    await waitFor(async () => expect(await otherInstall()).toBe(true));
  });

  it("keeps the view while a key install runs, which leaving would drop with its result", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<undefined>((res) => { finish = res; }));
    useViewStore.setState({ view: "credentials" });
    const keys: Credential[] = [{ id: "k1", name: "key-one", username: "root", type: "ssh_key" }];
    render(<CredentialList credentials={keys} onEdit={vi.fn()} onDelete={vi.fn()} />);
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for key-one" }), "install-key-k1");
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "a.example" } });
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByRole("button", { name: /Installing/i });

    act(() => useViewStore.getState().setView("connections"));
    expect(useViewStore.getState().view).toBe("credentials");
    expect(useToastStore.getState().toast?.message).toBe("A key is being installed: wait for it to end.");

    await act(async () => finish(undefined));
    await screen.findByText("Public key installed successfully.");
    act(() => useViewStore.getState().setView("connections"));
    expect(useViewStore.getState().view).toBe("connections");
  });
});
