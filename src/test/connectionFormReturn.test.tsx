import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useViewStore } from "@/store/useViewStore";
import type { AppSettings, Connection } from "@/types";
import { renderInPanel } from "./panel";

const tunnel: Connection = {
  id: "t",
  name: "tunnel",
  host: "db.internal",
  port: 5432,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "cred",
  local_port: 9000,
  destination_host: "db.internal",
  destination_port: 5432,
};

const onSubmit = vi.fn(async () => {});

function renderView() {
  renderInPanel(
    <ConnectionsView
      connections={[tunnel]}
      credentials={[{ id: "cred", name: "cred", username: "u", type: "password", password: "" } as never]}
      settings={{ connection_layout: "list" } as AppSettings}
      onLayoutChange={vi.fn()}
      onItemSizeChange={vi.fn()}
      onShowAddressesChange={vi.fn()}
      onSubmit={onSubmit}
      onCloneSubmit={onSubmit}
      onCreateCredential={vi.fn()}
      onDiscardCredential={vi.fn()}
      onDelete={vi.fn()}
      onConnect={vi.fn()}
    />,
  );
}

/** Open the editor as App does from another view's menu. */
function editFrom(from?: "forwards" | "terminals") {
  act(() => {
    useDialogsStore.getState().openEditConnection(tunnel, from);
    useViewStore.getState().setView("connections");
  });
}

beforeEach(() => {
  onSubmit.mockClear();
  useConnectionsStore.setState({ connections: [tunnel], error: null, isLoading: false });
  useDialogsStore.getState().setConnFormOpen(false);
  useViewStore.setState({ view: "forwards", leaveGuard: null });
});

describe("a connection edited from another view", () => {
  it("goes back there on Cancel", async () => {
    renderView();
    editFrom("forwards");
    fireEvent.click(await screen.findByTestId("connection-form-cancel"));
    await waitFor(() => expect(useViewStore.getState().view).toBe("forwards"));
  });

  it("stays in Connections once saved", async () => {
    renderView();
    editFrom("forwards");
    fireEvent.click(await screen.findByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    await waitFor(() => expect(useDialogsStore.getState().connFormOpen).toBe(false));
    expect(useViewStore.getState().view).toBe("connections");
  });

  it("stays in Connections when it was opened there", async () => {
    renderView();
    editFrom();
    fireEvent.click(await screen.findByTestId("connection-form-cancel"));
    await waitFor(() => expect(useDialogsStore.getState().connFormOpen).toBe(false));
    expect(useViewStore.getState().view).toBe("connections");
  });

  it("forgets where it came from once another row's editor replaces it", async () => {
    renderView();
    editFrom("forwards");
    await screen.findByTestId("connection-form-cancel");
    act(() => useDialogsStore.getState().openEditConnection(tunnel));
    fireEvent.click(screen.getByTestId("connection-form-cancel"));
    await waitFor(() => expect(useDialogsStore.getState().connFormOpen).toBe(false));
    expect(useViewStore.getState().view).toBe("connections");
  });

  it("lets a view picked while it is open win", async () => {
    renderView();
    editFrom("forwards");
    await screen.findByTestId("connection-form-cancel");
    act(() => useViewStore.getState().setView("snippets"));
    await waitFor(() => expect(useViewStore.getState().view).toBe("snippets"));
    expect(useDialogsStore.getState().connFormOpen).toBe(false);
  });

  it("keeps a newer form's way back when an older save ends late", async () => {
    let finish!: () => void;
    onSubmit.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    renderView();
    editFrom("forwards");
    fireEvent.click(await screen.findByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    // The user leaves meanwhile, then edits from Port forwards again.
    act(() => useDialogsStore.getState().setConnFormOpen(false));
    act(() => useViewStore.setState({ view: "forwards" }));
    editFrom("forwards");
    await act(async () => finish());
    fireEvent.click(await screen.findByTestId("connection-form-cancel"));
    await waitFor(() => expect(useViewStore.getState().view).toBe("forwards"));
  });
});
