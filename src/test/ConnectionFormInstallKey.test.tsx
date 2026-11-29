import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ConnectionForm } from "@/components/ConnectionForm";
import type { Connection, Credential } from "@/types";

const k1 = { id: "k1", name: "key-one", username: "alice", type: "ssh_key", private_key_path: "/k1" } as Credential;
const k2 = { id: "k2", name: "key-two", username: "bob", type: "ssh_key", private_key_path: "/k2" } as Credential;
const connA = { id: "a", name: "A", host: "a.example", port: 22, credential_id: "k1", type: "direct", tags: [] } as Connection;
const connB = { id: "b", name: "B", host: "b.example", port: 2222, credential_id: "k2", type: "direct", tags: [] } as Connection;
const props = { credentials: [k1, k2], onSubmit: async () => {}, onOpenChange: () => {} };

describe("the install panel of the connection form", () => {
  it("does not come back, with the last connection's key, when the form opens for another", async () => {
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("Install on remote"));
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
    fireEvent.click(screen.getByText("Install on remote"));
    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
  });

  it("keeps an install under way, on its own target, when another connection is put in the form", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("Install on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    expect(screen.getByTestId("install-key-host")).toHaveValue("a.example");

    await act(async () => { finish(undefined); });
    expect(screen.getByText("Public key installed successfully.")).toBeInTheDocument();
    expect(screen.getByTestId("install-key-host")).toHaveValue("a.example");
    vi.mocked(invoke).mockReset();
  });

  it("is over once it left the screen: picking a key again does not bring it back", async () => {
    Element.prototype.scrollIntoView = () => {};
    const { invoke } = await import("@tauri-apps/api/core");
    let finish: (v: undefined) => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "ssh_install_public_key_by_credential"
        ? new Promise<undefined>((res) => { finish = res; })
        : Promise.resolve(undefined),
    );
    const pass = { id: "p1", name: "pass", username: "carol", type: "password" } as Credential;
    const connP = { ...connB, credential_id: "p1" } as Connection;
    const all = { ...props, credentials: [k1, k2, pass] };
    const view = render(<ConnectionForm open connection={connA} {...all} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("Install on remote"));
    fireEvent.change(screen.getByTestId("install-key-password"), { target: { value: "pw" } });
    await act(async () => { fireEvent.click(screen.getByTestId("install-key-submit")); });

    // A password connection has no install: the panel, still installing, goes.
    view.rerender(<ConnectionForm open connection={connP} {...all} />);
    await act(async () => {});
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    await act(async () => { finish(undefined); });

    fireEvent.keyDown(screen.getByTestId("connection-form-credential"), { key: "ArrowDown" });
    await act(async () => {});
    const keyTwo = screen.getAllByRole("option").find((o) => o.textContent?.includes("key-two"))!;
    await act(async () => { fireEvent.click(keyTwo); });
    expect(screen.getByText("Install on remote")).toBeInTheDocument();
    expect(screen.queryByTestId("install-key-dialog")).toBeNull();
    vi.mocked(invoke).mockReset();
  });
});
