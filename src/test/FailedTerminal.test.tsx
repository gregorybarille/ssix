import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FailedTerminal } from "@/components/terminal/FailedTerminal";
import type { CommandError, Connection } from "@/types";
import { useSecretsStore } from "@/store/useSecretsStore";
import { invoke } from "@/lib/tauri";
import { hostKeyMismatch, otherError, rejection } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const MISMATCH = hostKeyMismatch(
  "10.0.0.1",
  22,
  "SHA256:abc",
  "The host key for 10.0.0.1:22 has changed. If you expect this change, trust the new key.",
);

const conn: Connection = {
  id: "c1",
  name: "prod",
  host: "10.0.0.1",
  port: 22,
  type: "direct",
};

describe("FailedTerminal", () => {
  it("draws its actions as buttons of one width, one word each", () => {
    render(
      <FailedTerminal
        connectionName="prod"
        error={otherError("connection refused")}
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const buttons = screen.getAllByRole("button");
    // The main action last, on the right, as in a dialog footer.
    expect(buttons.map((b) => b.textContent)).toEqual(["Dismiss", "Edit…", "Retry"]);
    // One row that never wraps: narrow, the buttons show their icon alone.
    const row = buttons[0].parentElement!;
    expect(row).toHaveClass("@container", "@min-[22.5rem]:[&>button]:min-w-28");
    expect(row.className).not.toMatch(/flex-wrap/);
    for (const button of buttons) {
      expect(button.querySelector("svg")).not.toBeNull();
      expect(button.querySelector("span")).toHaveClass("@max-[22.5rem]:sr-only");
    }
    // Dismiss has a border like Edit: it read as plain text.
    expect(buttons.map((b) => b.dataset.variant)).toEqual(["outline", "outline", "default"]);
  });

  it("shows a long reason in two lines, and whole behind the title's ?", async () => {
    const long = `Authentication failed: ${"the server refused the key offered. ".repeat(4)}`;
    render(
      <FailedTerminal
        connectionName="prod"
        error={otherError(long)}
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const help = screen.getByRole("button", { name: "About the error" });
    expect(screen.getByRole("alert").querySelector(".line-clamp-2")!.textContent).toBe(long);
    await userEvent.click(help);
    expect((await screen.findAllByText(long.trim(), { normalizer: (t) => t.trim() })).length).toBeGreaterThan(0);
  });

  it("has no ? for a short reason", () => {
    render(
      <FailedTerminal
        connectionName="prod"
        error={otherError("connection refused")}
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /^About/ })).toBeNull();
  });

  /*
   * Connection failures must be announced to screen
   * readers. The whole status block (heading + backend's error
   * string) is wrapped in role=alert + aria-live=assertive when
   * `error` is set, so AT announces it as soon as the FailedTerminal
   * mounts or the error changes between retries.
   */
  it("error state exposes role=alert + aria-live=assertive", () => {
    render(
      <FailedTerminal
        connectionName="prod"
        error={otherError("connection refused")}
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    expect(alert).toHaveAttribute("aria-atomic", "true");
    expect(alert.textContent).toMatch(/Could not connect to prod/);
    expect(alert.textContent).toMatch(/connection refused/);
  });

  /*
   * Connecting state must NOT be assertive — it's an in-progress
   * status, not an emergency. Use role=status + aria-live=polite so
   * AT informs the user without interrupting their current speech.
   */
  it("connecting state uses role=status + aria-live=polite", () => {
    render(
      <FailedTerminal
        connectionName="prod"
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toMatch(/Connecting to prod/);
  });

  it("AlertCircle decoration is aria-hidden", () => {
    const { container } = render(
      <FailedTerminal
        connectionName="prod"
        error={otherError("boom")}
        connection={conn}
        isVisible
        onRetry={vi.fn()}
        onEdit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    // AlertCircle renders an SVG; it should be aria-hidden so AT
    // doesn't double-announce ("warning Could not connect to prod").
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });

  describe("host key mismatch", () => {
    beforeEach(() => {
      invokeMock.mockReset();
    });

    it("explains the mismatch and offers to trust the new key", () => {
      render(
        <FailedTerminal
          connectionName="prod"
          error={MISMATCH}
          connection={conn}
          isVisible
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByRole("alert").textContent).toMatch(/Host key for 10.0.0.1:22 has changed/);
      expect(screen.getByText("SHA256:abc")).toHaveClass("truncate", "font-mono");
      // One short sentence on screen; the backend's whole explanation behind the ?.
      expect(screen.getByText(/The server was reinstalled, or someone may be intercepting/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "About the changed host key" })).toBeInTheDocument();
      const shown = screen.getByRole("alert").cloneNode(true) as HTMLElement;
      shown.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
      expect(shown.textContent).not.toMatch(/If you expect this change/);
      // The code and the key are on the container, for E2E and diagnostics.
      const failed = screen.getByTestId("failed-terminal");
      expect(failed).toHaveAttribute("data-error", MISMATCH.message);
      expect(failed).toHaveAttribute("data-error-code", "host_key_mismatch");
      expect(failed).toHaveAttribute("data-host-key", "host=10.0.0.1 port=22 fingerprint=SHA256:abc");
      expect(screen.getByTestId("trust-host-key-button")).toBeEnabled();
    });

    it("offers only Dismiss, then Trust on the right in the warning color", () => {
      render(
        <FailedTerminal
          connectionName="prod"
          error={MISMATCH}
          connection={conn}
          isVisible
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      const row = screen.getByTestId("trust-host-key-button").parentElement!;
      const buttons = [...row.querySelectorAll("button")];
      expect(buttons.map((b) => b.dataset.testid)).toEqual(["failed-terminal-dismiss", "trust-host-key-button"]);
      expect(buttons[1].dataset.variant).toBe("warning");
      expect(row).toHaveClass("@min-[15rem]:[&>button]:min-w-28");
    });

    it("says on screen when the key changed again after Trust, and not the plain change twice", () => {
      const again = hostKeyMismatch(
        "10.0.0.1",
        22,
        "SHA256:def",
        "The host key for 10.0.0.1:22 changed again, so it is not the key you chose to trust. This happens when…",
      );
      const { rerender } = render(
        <FailedTerminal connectionName="prod" error={MISMATCH} connection={conn} isVisible onRetry={vi.fn()} onEdit={vi.fn()} onClose={vi.fn()} />,
      );
      const visible = () => {
        const shown = screen.getByRole("alert").cloneNode(true) as HTMLElement;
        shown.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
        return shown.textContent ?? "";
      };
      expect(visible()).not.toMatch(/The host key for 10.0.0.1:22 has changed\./);
      rerender(
        <FailedTerminal connectionName="prod" error={again} connection={conn} isVisible onRetry={vi.fn()} onEdit={vi.fn()} onClose={vi.fn()} />,
      );
      expect(visible()).toContain("changed again, so it is not the key you chose to trust.");
      expect(visible()).not.toMatch(/This happens when/);
    });

    it("trusts the fingerprint shown then retries the connection", async () => {
      invokeMock.mockResolvedValue(true);
      const onRetry = vi.fn();
      render(
        <FailedTerminal
          connectionName="prod"
          error={MISMATCH}
          connection={conn}
          isVisible
          onRetry={onRetry}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      await userEvent.click(screen.getByTestId("trust-host-key-button"));
      await waitFor(() => expect(onRetry).toHaveBeenCalledWith(conn));
      expect(invokeMock).toHaveBeenCalledWith("ssh_trust_host_key", {
        host: "10.0.0.1",
        port: 22,
        fingerprint: "SHA256:abc",
      });
    });

    it("shows the backend error and does not retry when trusting fails", async () => {
      invokeMock.mockRejectedValue(rejection("known_hosts is unreadable"));
      const onRetry = vi.fn();
      render(
        <FailedTerminal
          connectionName="prod"
          error={MISMATCH}
          connection={conn}
          isVisible
          onRetry={onRetry}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      await userEvent.click(screen.getByTestId("trust-host-key-button"));
      await screen.findByText("known_hosts is unreadable");
      expect(onRetry).not.toHaveBeenCalled();
    });

    it("has no trust button for ordinary failures", () => {
      render(
        <FailedTerminal
          connectionName="prod"
          error={otherError("connection refused")}
          connection={conn}
          isVisible
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.queryByTestId("trust-host-key-button")).not.toBeInTheDocument();
    });
  });

  describe("locked passwords", () => {
    const locked = { code: "secrets_locked", message: "Saved passwords and keys are locked." } as const;
    const show = (error: CommandError) =>
      render(
        <FailedTerminal
          connectionName="prod"
          error={error}
          connection={conn}
          isVisible
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onClose={vi.fn()}
        />,
      );

    it("offers the master password panel beside Retry", async () => {
      useSecretsStore.setState({ dialog: null });
      show(locked);
      await userEvent.click(screen.getByTestId("failed-terminal-unlock"));
      expect(useSecretsStore.getState().dialog).toBe("unlock");
      expect(screen.getByTestId("failed-terminal-retry")).toBeEnabled();
    });

    it("offers nothing for any other failure", () => {
      show(otherError("connection refused"));
      expect(screen.queryByTestId("failed-terminal-unlock")).toBeNull();
    });
  });
});
