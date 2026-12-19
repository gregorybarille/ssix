import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { InstallKeyDialog } from "@/components/credentials/InstallKeyDialog";
import { hostKeyMismatch, rejection } from "./backendErrors";

describe("InstallKeyDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls ssh_install_public_key_by_credential with prefilled values", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="example.com"
        defaultPort={2222}
        defaultUsername="root"
      />
    );

    expect((screen.getByLabelText(/Host/i) as HTMLInputElement).value).toBe(
      "example.com"
    );
    expect((screen.getByLabelText(/Username/i) as HTMLInputElement).value).toBe(
      "root"
    );

    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "p" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Install/i }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "ssh_install_public_key_by_credential",
        expect.objectContaining({
          input: expect.objectContaining({
            credential_id: "cred-1",
            host: "example.com",
            port: 2222,
            username: "root",
            password: "p",
          }),
        })
      );
    });
  });

  it("forgets the password when it closes", () => {
    const props = { onOpenChange: () => {}, credentialId: "cred-1", defaultHost: "h" };
    const { rerender, container } = render(<InstallKeyDialog open={true} {...props} />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "one-time-secret" },
    });

    rerender(<InstallKeyDialog open={false} {...props} />);

    // Closed, nothing is on screen: the secret could only stay in its state.
    expect(hookStatesOf(container, InstallKeyDialog)).not.toContain("one-time-secret");
  });

  it("surfaces backend error", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("auth failed");
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Install/i }));
    await screen.findByText(/auth failed/);
  });

  it("offers to trust a changed host key, and trusting it does not install", async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce(
        rejection(hostKeyMismatch("h", 22, "SHA256:new", "The key h:22 sent is not the one on record.")),
      )
      .mockResolvedValueOnce(undefined);
    render(
      <InstallKeyDialog open onOpenChange={() => {}} credentialId="cred-1" defaultHost="h" defaultUsername="u" />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    const trust = await screen.findByTestId("install-key-trust-host-key");
    expect(screen.queryByText(/HOST_KEY_MISMATCH/)).toBeNull();
    expect(screen.getByText("SHA256:new")).toBeInTheDocument();
    fireEvent.click(trust);
    expect(await screen.findByTestId("install-key-trust-host-key-done")).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("ssh_trust_host_key", {
      host: "h",
      port: 22,
      fingerprint: "SHA256:new",
    });
    const installs = vi.mocked(invoke).mock.calls.filter(([c]) => c === "ssh_install_public_key_by_credential");
    expect(installs).toHaveLength(1);
  });

  /*
   * P2-A3: the Port field used to silently fall back to 22 on
   * invalid input. AGENTS.md mandates parsePort + inline aria-invalid
   * + role="alert" + submit blocked while invalid. These assertions
   * lock that contract in.
   */
  it("blocks submit and shows an inline alert when the port is out of range", () => {
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />,
    );
    const portInput = screen.getByLabelText(/^Port$/i);
    fireEvent.change(portInput, { target: { value: "99999" } });
    expect(portInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(/between 1 and 65535/i);
    // Install stays enabled (the form's Save does too); the submit refuses.
    const install = screen.getByRole("button", { name: /Install/i });
    expect(install).not.toBeDisabled();
    fireEvent.click(install);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("blocks submit when the port field is empty", () => {
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />,
    );
    const portInput = screen.getByLabelText(/^Port$/i);
    fireEvent.change(portInput, { target: { value: "" } });
    expect(portInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(/required/i);
    const install = screen.getByRole("button", { name: /Install/i });
    expect(install).not.toBeDisabled();
    fireEvent.click(install);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does NOT silently coerce non-numeric port input to 22", async () => {
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />,
    );
    fireEvent.change(screen.getByLabelText(/^Port$/i), {
      target: { value: "abc" },
    });
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Install/i }));
    // Submit must NOT have been dispatched with a fallback port.
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/whole number/i);
  });

  /*
   * P2-A10: success message must live in role=status / aria-live=polite
   * (not in the visual-only green box of the previous version), and the
   * dialog must NOT auto-close — the prior 800ms setTimeout raced AT
   * announcement and dismissed the dialog mid-message. The user closes
   * via the "Done" button.
   */
  it("renders success in role=status with aria-live=polite and does NOT auto-close", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const onOpenChange = vi.fn();
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={onOpenChange}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(/installed successfully/i);
    expect(status).toHaveAttribute("aria-live", "polite");
    // Wait longer than the previous 800ms auto-close window. The
    // dialog must remain open until the user dismisses it.
    await new Promise((r) => setTimeout(r, 1000));
    expect(onOpenChange).not.toHaveBeenCalled();
    // Footer cancel button now reads "Done" once success is shown.
    expect(
      screen.getByRole("button", { name: /^Done$/i }),
    ).toBeInTheDocument();
  });

  it("renders submit error in role=alert with aria-live=assertive", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("auth failed");
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="h"
        defaultUsername="u"
      />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    const alert = await screen.findByText(/auth failed/i);
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveAttribute("aria-live", "assertive");
  });

  /*
   * After a successful install we leave
   * the dialog open and disable Install (so the user reads the
   * success message), but if they then edit Host/Port/Username
   * they're targeting a *different* host and the button must
   * re-enable. Also: the Install button label flips to "Installed"
   * (was: still "Install" but disabled — the disabled state was
   * not visible to AT and confused sighted users into clicking it
   * repeatedly).
   */
  it("after success, button labels Installed and re-enables on host edit", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    render(
      <InstallKeyDialog
        open
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="a.example"
        defaultPort={22}
        defaultUsername="root"
      />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "p" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    // After success, the button text is "Installed" and it's disabled.
    const installedBtn = await screen.findByRole("button", { name: /Installed/i });
    expect(installedBtn).toBeDisabled();
    // Editing host re-enables the button.
    fireEvent.change(screen.getByLabelText(/Host/i), {
      target: { value: "b.example" },
    });
    const installBtn = screen.getByRole("button", { name: /^Install$/i });
    expect(installBtn).not.toBeDisabled();
  });

  /*
   * Regression: after success → edit → second submit → success,
   * effectiveSuccess must restore to true. Previously dismissedSuccess
   * was never reset, so the second success left the button permanently
   * locked as "Install" (disabled) rather than "Installed".
   */
  it("after success → edit → second success, shows success again", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);
    render(
      <InstallKeyDialog
        open
        onOpenChange={() => {}}
        credentialId="cred-1"
        defaultHost="a.example"
        defaultPort={22}
        defaultUsername="root"
      />,
    );
    // First install
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "p" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByRole("button", { name: /Installed/i });

    // Edit to dismiss success and re-enable
    fireEvent.change(screen.getByLabelText(/Host/i), {
      target: { value: "b.example" },
    });
    expect(screen.getByRole("button", { name: /^Install$/i })).not.toBeDisabled();

    // Second install — success message and Installed button must reappear
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    const installedBtn = await screen.findByRole("button", { name: /Installed/i });
    expect(installedBtn).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/installed successfully/i);
  });

  it("submit button carries aria-busy while installing, and Escape does not close it", async () => {
    let resolveInvoke: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise<undefined>((res) => { resolveInvoke = res; }),
    );
    const onOpenChange = vi.fn();
    render(
      <InstallKeyDialog
        open
        onOpenChange={onOpenChange}
        credentialId="cred-1"
        defaultHost="a.example"
        defaultUsername="root"
      />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), {
      target: { value: "p" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    // While the in-flight invoke is pending, the button advertises busy.
    const busyBtn = await screen.findByRole("button", { name: /Installing/i });
    expect(busyBtn).toHaveAttribute("aria-busy", "true");
    fireEvent.keyDown(screen.getByTestId("install-key-dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
    resolveInvoke(undefined);
  });

  it("tells its caller while an install is under way", async () => {
    let resolveInvoke: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise<undefined>((res) => { resolveInvoke = res; }),
    );
    const onBusyChange = vi.fn();
    render(
      <InstallKeyDialog
        open
        onOpenChange={vi.fn()}
        credentialId="cred-1"
        defaultHost="a.example"
        defaultUsername="root"
        onBusyChange={onBusyChange}
      />,
    );
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(true));
    resolveInvoke(undefined);
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
  });

  it("follows a host corrected in the form beside it, and keeps the typed password", () => {
    const props = { open: true, onOpenChange: vi.fn(), credentialId: "cred-1", defaultUsername: "root" };
    const view = render(<InstallKeyDialog {...props} defaultHost="a.exmaple" />);
    const password = screen.getByLabelText(/One-time Password/i);
    fireEvent.change(password, { target: { value: "p" } });
    view.rerender(<InstallKeyDialog {...props} defaultHost="a.example" />);
    expect(screen.getByLabelText(/^Host/i)).toHaveValue("a.example");
    expect(password).toHaveValue("p");
  });

  it("after an install fails, a retry goes where the form now points, with the password typed again", async () => {
    let fail: (reason: string) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise((_res, rej) => { fail = rej; }),
    );
    const props = { open: true, onOpenChange: vi.fn(), credentialId: "cred-1", defaultUsername: "root" };
    const view = render(<InstallKeyDialog {...props} defaultHost="server-a" />);
    const password = screen.getByLabelText(/One-time Password/i);
    fireEvent.change(password, { target: { value: "for-a" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByRole("button", { name: /Installing/i });

    // Changed in the form while the install runs: the panel stays on server-a,
    // and its own fields cannot be edited meanwhile.
    view.rerender(<InstallKeyDialog {...props} defaultHost="server-b" />);
    expect(screen.getByLabelText(/^Host/i)).toHaveValue("server-a");
    expect(screen.getByLabelText(/^Host/i)).toBeDisabled();
    expect(password).toBeDisabled();

    fail("auth failed");
    await screen.findByText(/auth failed/);
    // The panel moves in the render after the failure lands.
    await waitFor(() => expect(screen.getByLabelText(/^Host/i)).toHaveValue("server-b"));
    expect(password).toHaveValue("");
    expect(screen.getByTestId("install-key-target-notice")).toHaveTextContent(
      "The form now points at root@server-b:22. Type the password for it again.",
    );

    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    fireEvent.change(password, { target: { value: "for-b" } });
    expect(screen.queryByTestId("install-key-target-notice")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenLastCalledWith(
        "ssh_install_public_key_by_credential",
        expect.objectContaining({ input: expect.objectContaining({ host: "server-b", password: "for-b" }) }),
      ),
    );
  });

  it("offers to trust a second changed key after the first was trusted", async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce(rejection(hostKeyMismatch("bastion", 22, "SHA256:jump", "Jump key changed.")))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(rejection(hostKeyMismatch("target-key", 22, "SHA256:target", "Target key changed.")));
    render(<InstallKeyDialog open onOpenChange={() => {}} credentialId="c" defaultHost="h" defaultUsername="u" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    fireEvent.click(await screen.findByTestId("install-key-trust-host-key"));
    await screen.findByTestId("install-key-trust-host-key-done");
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });
    await screen.findByText("SHA256:target");
    expect(screen.getByTestId("install-key-trust-host-key")).toBeInTheDocument();
  });

  it("does not take a space added to the form's host during an install for another server", async () => {
    let fail: (reason: string) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((_res, rej) => { fail = rej; }));
    const props = { open: true, onOpenChange: vi.fn(), credentialId: "cred-1", defaultUsername: "root" };
    const view = render(<InstallKeyDialog {...props} defaultHost="server-a" />);
    const password = screen.getByLabelText(/One-time Password/i);
    fireEvent.change(password, { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByRole("button", { name: /Installing/i });
    view.rerender(<InstallKeyDialog {...props} defaultHost="server-a " />);
    fail("auth failed");
    await screen.findByText(/auth failed/);
    expect(password).toHaveValue("p");
    expect(screen.queryByTestId("install-key-target-notice")).toBeNull();
  });

  it("after a failed install with the form unchanged, keeps the password for a retry", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("auth failed");
    render(<InstallKeyDialog open onOpenChange={vi.fn()} credentialId="cred-1" defaultHost="server-a" defaultUsername="root" />);
    const password = screen.getByLabelText(/One-time Password/i);
    fireEvent.change(password, { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByText(/auth failed/);
    expect(password).toHaveValue("p");
    expect(screen.queryByTestId("install-key-target-notice")).toBeNull();
  });

  it("after a successful install, stays on the server it installed on", async () => {
    let done: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<undefined>((res) => { done = res; }));
    const props = { open: true, onOpenChange: vi.fn(), credentialId: "cred-1", defaultUsername: "root" };
    const view = render(<InstallKeyDialog {...props} defaultHost="server-a" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));
    await screen.findByRole("button", { name: /Installing/i });
    view.rerender(<InstallKeyDialog {...props} defaultHost="server-b" />);
    done(undefined);
    await screen.findByText("Public key installed successfully.");
    expect(screen.getByLabelText(/^Host/i)).toHaveValue("server-a");
    expect(screen.queryByTestId("install-key-target-notice")).toBeNull();
  });

  /*
   * Required text fields advertise
   * required-state to AT via aria-required, not just a visual
   * '*' in the label. The asterisk is announced inconsistently
   * (some screen readers read 'asterisk', some skip it). On
   * submit error, the corresponding empty field flips
   * aria-invalid so AT can locate the offending control.
   */
  it("marks required text fields with aria-required, and says a blank one is required under it", async () => {
    render(
      <InstallKeyDialog
        open={true}
        onOpenChange={() => {}}
        credentialId="cred-1"
      />
    );

    const host = screen.getByLabelText(/Host/i) as HTMLInputElement;
    const user = screen.getByLabelText(/Username/i) as HTMLInputElement;
    const pw = screen.getByLabelText(/One-time Password/i) as HTMLInputElement;

    expect(host).toHaveAttribute("aria-required", "true");
    expect(user).toHaveAttribute("aria-required", "true");
    expect(pw).toHaveAttribute("aria-required", "true");

    fireEvent.change(host, { target: { value: "example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Install$/i }));

    // Each message is under its own field, which names it.
    expect(user).toHaveAttribute("aria-invalid", "true");
    expect(user).toHaveAttribute("aria-describedby", "install-user-error");
    expect(document.getElementById("install-user-error")).toHaveTextContent("Username is required");
    expect(pw).toHaveAttribute("aria-invalid", "true");
    expect(pw).toHaveAttribute("aria-describedby", "install-pw-error");
    expect(document.getElementById("install-pw-error")).toHaveTextContent("Password is required");
    expect(invoke).not.toHaveBeenCalled();
    // Host was provided so it should NOT be marked invalid.
    expect(host).toHaveAttribute("aria-invalid", "false");

    // Typing in a field takes its message away.
    fireEvent.change(user, { target: { value: "root" } });
    expect(document.getElementById("install-user-error")).toBeNull();
    expect(user).not.toHaveAttribute("aria-invalid");
  });

  it("refuses a host the backend would refuse, under the Host field, without calling it", async () => {
    render(<InstallKeyDialog open onOpenChange={() => {}} credentialId="c" defaultHost="h" defaultUsername="u" />);
    const host = screen.getByLabelText(/^Host/i);
    fireEvent.change(host, { target: { value: "-oProxyCommand=x" } });
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await waitFor(() => expect(host).toHaveAttribute("aria-invalid", "true"));
    expect(host).toHaveAttribute("aria-describedby", "install-host-error");
    expect(document.getElementById("install-host-error")).toHaveTextContent(/not start with - or #/);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.change(host, { target: { value: "ok.example" } });
    expect(host).toHaveAttribute("aria-invalid", "false");
  });

  it("uses the form's alias, jump host and proxy only for the form's host", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    render(
      <InstallKeyDialog
        open
        onOpenChange={() => {}}
        credentialId="c"
        defaultHost="web.example"
        defaultPort={22}
        defaultUsername="u"
        hostKeyAlias="web-key"
        jumpHost={{ host: "bastion", port: 22, credentialId: "j" }}
        proxyCommand="nc %h %p"
      />,
    );
    expect(screen.getByTestId("install-key-dialog")).toHaveTextContent("Goes through the jump host bastion:22");
    expect(screen.queryByTestId("install-key-route-note")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "db.example" } });
    expect(screen.getByTestId("install-key-dialog")).not.toHaveTextContent("Goes through the jump host");
    expect(screen.getByTestId("install-key-route-note")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    const input = (vi.mocked(invoke).mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input).toMatchObject({ host: "db.example", host_key_alias: undefined, jump_host: undefined, proxy_command: undefined });
    vi.mocked(invoke).mockReset();
  });

  const jumpProps = {
    open: true,
    onOpenChange: () => {},
    credentialId: "c",
    defaultPort: 22,
    defaultUsername: "u",
    hostKeyAlias: "web-key",
    jumpHost: { host: "bastion", port: 2222, credentialId: "j" },
  };

  it("shows the route an install used, whatever the form becomes meanwhile", async () => {
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((res) => { finish = res; }));
    const view = render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" />);
    const dialog = screen.getByTestId("install-key-dialog");
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByRole("button", { name: /Installing/i });

    view.rerender(<InstallKeyDialog {...jumpProps} defaultHost="other.example" />);
    expect(dialog).toHaveTextContent("Goes through the jump host bastion:2222");
    expect(screen.queryByTestId("install-key-route-note")).toBeNull();
    view.rerender(
      <InstallKeyDialog {...jumpProps} defaultHost="other.example" jumpHost={{ host: "", port: 2222, credentialId: "j" }} />,
    );
    expect(dialog).toHaveTextContent("Goes through the jump host bastion:2222");

    await act(async () => { finish(undefined); });
    expect(screen.getByText("Public key installed successfully.")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Goes through the jump host bastion:2222");
    expect(screen.queryByTestId("install-key-route-note")).toBeNull();
  });

  it("refuses a retry through a jump host the form emptied meanwhile, without calling the backend", async () => {
    let fail: (reason: string) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((_res, rej) => { fail = rej; }));
    const view = render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByRole("button", { name: /Installing/i });
    view.rerender(
      <InstallKeyDialog {...jumpProps} defaultHost="web.example" jumpHost={{ host: "", port: 2222, credentialId: "j" }} />,
    );
    await act(async () => { fail("auth failed"); });
    expect(screen.getByTestId("install-key-dialog")).not.toHaveTextContent("Goes through the jump host");

    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByText("The form's jump host is required");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("refuses an install through a jump host without a credential, without calling the backend", async () => {
    render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" jumpHost={{ host: "bastion", port: 22, credentialId: "" }} />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByText(/The form's jump host has no credential/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["host key alias", { hostKeyAlias: "prod db" }, /The form's host key alias must be at most 255 characters/],
    ["proxy command", { proxyCommand: "nc %x" }, /The form's proxy command: Unknown token %x/],
  ])("refuses a %s the form took a bad value for meanwhile, without calling the backend", async (_name, changed, message) => {
    const view = render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    view.rerender(<InstallKeyDialog {...jumpProps} defaultHost="web.example" {...changed} />);
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByText(message);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses to follow the form while its port is in error", async () => {
    render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" formPortError="The form's Port: Port is required" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByText("The form's Port: Port is required");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("shows only the last submit's errors, not an earlier install's", async () => {
    let fail: (reason: string) => void = () => {};
    vi.mocked(invoke)
      .mockRejectedValueOnce(rejection(hostKeyMismatch("h", 22, "SHA256:new", "The key h:22 sent is not the one on record.")))
      .mockImplementationOnce(() => new Promise((_res, rej) => { fail = rej; }));
    render(<InstallKeyDialog open onOpenChange={() => {}} credentialId="c" defaultHost="h" defaultUsername="u" />);
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByTestId("install-key-trust-host-key");

    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "-x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    expect(document.getElementById("install-host-error")).toBeInTheDocument();
    expect(screen.queryByTestId("install-key-trust-host-key")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "h" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByRole("button", { name: /Installing/i });
    expect(screen.queryByTestId("install-key-trust-host-key")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { fail("auth failed"); });
    expect(screen.getByText("auth failed")).toBeInTheDocument();
  });

  it("does not call an empty Host another host than the form's", () => {
    render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" />);
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: " " } });
    expect(screen.queryByTestId("install-key-route-note")).toBeNull();
  });

  it("takes the form's host in another case for the form's host", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    render(<InstallKeyDialog {...jumpProps} defaultHost="web.example" />);
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: " Web.Example" } });
    expect(screen.queryByTestId("install-key-route-note")).toBeNull();
    fireEvent.change(screen.getByLabelText(/One-time Password/i), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    const input = (vi.mocked(invoke).mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input).toMatchObject({ host_key_alias: "web-key", jump_host: { host: "bastion", port: 2222, credential_id: "j" } });
  });

  it("after a failed install, keeps the password when the form only changed the host's case", async () => {
    let fail: (reason: string) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((_res, rej) => { fail = rej; }));
    const props = { open: true, onOpenChange: vi.fn(), credentialId: "cred-1", defaultUsername: "root" };
    const view = render(<InstallKeyDialog {...props} defaultHost="server-a" />);
    const password = screen.getByLabelText(/One-time Password/i);
    fireEvent.change(password, { target: { value: "for-a" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    await screen.findByRole("button", { name: /Installing/i });
    view.rerender(<InstallKeyDialog {...props} defaultHost="Server-A" />);
    await act(async () => { fail("auth failed"); });
    await screen.findByText(/auth failed/);
    expect(password).toHaveValue("for-a");
    expect(screen.queryByTestId("install-key-target-notice")).toBeNull();
  });

  it("shows a port error and a host error together", () => {
    render(<InstallKeyDialog open onOpenChange={() => {}} credentialId="c" defaultHost="h" defaultUsername="u" />);
    fireEvent.change(screen.getByLabelText(/^Port/i), { target: { value: "99999" } });
    fireEvent.change(screen.getByLabelText(/^Host/i), { target: { value: "-x" } });
    fireEvent.click(screen.getByTestId("install-key-submit"));
    expect(document.getElementById("install-port-error")).toBeInTheDocument();
    expect(document.getElementById("install-host-error")).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});

/**
 * The `useState` values of every mounted `component` under `container`. Reads
 * React's fiber tree, which is internal: kept to this file's one test.
 */
function hookStatesOf(container: HTMLElement, component: unknown): unknown[] {
  type Fiber = { type: unknown; memoizedState: unknown; child: Fiber | null; sibling: Fiber | null };
  type Hook = { memoizedState: unknown; next: Hook | null };
  const key = Object.keys(container).find((k) => k.startsWith("__reactContainer$"));
  const values: unknown[] = [];
  const visit = (fiber: Fiber | null) => {
    for (; fiber; fiber = fiber.sibling) {
      if (fiber.type === component) {
        for (let hook = fiber.memoizedState as Hook | null; hook; hook = hook.next) {
          values.push(hook.memoizedState);
        }
      }
      visit(fiber.child);
    }
  };
  visit(key ? (container as unknown as Record<string, Fiber>)[key] : null);
  expect(values.length).toBeGreaterThan(0);
  return values;
}
