import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import type { Connection, Credential } from "@/types";
import { chooseSelectValue } from "./radixSelect";
import { useViewStore } from "@/store/useViewStore";
import { useToastStore } from "@/store/useToastStore";

const k1 = { id: "k1", name: "key-one", username: "alice", type: "ssh_key", private_key_path: "/k1" } as Credential;
const k2 = { id: "k2", name: "key-two", username: "bob", type: "ssh_key", private_key_path: "/k2" } as Credential;
const connA = { id: "a", name: "A", host: "a.example", port: 22, credential_id: "k1", type: "direct", tags: [] } as Connection;
const connB = { id: "b", name: "B", host: "b.example", port: 2222, credential_id: "k2", type: "direct", tags: [] } as Connection;
const props = { credentials: [k1, k2], onSubmit: async () => {}, onOpenChange: () => {} };

describe("the install panel of the connection form", () => {
  it("does not come back, with the last connection's key, when the form opens for another", async () => {
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-dialog")).toBeInTheDocument();

    view.rerender(<ConnectionForm open={false} connection={null} {...props} />);
    await act(async () => {});
    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
  });

  it("closes when another connection is put in the open form", async () => {
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
  });

  it("goes with its connection even with an install under way, and opens empty for the next", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw-for-a" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    await act(async () => { finish(undefined); });

    // The one-time password typed for A's host must not wait in B's panel.
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-host")).toHaveValue("b.example");
    expect(screen.getByTestId("install-key-password")).toHaveValue("");
    vi.mocked(invoke).mockReset();
  });

  it("on a jump connection, installs on the target being edited", async () => {
    const jump = {
      id: "j",
      name: "J",
      type: "jump_shell",
      host: "old-target.example",
      port: 22,
      gateway_host: "bastion.example",
      gateway_port: 22,
      gateway_credential_id: "k2",
      destination_host: "old-target.example",
      destination_port: 22,
      credential_id: "k1",
      tags: [],
    } as Connection;
    render(<ConnectionForm open connection={jump} {...props} />);
    await act(async () => {});
    fireEvent.change(screen.getByTestId("connection-form-target-host"), {
      target: { value: "new-target.example" },
    });
    fireEvent.change(screen.getByTestId("connection-form-target-port"), { target: { value: "2200" } });
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-host")).toHaveValue("new-target.example");
    expect(screen.getByTestId("install-key-port")).toHaveValue("2200");
  });

  it("is offered on a new jump connection once its target is typed", async () => {
    Element.prototype.scrollIntoView = () => {};
    render(<ConnectionForm open connection={null} {...props} />);
    await act(async () => {});
    chooseSelectValue(screen.getByTestId("connection-form-type"), "jump_shell");
    await act(async () => {});
    await pick("key-one");
    expect(screen.queryByLabelText("Install key on remote")).toBeNull();
    // The jump host is not the target: the key does not go there.
    fireEvent.change(screen.getByTestId("connection-form-hop-host"), { target: { value: "bastion" } });
    expect(screen.queryByLabelText("Install key on remote")).toBeNull();
    fireEvent.change(screen.getByTestId("connection-form-target-host"), {
      target: { value: "target.example" },
    });
    // The install goes through the jump host, which signs in with its own credential.
    expect(screen.queryByLabelText("Install key on remote")).toBeNull();
    await pick("key-two", "connection-form-hop-credential");
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-host")).toHaveValue("target.example");
  });

  it("on a jump connection, goes through the jump host and checks the key under the alias", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue(undefined);
    const jump = {
      id: "j",
      name: "J",
      type: "jump_shell",
      host: "target.example",
      port: 22,
      gateway_host: "bastion.example",
      gateway_port: 2222,
      gateway_credential_id: "k2",
      destination_host: "target.example",
      destination_port: 22,
      credential_id: "k1",
      host_key_alias: "target-key",
      proxy_command: "nc %h %p",
      tags: [],
    } as Connection;
    render(<ConnectionForm open connection={jump} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-dialog")).toHaveTextContent(
      "Goes through the jump host bastion.example:2222",
    );
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });
    expect(invoke).toHaveBeenCalledWith("ssh_install_public_key_by_credential", {
      input: expect.objectContaining({
        host: "target.example",
        password: "pw",
        host_key_alias: "target-key",
        jump_host: { host: "bastion.example", port: 2222, credential_id: "k2" },
        proxy_command: "nc %h %p",
      }),
    });
    vi.mocked(invoke).mockReset();
  });

  it("checks the route's fields under each field before opening the panel", async () => {
    const bad = {
      ...connA,
      type: "jump_shell",
      gateway_host: "bastion example",
      gateway_port: 22,
      gateway_credential_id: "k2",
      destination_host: "target.example",
      destination_port: 22,
      host_key_alias: "a b",
      proxy_command: "nc %x",
    } as Connection;
    render(<ConnectionForm open connection={bad} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    expect(screen.getByLabelText("Host Key Alias")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Host key alias must be at most 255/)).toBeInTheDocument();
    expect(screen.getByTestId("connection-form-proxy-command-error")).toHaveTextContent("%x");
    expect(document.getElementById("gateway_host-error")).toHaveTextContent(/must be at most 255/);
  });

  it("keeps the form, and its view, while an install runs", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    useViewStore.setState({ view: "connections" });
    const onOpenChange = vi.fn();
    render(<ConnectionForm open connection={connA} {...props} onOpenChange={onOpenChange} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    act(() => useViewStore.getState().setView("settings"));
    expect(useViewStore.getState().view).toBe("connections");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(useToastStore.getState().toast?.message).toBe("A key is being installed: wait for it to end.");
    // Neither Cancel nor Save can close it meanwhile.
    expect(screen.getByTestId("connection-form-cancel")).toBeDisabled();
    expect(screen.getByTestId("connection-form-submit")).toBeDisabled();

    await act(async () => { finish(undefined); });
    expect(screen.getByTestId("connection-form-cancel")).not.toBeDisabled();
    act(() => useViewStore.getState().setView("settings"));
    expect(useViewStore.getState().view).toBe("settings");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    vi.mocked(invoke).mockReset();
  });

  it("keeps the host it started with while an install runs", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    // The form beside the panel is still live.
    fireEvent.change(screen.getByTestId("connection-form-host"), { target: { value: "other.example" } });
    expect(screen.getByTestId("install-key-host")).toHaveValue("a.example");
    await act(async () => { finish(undefined); });
    expect(screen.getByText("Public key installed successfully.")).toBeInTheDocument();
    expect(screen.getByTestId("install-key-host")).toHaveValue("a.example");
    expect(invoke).toHaveBeenCalledWith("ssh_install_public_key_by_credential", {
      input: expect.objectContaining({ host: "a.example" }),
    });
    vi.mocked(invoke).mockReset();
  });

  const jumpConn = {
    id: "j",
    name: "J",
    type: "jump_shell",
    host: "target.example",
    port: 22,
    gateway_host: "bastion.example",
    gateway_port: 2222,
    gateway_credential_id: "k2",
    destination_host: "target.example",
    destination_port: 22,
    credential_id: "k1",
    tags: [],
  } as Connection;

  it("refuses to open with a port in error, instead of using the saved port", async () => {
    render(<ConnectionForm open connection={jumpConn} {...props} />);
    await act(async () => {});
    fireEvent.change(screen.getByTestId("connection-form-hop-port"), { target: { value: "99999" } });
    fireEvent.change(screen.getByTestId("connection-form-target-port"), { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    expect(screen.getByTestId("connection-form-hop-port")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("connection-form-target-port")).toHaveAttribute("aria-invalid", "true");
  });

  it("with the panel open, refuses to install while a port of the form is in error", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    render(<ConnectionForm open connection={jumpConn} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    fireEvent.change(screen.getByTestId("connection-form-hop-port"), { target: { value: "99999" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });
    expect(screen.getByText("The form's Jump host port: Port must be between 1 and 65535")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("connection-form-hop-port"), { target: { value: "2222" } });
    fireEvent.change(screen.getByTestId("connection-form-target-port"), { target: { value: "99999" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });
    expect(screen.getByText("The form's Target port: Port must be between 1 and 65535")).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "ssh_install_public_key_by_credential")).toBe(false);
  });

  it("keeps the panel and shows the result when the route is cleared during an install", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    render(<ConnectionForm open connection={jumpConn} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    fireEvent.change(screen.getByTestId("connection-form-hop-host"), { target: { value: "" } });
    expect(screen.queryByLabelText("Install key on remote")).toBeNull();
    expect(screen.getByTestId("install-key-dialog")).toBeInTheDocument();
    await act(async () => { finish(undefined); });
    expect(screen.getByText("Public key installed successfully.")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("install-key-close"));
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    vi.mocked(invoke).mockReset();
  });

  it("keeps the panel only for an install that was sent, not for a refused submit", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    render(<ConnectionForm open connection={jumpConn} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });
    expect(screen.getByText("Password is required")).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "ssh_install_public_key_by_credential")).toBe(false);

    fireEvent.change(screen.getByTestId("connection-form-hop-host"), { target: { value: "" } });
    await waitFor(() => expect(screen.queryByTestId("install-key-dialog")).toBeNull());
  });

  const pick = async (name: string, testId = "connection-form-credential") => {
    fireEvent.keyDown(screen.getByTestId(testId), { key: "ArrowDown" });
    await act(async () => {});
    const option = screen.getAllByRole("option").find((o) => o.textContent?.includes(name))!;
    await act(async () => { fireEvent.click(option); });
  };
  const pass = { id: "p1", name: "pass", username: "carol", type: "password", password: "" } as Credential;
  const all = { ...props, credentials: [k1, k2, pass] };

  it("is over once its key left the form: picking a key again does not bring it back", async () => {
    Element.prototype.scrollIntoView = () => {};
    render(<ConnectionForm open connection={connA} {...all} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    await pick("pass");
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    await pick("key-two");
    expect(screen.getByLabelText("Install key on remote")).toBeInTheDocument();
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
  });

  it("starts over, password included, when opened for another key", async () => {
    Element.prototype.scrollIntoView = () => {};
    render(<ConnectionForm open connection={connA} {...all} />);
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "typed" } });
    await pick("key-two");
    // Still the panel of key-one, as it was opened.
    expect(screen.getByTestId("install-key-password")).toHaveValue("typed");
    fireEvent.click(screen.getByLabelText("Install key on remote"));
    expect(screen.getByTestId("install-key-password")).toHaveValue("");
    expect(screen.getByTestId("install-key-username")).toHaveValue("bob");
  });
});
