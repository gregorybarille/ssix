import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConnectionList } from "@/components/ConnectionList";
import { CredentialList } from "@/components/CredentialList";
import { useTransferPanelStore } from "@/components/ConnectionTransfer";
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
    fireEvent.click(screen.getByTestId("empty-add-connection"));
    expect(useDialogsStore.getState()).toMatchObject({ connFormOpen: true, editingConn: null, cloningConn: null });
  });

  it("Credentials: a new credential", () => {
    render(<CredentialList credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} />);
    fireEvent.click(screen.getByTestId("empty-add-credential"));
    expect(useDialogsStore.getState()).toMatchObject({ credFormOpen: true, editingCred: null });
  });
});
