import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import { invoke } from "@/lib/tauri";
import type { Connection, Credential } from "@/types";
import { chooseSelectValue } from "./radixSelect";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const credentials: Credential[] = [
  { id: "c1", name: "target", username: "u", type: "password", password: "" },
  { id: "g1", name: "jump", username: "j", type: "password", password: "" },
];

function renderForm(connection?: Connection) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <ConnectionForm open onOpenChange={vi.fn()} credentials={credentials} onSubmit={onSubmit} connection={connection} />,
  );
  return { onSubmit };
}

const testButton = () => screen.getByTestId("connection-form-test");
const result = () => screen.findByTestId("connection-form-test-result");

beforeEach(() => vi.mocked(invoke).mockReset());

describe("ConnectionForm Test", () => {
  it("sits between Cancel and the save button", () => {
    renderForm();
    const footer = testButton().parentElement!;
    expect([...footer.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Cancel",
      "Test",
      "Create",
    ]);
  });

  it("checks the form first and sends nothing when a field is wrong", async () => {
    renderForm();
    fireEvent.click(testButton());
    expect(await result()).toHaveTextContent("Please fix the highlighted fields");
    expect(screen.getByRole("combobox", { name: /host \*/i })).toHaveAttribute("aria-invalid", "true");
    // A test saves nothing, so a missing name is no reason to refuse it.
    expect(screen.getByRole("textbox", { name: /connection name/i })).not.toHaveAttribute("aria-invalid", "true");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("signs in with what the form holds, saves nothing and says how long it took", async () => {
    vi.mocked(invoke).mockResolvedValue({ elapsed_ms: 420 });
    const { onSubmit } = renderForm();
    fireEvent.change(screen.getByRole("combobox", { name: /host \*/i }), { target: { value: "10.0.0.5" } });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.click(testButton());
    const shown = await result();
    expect(shown).toHaveTextContent("Test passed: connected in 0.4 s");
    expect(shown).toHaveAttribute("role", "status");
    // A box in the colour of the outcome, not a grey line.
    expect(shown).toHaveClass("bg-success/10", "text-success");
    expect(shown).not.toHaveClass("text-muted-foreground");
    expect(invoke).toHaveBeenCalledWith("ssh_test_connection", {
      input: { host: "10.0.0.5", port: 22, auth: { type: "credential", credential_id: "c1" } },
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("clears the result once a tested value is edited", async () => {
    vi.mocked(invoke).mockResolvedValue({ elapsed_ms: 420 });
    renderForm({ id: "p", name: "p", type: "direct", host: "h", port: 22, credential_id: "c1" } as Connection);
    fireEvent.click(testButton());
    await result();
    fireEvent.change(screen.getByRole("combobox", { name: /host \*/i }), { target: { value: "other" } });
    await waitFor(() => expect(screen.queryByTestId("connection-form-test-result")).toBeNull());
  });

  it("keeps the result of a test run right after a port was typed", async () => {
    vi.mocked(invoke).mockResolvedValue({ elapsed_ms: 420 });
    renderForm({ id: "p", name: "p", type: "direct", host: "h", port: 22, credential_id: "c1" } as Connection);
    fireEvent.change(screen.getByRole("textbox", { name: /^port/i }), { target: { value: "2222" } });
    fireEvent.click(testButton());
    expect(await result()).toHaveTextContent("connected in");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("connection-form-test-result")).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ input: { port: 2222 } });
  });

  it("drops a result that arrives after the tested values were edited", async () => {
    let answer!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_test_connection" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(undefined),
    );
    renderForm({ id: "p", name: "p", type: "direct", host: "h", port: 22, credential_id: "c1" } as Connection);
    fireEvent.click(testButton());
    await waitFor(() => expect(testButton()).toBeDisabled());
    fireEvent.change(screen.getByRole("combobox", { name: /host \*/i }), { target: { value: "other" } });
    await act(async () => answer({ elapsed_ms: 420 }));
    expect(screen.queryByTestId("connection-form-test-result")).toBeNull();
    expect(testButton()).not.toBeDisabled();
  });

  it("tests a jump connection's target through its jump host", async () => {
    vi.mocked(invoke).mockResolvedValue({ elapsed_ms: 1000 });
    renderForm({
      id: "j",
      name: "via",
      type: "jump_shell",
      host: "db",
      port: 22,
      gateway_host: "bastion",
      gateway_port: 2222,
      gateway_credential_id: "g1",
      destination_host: "db",
      destination_port: 22,
      credential_id: "c1",
      proxy_command: "nc %h %p",
    } as Connection);
    fireEvent.click(testButton());
    await result();
    expect(invoke).toHaveBeenCalledWith("ssh_test_connection", {
      input: {
        host: "db",
        port: 22,
        auth: { type: "credential", credential_id: "c1" },
        jump_host: { host: "bastion", port: 2222, credential_id: "g1" },
        proxy_command: "nc %h %p",
      },
    });
  });

  it("shows the server's refusal and keeps the form as it is", async () => {
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_test_connection" ? Promise.reject("Authentication failed") : Promise.resolve(undefined),
    );
    renderForm({ id: "p", name: "p", type: "direct", host: "h", port: 22, credential_id: "c1" } as Connection);
    fireEvent.click(testButton());
    const shown = await result();
    expect(shown).toHaveTextContent("Authentication failed");
    expect(shown).toHaveAttribute("role", "alert");
    await waitFor(() => expect(testButton()).not.toBeDisabled());
  });
});
