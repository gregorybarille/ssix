import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConnectionList } from "@/components/ConnectionList";
import { FolderTree } from "@/components/FolderTree";
import { ImportExportMenu } from "@/components/ConnectionTransfer";
import type { Connection } from "@/types";
import { CredentialList } from "@/components/CredentialList";
import { useTransferPanelStore } from "@/store/useTransferPanelStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

afterEach(() => {
  useTransferPanelStore.getState().setOpen(null);
  useDialogsStore.getState().setConnFormOpen(false);
  useDialogsStore.getState().setCredFormOpen(false);
});

describe("an empty list offers its way to fill it", () => {
  it("Connections: a new connection, or an import of the SSH config", () => {
    render(<ConnectionList connections={[]} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("No connections yet");
    fireEvent.click(screen.getByTestId("empty-import-ssh-config"));
    expect(useTransferPanelStore.getState().open).toBe("config");
    expect(screen.getByTestId("empty-add-connection")).toHaveAccessibleName("New connection");
    fireEvent.click(screen.getByTestId("empty-add-connection"));
    expect(useDialogsStore.getState()).toMatchObject({ connFormOpen: true, editingConn: null, cloningConn: null });
  });

  it("Connections: no actions while the list is loading or failed to load", () => {
    useConnectionsStore.setState({ error: "disk full" });
    render(<ConnectionList connections={[]} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} />);
    expect(screen.queryByTestId("empty-add-connection")).toBeNull();
    useConnectionsStore.setState({ error: null });
  });

  it("Credentials: a new credential", () => {
    render(<CredentialList credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} />);
    fireEvent.click(screen.getByTestId("empty-add-credential"));
    expect(useDialogsStore.getState()).toMatchObject({ credFormOpen: true, editingCred: null });
  });

  it("Folders with port forwards alone: says where they are, offering nothing", () => {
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
    expect(screen.queryByTestId("empty-add-connection")).toBeNull();
  });

  it("closes the import panel with the view, so it does not open again by itself", () => {
    const { unmount } = render(<ImportExportMenu />);
    useTransferPanelStore.getState().setOpen("export");
    unmount();
    expect(useTransferPanelStore.getState().open).toBeNull();
  });
});
