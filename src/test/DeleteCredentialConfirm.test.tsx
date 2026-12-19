import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteCredentialConfirm } from "@/components/credentials/DeleteCredentialConfirm";
import { connectionsUsing } from "@/lib/credentialUse";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection, Credential } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const cred: Credential = { id: "k1", name: "deploy key", username: "u", type: "password", password: "" };
const other: Credential = { id: "k2", name: "other", username: "u", type: "password", password: "" };
const web = { id: "c1", name: "web", type: "direct", host: "h", port: 22, credential_id: "k1" } as Connection;
const jump = {
  id: "c2",
  name: "db through bastion",
  type: "jump_shell",
  host: "db",
  port: 22,
  credential_id: "k2",
  gateway_host: "bastion",
  gateway_port: 22,
  gateway_credential_id: "k1",
  destination_host: "db",
  destination_port: 22,
} as Connection;
const free = { id: "c3", name: "free", type: "direct", host: "h", port: 22, credential_id: "k2" } as Connection;

const deleteCredential = vi.fn().mockResolvedValue(undefined);
const dialog = () => screen.getByTestId("confirm-delete-credential");
const confirm = () => screen.getByTestId("confirm-delete-credential-confirm");
const dialogs = () => useDialogsStore.getState();

beforeEach(() => {
  deleteCredential.mockClear();
  useConnectionsStore.setState({ connections: [web, jump, free] });
  useCredentialsStore.setState({ credentials: [cred, other], deleteCredential });
  useViewStore.setState({ view: "credentials", leaveGuards: [] });
  useDialogsStore.setState({
    confirmDeleteCred: null,
    connFormOpen: false,
    connFormGuard: null,
    connFormFrom: null,
    editingConn: null,
    cloningConn: null,
    deleteCredAfterEdit: null,
  });
});

describe("connectionsUsing", () => {
  it("finds the connections that sign in with it, on the server or on the gateway", () => {
    expect(connectionsUsing([web, jump, free], "k1").map((c) => c.name)).toEqual(["web", "db through bastion"]);
    expect(connectionsUsing([web, jump, free], "k2").map((c) => c.name)).toEqual(["db through bastion", "free"]);
    expect(connectionsUsing([web, jump, free], "none")).toEqual([]);
  });
});

describe("deleting a credential", () => {
  it("deletes one that no connection uses", async () => {
    useConnectionsStore.setState({ connections: [free] });
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    expect(dialog()).toHaveTextContent("Delete credential deploy key? This cannot be undone.");
    expect(screen.queryByTestId("confirm-delete-credential-users")).toBeNull();
    fireEvent.click(confirm());
    await waitFor(() => expect(deleteCredential).toHaveBeenCalledExactlyOnceWith("k1"));
    await waitFor(() => expect(dialogs().confirmDeleteCred).toBeNull());
  });

  it("names the connections that use it, and cannot be confirmed while they do", () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    expect(dialog()).toHaveTextContent("deploy key is used by 2 connections, so it cannot be deleted yet.");
    const users = screen.getByRole("list", { name: "Connections using deploy key" });
    expect(within(users).getAllByRole("listitem").map((item) => item.dataset.name)).toEqual([
      "web",
      "db through bastion",
    ]);
    expect(confirm()).toBeDisabled();
    fireEvent.click(confirm());
    expect(deleteCredential).not.toHaveBeenCalled();
  });

  it("opens a connection's form from the question, and asks again once that form closes", async () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    expect(dialogs().confirmDeleteCred).toBeNull();
    expect(useViewStore.getState().view).toBe("connections");
    expect(dialogs().connFormOpen).toBe(true);
    expect(dialogs().editingConn).toBe(web);

    // Closed without a save: back to the credentials, and the question.
    await act(async () => dialogs().setConnFormOpen(false));
    expect(useViewStore.getState().view).toBe("credentials");
    expect(dialogs().confirmDeleteCred).toBe(cred);
    expect(dialog()).toBeInTheDocument();
  });

  it("asks again after a save too, with the connections still using it", async () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    // The save: web now uses another credential. A save alone would stay in Connections.
    await act(async () => {
      useConnectionsStore.setState({ connections: [{ ...web, credential_id: "k2" } as Connection, jump, free] });
      dialogs().connFormSaved(dialogs().connFormOpening);
      dialogs().setConnFormOpen(false);
    });
    expect(useViewStore.getState().view).toBe("credentials");
    expect(dialog()).toHaveTextContent("deploy key is used by a connection, so it cannot be deleted yet.");
    expect(screen.getAllByTestId("confirm-delete-credential-edit")).toHaveLength(1);
    expect(confirm()).toBeDisabled();
  });

  it("can be confirmed once the last connection has let go of it", async () => {
    useConnectionsStore.setState({ connections: [web, free] });
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    await act(async () => {
      useConnectionsStore.setState({ connections: [{ ...web, credential_id: "k2" } as Connection, free] });
      dialogs().setConnFormOpen(false);
    });
    expect(confirm()).toBeEnabled();
    fireEvent.click(confirm());
    await waitFor(() => expect(deleteCredential).toHaveBeenCalledExactlyOnceWith("k1"));
  });

  it("does not come back for a form opened for something else meanwhile", async () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    // Edit on another row of the list beside the form.
    act(() => dialogs().openEditConnection(free));
    await act(async () => dialogs().setConnFormOpen(false));
    expect(dialogs().confirmDeleteCred).toBeNull();
    expect(useViewStore.getState().view).toBe("connections");
  });

  it("still comes back when Edit is pressed again on the connection being edited", async () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    act(() => dialogs().openEditConnection(web));
    await act(async () => dialogs().setConnFormOpen(false));
    expect(dialogs().confirmDeleteCred).toBe(cred);
  });

  it("does not follow the user to another view, when leaving is what closed the form", async () => {
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    // As the form's leave guard does: close, then let the view change.
    await act(async () => {
      dialogs().setConnFormOpen(false);
      useViewStore.setState({ view: "snippets" });
    });
    expect(dialogs().confirmDeleteCred).toBeNull();
    expect(useViewStore.getState().view).toBe("snippets");
    expect(screen.queryByTestId("confirm-delete-credential")).toBeNull();
  });

  it("leaves a credential form with unsaved changes its say before the view changes", () => {
    const guard = vi.fn();
    useViewStore.setState({ leaveGuards: [guard] });
    render(<DeleteCredentialConfirm />);
    act(() => dialogs().setConfirmDeleteCred(cred));
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    expect(guard).toHaveBeenCalledOnce();
    // The user keeps editing: nothing opened, and no question waits.
    expect(useViewStore.getState().view).toBe("credentials");
    expect(dialogs().connFormOpen).toBe(false);
    act(() => guard.mock.calls[0][0]());
    expect(useViewStore.getState().view).toBe("connections");
    expect(dialogs().editingConn).toBe(web);
    expect(dialogs().deleteCredAfterEdit).toBe(cred);
  });
});
