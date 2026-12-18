import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TagActionConfirm } from "@/components/connections/TagActionConfirm";
import { useDialogsStore, type TagActionKind } from "@/store/useDialogsStore";
import { useUndoDeleteStore } from "@/store/useUndoDeleteStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { connectMany, openBroadcastSplit } from "@/services/bulk-actions";
import { disconnectConnections } from "@/services/disconnect";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@/services/disconnect", async (original) => ({
  ...(await original<typeof import("@/services/disconnect")>()),
  disconnectConnections: vi.fn().mockResolvedValue(undefined),
  openHere: (id: string) => ({ terminals: id === "a" ? 2 : 0, forwards: id === "t" ? 1 : 0, files: false }),
}));
vi.mock("@/services/bulk-actions", async (original) => ({
  ...(await original<typeof import("@/services/bulk-actions")>()),
  connectMany: vi.fn().mockResolvedValue({ started: 0, skipped: 0 }),
  openBroadcastSplit: vi.fn(),
}));

const shell = (id: string) =>
  ({ id, name: `host-${id}`, host: `${id}.example`, port: 22, type: "direct", tags: ["prod"] }) as Connection;
const tunnel = {
  id: "t",
  name: "tunnel",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "k",
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
  tags: ["prod"],
} as Connection;

function open(kind: TagActionKind, connections: Connection[]) {
  act(() => useDialogsStore.getState().setConfirmTagAction({ kind, label: "prod", connections }));
}

