import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { FolderTree } from "@/components/connections/FolderTree";
import { ImportExportMenu } from "@/components/connections/ConnectionTransfer";
import type { Connection } from "@/types";
import { CredentialList } from "@/components/credentials/CredentialList";
import { useTransferPanelStore } from "@/store/useTransferPanelStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

afterEach(() => {
  useTransferPanelStore.getState().setOpen(null);
});

describe("an empty list leaves adding to the header", () => {
  it("Connections and Credentials: says they are empty, with no second + button", () => {
    const { unmount } = render(
      <ConnectionList connections={[]} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("No connections yet");
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    render(<CredentialList credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("No credentials yet");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("Folders with port forwards alone: says where they are", () => {
    const forward = {
      id: "f",
      name: "fwd",
      host: "",
      port: 22,
      type: "port_forward",
      gateway_host: "gw",
      gateway_port: 22,
      local_port: 8080,
      destination_host: "x",
      destination_port: 80,
    } as Connection;
    render(
      <FolderTree connections={[forward]} credentials={[]} query="" onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("No shell connections");
  });

  it("closes the import panel with the view, so it does not open again by itself", () => {
    const { unmount } = render(<ImportExportMenu />);
    useTransferPanelStore.getState().setOpen("export");
    unmount();
    expect(useTransferPanelStore.getState().open).toBeNull();
  });
});

describe("focus after the empty list's button is gone", () => {
  it("goes to the list's row in the tab order when the form that button opened closes", async () => {
    const React = await import("react");
    const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import("@/components/ui/dialog");
    function Harness() {
      const [open, setOpen] = React.useState(false);
      const [made, setMade] = React.useState(false);
      return (
        <main>
          {made ? (
            <div role="listitem" tabIndex={0} data-roving-index={0} data-testid="first-row">
              web
            </div>
          ) : (
            <button type="button" onClick={() => setOpen(true)}>
              + Connection
            </button>
          )}
          <Dialog open={open} onOpenChange={setOpen} modal>
            <DialogContent kind="confirm">
              <DialogTitle>New</DialogTitle>
              <DialogDescription>Make one</DialogDescription>
              <button
                type="button"
                onClick={() => {
                  setMade(true);
                  setOpen(false);
                }}
              >
                Create
              </button>
            </DialogContent>
          </Dialog>
        </main>
      );
    }
    render(<Harness />);
    const add = screen.getByRole("button", { name: "+ Connection" });
    add.focus();
    fireEvent.click(add);
    fireEvent.click(await screen.findByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getByTestId("first-row")).toHaveFocus());
  });

  it("leaves focus alone when nothing had it as the dialog opened", async () => {
    const React = await import("react");
    const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import("@/components/ui/dialog");
    function Harness() {
      const [open, setOpen] = React.useState(true);
      return (
        <main>
          <div role="listitem" tabIndex={0} data-roving-index={0} data-testid="a-row">
            web
          </div>
          <Dialog open={open} onOpenChange={setOpen} modal>
            <DialogContent kind="confirm">
              <DialogTitle>Host key</DialogTitle>
              <DialogDescription>Asked by the app</DialogDescription>
              <button type="button" onClick={() => setOpen(false)}>
                OK
              </button>
            </DialogContent>
          </Dialog>
        </main>
      );
    }
    (document.activeElement as HTMLElement | null)?.blur();
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "OK" })).toBeNull());
    expect(screen.getByTestId("a-row")).not.toHaveFocus();
  });
});
