import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { GenerateKeyDialog } from "@/components/GenerateKeyDialog";
import { invoke } from "@/lib/tauri";

vi.mock("@/lib/tauri", () => ({
  invoke: vi.fn(),
}));

describe("GenerateKeyDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
   * Audit-3 P2#9: storage picker was three hand-rolled
   * <input type=radio> with `accent-primary` — different glyph per
   * OS, no theme tokens, no consistent focus ring. Now goes through
   * the shared <RadioGroup> primitive (Radix-backed). Pin the
   * structural a11y contract:
   *   - role=radiogroup with an accessible name (aria-labelledby)
   *   - exactly three role=radio children
   *   - aria-checked toggling on click
   *   - no native <input type="radio"> remain visible to AT
   */
  it("storage picker is a proper radiogroup with three radio options", () => {
    render(
      <GenerateKeyDialog
        open
        onOpenChange={vi.fn()}
        onGenerated={vi.fn()}
      />,
    );
    const group = screen.getByRole("radiogroup");
    expect(group).toHaveAccessibleName(/storage/i);

    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(3);

    // Default starts checked.
    expect(radios[0]).toHaveAttribute("aria-checked", "true");
    expect(radios[1]).toHaveAttribute("aria-checked", "false");
    expect(radios[2]).toHaveAttribute("aria-checked", "false");

    // Click custom_path.
    fireEvent.click(radios[1]);
    expect(radios[0]).toHaveAttribute("aria-checked", "false");
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
  });

  it("shows a comment with a control character under its field and generates nothing", async () => {
    render(<GenerateKeyDialog open onOpenChange={vi.fn()} onGenerated={vi.fn()} />);
    const comment = screen.getByLabelText(/comment/i);
    fireEvent.change(comment, { target: { value: "me\tlaptop" } });
    expect(screen.getByText("Key comment must not contain control characters")).toHaveAttribute(
      "id",
      "key-comment-error",
    );
    expect(comment).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByTestId("generate-key-submit"));
    await waitFor(() => expect(screen.getByTestId("generate-key-submit")).not.toBeDisabled());
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not expose any visible native radio inputs", () => {
    render(
      <GenerateKeyDialog
        open
        onOpenChange={vi.fn()}
        onGenerated={vi.fn()}
      />,
    );
    // Radix may render a hidden form-shim input; if so it must be
    // aria-hidden so AT only sees the role=radio button.
    document.querySelectorAll('input[type="radio"]').forEach((n) => {
      expect(n).toHaveAttribute("aria-hidden", "true");
    });
    // The actual a11y radios are buttons, not inputs.
    const radios = screen.getAllByRole("radio");
    radios.forEach((r) => expect(r.tagName).toBe("BUTTON"));
  });

  /*
   * Audit-3 P2#10: error message was a plain <p> — silent to
   * screen readers. Submit-blocking errors must be role=alert +
   * aria-live=assertive so AT announces them when they appear.
   */
  it("surfaces submit errors via role=alert + aria-live=assertive", async () => {
    vi.mocked(invoke).mockRejectedValue("backend exploded");
    render(
      <GenerateKeyDialog
        open
        onOpenChange={vi.fn()}
        onGenerated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^generate$/i }));
    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveAttribute("aria-live", "assertive");
      expect(alert.textContent).toMatch(/backend exploded/);
    });
  });

  it.each([
    ["the passphrase it encrypted the key with", "secret-pp"],
    ["an empty passphrase for an unencrypted key", ""],
  ])("hands back %s", async (_label, passphrase) => {
    const key = { private_key_path: "/k", private_key: "PEM", public_key: "ssh-ed25519 AAAA" };
    vi.mocked(invoke).mockResolvedValue(key);
    const onGenerated = vi.fn();
    render(<GenerateKeyDialog open onOpenChange={vi.fn()} onGenerated={onGenerated} />);
    fireEvent.change(screen.getByTestId("generate-key-passphrase"), {
      target: { value: passphrase },
    });
    fireEvent.click(screen.getByTestId("generate-key-submit"));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledWith(key, "default", passphrase));
  });

  it("blocks custom_path submit with an empty path and announces the error", async () => {
    render(
      <GenerateKeyDialog
        open
        onOpenChange={vi.fn()}
        onGenerated={vi.fn()}
      />,
    );
    // Switch to custom_path.
    const radios = within(screen.getByRole("radiogroup")).getAllByRole("radio");
    fireEvent.click(radios[1]);
    fireEvent.click(screen.getByRole("button", { name: /^generate$/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/custom path is required/i);
    });
    // invoke must NOT have been called — the client-side guard fired.
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty path", "  ", "Custom path is required"],
    ["a path under ~, which nothing expands", "~/id_x", "Custom path must be an absolute path; ~ is not expanded"],
    ["a relative path", "keys/id_x", "Custom path must be an absolute path; ~ is not expanded"],
  ])("shows %s under the path field and generates nothing", async (_label, path, message) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    render(<GenerateKeyDialog open onOpenChange={vi.fn()} onGenerated={vi.fn()} />);
    fireEvent.click(screen.getByTestId("generate-key-storage-custom"));
    const field = screen.getByTestId("generate-key-custom-path");
    fireEvent.change(field, { target: { value: path } });
    fireEvent.click(screen.getByTestId("generate-key-submit"));
    const error = await screen.findByTestId("generate-key-custom-path-error");
    expect(error).toHaveTextContent(message);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field.getAttribute("aria-describedby")).toContain(error.id);
    expect(screen.queryByTestId("generate-key-error")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();

    // Typing clears it.
    fireEvent.change(field, { target: { value: "/home/me/.ssh/id_x" } });
    expect(screen.queryByTestId("generate-key-custom-path-error")).toBeNull();
    expect(field).not.toHaveAttribute("aria-invalid", "true");
  });

  it("does not keep a path error once another storage is picked", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    render(<GenerateKeyDialog open onOpenChange={vi.fn()} onGenerated={vi.fn()} />);
    fireEvent.click(screen.getByTestId("generate-key-storage-custom"));
    fireEvent.change(screen.getByTestId("generate-key-custom-path"), { target: { value: "~/x" } });
    fireEvent.click(screen.getByTestId("generate-key-submit"));
    await screen.findByTestId("generate-key-custom-path-error");
    fireEvent.click(screen.getByRole("radio", { name: /Default/ }));
    fireEvent.click(screen.getByTestId("generate-key-storage-custom"));
    expect(screen.queryByTestId("generate-key-custom-path-error")).toBeNull();
  });
});