describe("TagActionConfirm", () => {
  beforeEach(() => {
    vi.mocked(connectMany).mockClear();
    useDialogsStore.getState().setConfirmTagAction(null);
  });

  it("lists every host the action can use, all ticked, and leaves port forwards out", () => {
    render(<TagActionConfirm />);
    open("scp", [shell("a"), shell("b"), tunnel]);
    const hosts = screen.getByTestId("tag-action-hosts");
    expect(within(hosts).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(hosts).getAllByRole("checkbox").every((c) => c.getAttribute("data-state") === "checked")).toBe(true);
    expect(screen.getByRole("dialog")).toHaveTextContent(/for 2 connections tagged prod/);
    expect(screen.getByRole("dialog")).toHaveTextContent(/several hosts at once/);
    expect(screen.getByRole("dialog")).toHaveTextContent(/Port forwards take no part/);
  });

  it("connects port forwards too, except one already running", () => {
    render(<TagActionConfirm />);
    open("connect", [shell("a"), tunnel]);
    expect(within(screen.getByTestId("tag-action-hosts")).getAllByRole("checkbox")).toHaveLength(2);
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    act(() => usePortForwardsStore.setState({ sessions: [{ sessionId: "s", connectionName: "tunnel", connection: tunnel }] as never }));
    open("connect", [shell("a"), tunnel]);
    expect(within(screen.getByTestId("tag-action-hosts")).getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveTextContent(/Port forwards already running are not listed/);
    act(() => usePortForwardsStore.setState({ sessions: [] }));
  });

  it("names a folder's connections by their folder, without the note on other tags", () => {
    render(<TagActionConfirm />);
    act(() =>
      useDialogsStore
        .getState()
        .setConfirmTagAction({ kind: "delete", label: "prod/eu", connections: [shell("a")], folder: true }),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/for 1 connection in folder prod\/eu\?/);
    expect(dialog).not.toHaveTextContent(/other tags/);
  });

  it("says \"in no folder\" for the section of connections with none", () => {
    render(<TagActionConfirm />);
    act(() =>
      useDialogsStore
        .getState()
        .setConfirmTagAction({ kind: "connect", label: "", connections: [shell("a")], folder: true }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(/for 1 connection in no folder\?/);
  });

  it("names the one connection of a row's Disconnect…, without the several-hosts line", async () => {
    render(<TagActionConfirm />);
    act(() =>
      useDialogsStore
        .getState()
        .setConfirmTagAction({ kind: "disconnect", label: "host-a", connections: [shell("a")], row: true }),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/Files session of host-a\?/);
    expect(dialog).not.toHaveTextContent(/several hosts at once/);
    expect(dialog).toHaveTextContent(/Disconnect host-a\?/);
    expect(dialog).toHaveTextContent(/Its terminals in other windows/);
    // One connection: nothing to untick.
    expect(within(screen.getByTestId("tag-action-hosts")).queryByRole("checkbox")).toBeNull();
    expect(within(screen.getByTestId("tag-action-hosts")).getByTestId("tag-action-host-open")).toHaveTextContent(
      "2 terminals",
    );
    vi.mocked(disconnectConnections).mockClear();
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(disconnectConnections).toHaveBeenCalledWith(["a"]));
  });

  it("disconnects every host ticked, port forwards included, saying what each has open here", async () => {
    render(<TagActionConfirm />);
    open("disconnect", [shell("a"), shell("b"), tunnel]);
    const hosts = screen.getByTestId("tag-action-hosts");
    expect(within(hosts).getAllByRole("checkbox")).toHaveLength(3);
    const open_ = within(hosts).getAllByTestId("tag-action-host-open").map((el) => el.textContent);
    expect(open_).toEqual(["· 2 terminals", "· nothing open in this window", "· 1 port forward"]);
    expect(screen.getByRole("dialog")).toHaveTextContent(/other windows close too/);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/Port forwards take no part/);
    fireEvent.click(screen.getByLabelText(/host-b/));
    // The question counts them; the button is the verb alone.
    expect(screen.getByRole("dialog")).toHaveTextContent(/for 2 connections/);
    expect(screen.getByTestId("confirm-tag-action-confirm")).toHaveTextContent(/^Disconnect$/);
    expect(screen.getByTestId("confirm-tag-action-confirm")).toHaveClass("bg-destructive");
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(disconnectConnections).toHaveBeenCalledTimes(1));
    expect(vi.mocked(disconnectConnections).mock.calls[0][0]).toEqual(["a", "t"]);
  });

  it("opens a broadcast group side by side, and refuses more than 8 hosts until some are unticked", async () => {
    render(<TagActionConfirm />);
    const nine = ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map(shell);
    open("broadcast", nine);
    expect(screen.getByRole("dialog")).toHaveTextContent(/side by side in one tab/);
    expect(screen.getByTestId("tag-action-too-many")).toHaveTextContent(/untick 1/);
    expect(screen.getByTestId("confirm-tag-action-confirm")).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/host-i/));
    expect(screen.queryByTestId("tag-action-too-many")).toBeNull();
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(openBroadcastSplit).toHaveBeenCalledTimes(1));
    expect(vi.mocked(openBroadcastSplit).mock.calls[0][0]).toHaveLength(8);
  });

  it("connects only the hosts left ticked", async () => {
    render(<TagActionConfirm />);
    open("connect", [shell("a"), shell("b")]);
    fireEvent.click(screen.getByLabelText(/host-b/));
    expect(screen.getByRole("dialog")).toHaveTextContent(/for 1 connection tagged prod/);
    expect(screen.getByTestId("confirm-tag-action-confirm")).toHaveTextContent(/^Connect$/);
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(connectMany).toHaveBeenCalledTimes(1));
    expect(vi.mocked(connectMany).mock.calls[0][0].map((c) => c.id)).toEqual(["a"]);
  });

  it("cannot confirm with nothing ticked", () => {
    render(<TagActionConfirm />);
    open("connect", [shell("a")]);
    fireEvent.click(screen.getByLabelText(/host-a/));
    expect(screen.getByTestId("confirm-tag-action-confirm")).toBeDisabled();
  });

  it("delete lists port forwards too, says it can be undone, and hands each ticked one to Undo", async () => {
    const deleteWithUndo = vi.fn().mockResolvedValue(undefined);
    useUndoDeleteStore.setState({ deleteWithUndo });
    render(<TagActionConfirm />);
    open("delete", [shell("a"), tunnel]);
    expect(within(screen.getByTestId("tag-action-hosts")).getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByRole("dialog")).toHaveTextContent(/undo it for a few seconds/);
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(deleteWithUndo).toHaveBeenCalledTimes(1));
    expect(deleteWithUndo.mock.calls[0][0].map((c: Connection) => c.id)).toEqual(["a", "t"]);
  });

  it("ticks every host again when it opens for another tag", () => {
    render(<TagActionConfirm />);
    open("connect", [shell("a"), shell("b")]);
    fireEvent.click(screen.getByLabelText(/host-b/));
    act(() => useDialogsStore.getState().setConfirmTagAction(null));
    open("scp", [shell("a"), shell("b")]);
    expect(screen.getByRole("dialog")).toHaveTextContent(/for 2 connections tagged prod/);
  });

  it("the transfer panel gets the ticked hosts and the port forwards, to list as skipped", async () => {
    const openBulkScp = vi.fn();
    useDialogsStore.setState({ openBulkScp });
    render(<TagActionConfirm />);
    open("scp", [shell("a"), shell("b"), tunnel]);
    fireEvent.click(screen.getByLabelText(/host-a/));
    fireEvent.click(screen.getByTestId("confirm-tag-action-confirm"));
    await waitFor(() => expect(openBulkScp).toHaveBeenCalledTimes(1));
    expect(openBulkScp.mock.calls[0][1].map((c: Connection) => c.id)).toEqual(["b", "t"]);
  });
});
