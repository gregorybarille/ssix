/**
 * A save that ends after another item was opened in the same form must
 * neither close that item's form nor show its error there.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import { invoke } from "@/lib/tauri";
import type { Connection, Credential } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const key = { id: "k1", name: "key", username: "alice", type: "ssh_key", private_key_path: "/k1" } as Credential;
const connA = { id: "a", name: "A", host: "a.example", port: 22, credential_id: "k1", type: "direct", tags: [] } as Connection;
const connB = { id: "b", name: "B", host: "b.example", port: 22, credential_id: "k1", type: "direct", tags: [] } as Connection;
const credA = { id: "ca", name: "cred-a", username: "alice", type: "ssh_key", private_key_path: "/a" } as Credential;
const credB = { id: "cb", name: "cred-b", username: "bob", type: "ssh_key", private_key_path: "/b" } as Credential;

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue({});
});

describe("a save that ends after another item was opened", () => {
  it.each(["resolve", "reject"] as const)(
    "leaves the connection form open on the new item (save %s)",
    async (outcome) => {
      const save = deferred();
      const onOpenChange = vi.fn();
      const props = { credentials: [key], onSubmit: () => save.promise, onOpenChange };
      const view = render(<ConnectionForm open connection={connA} {...props} />);
      await act(async () => {});
      await act(async () => {
        fireEvent.submit(screen.getByTestId("connection-form"));
      });

      view.rerender(<ConnectionForm open connection={connB} {...props} />);
      await act(async () => {});
      await act(async () => {
        if (outcome === "resolve") save.resolve();
        else save.reject("A connection named 'A' already exists");
      });

      expect(onOpenChange).not.toHaveBeenCalledWith(false);
      expect(screen.queryByText(/already exists/)).toBeNull();
    },
  );

  it.each(["resolve", "reject"] as const)(
    "leaves the credential form open on the new item (save %s)",
    async (outcome) => {
      const save = deferred();
      const onOpenChange = vi.fn();
      const props = { onSubmit: () => save.promise, onOpenChange };
      const view = render(<CredentialForm open credential={credA} {...props} />);
      await act(async () => {});
      await act(async () => {
        fireEvent.submit(screen.getByTestId("credential-form"));
      });

      view.rerender(<CredentialForm open credential={credB} {...props} />);
      await act(async () => {});
      await act(async () => {
        if (outcome === "resolve") save.resolve();
        else save.reject("A credential named 'cred-a' already exists");
      });

      expect(onOpenChange).not.toHaveBeenCalledWith(false);
      expect(screen.queryByText(/already exists/)).toBeNull();
    },
  );

  it("drops a tag still being typed when another connection is put in the form", async () => {
    const onSubmit = vi.fn(async () => {});
    const props = { credentials: [key], onSubmit, onOpenChange: vi.fn() };
    const view = render(<ConnectionForm open connection={connA} {...props} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "for-a" } });

    // No blur: Edit from a terminal or a shortcut swaps the item.
    view.rerender(<ConnectionForm open connection={connB} {...props} />);
    await act(async () => {});
    fireEvent.blur(screen.getByLabelText("Tags"));
    await act(async () => {
      fireEvent.submit(screen.getByTestId("connection-form"));
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ id: "b", tags: [] }));
  });

  it("still closes the form when it ends on the item it saved", async () => {
    const save = deferred();
    const onOpenChange = vi.fn();
    render(
      <ConnectionForm open connection={connA} credentials={[key]} onSubmit={() => save.promise} onOpenChange={onOpenChange} />,
    );
    await act(async () => {});
    await act(async () => {
      fireEvent.submit(screen.getByTestId("connection-form"));
    });
    await act(async () => save.resolve());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
