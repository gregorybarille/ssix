import { beforeEach, describe, expect, it, vi } from "vitest";
import { emit, listen } from "@tauri-apps/api/event";
import {
  DISCONNECT_EVENT,
  describeOpen,
  disconnectConnections,
  listenForDisconnects,
  openHere,
} from "@/services/disconnect";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
}));

const conn = (id: string) => ({ id, name: `host-${id}`, host: "h", port: 22, type: "direct" }) as Connection;
const pane = (sessionId: string, id: string) => ({ sessionId, connectionName: `host-${id}`, connection: conn(id) });

describe("disconnecting connections", () => {
  let closePane: ReturnType<typeof vi.fn>;
  let stopForwardsOf: ReturnType<typeof vi.fn>;
  let sftpDisconnect: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(emit).mockClear();
    closePane = vi.fn().mockResolvedValue(undefined);
    stopForwardsOf = vi.fn().mockResolvedValue(undefined);
    sftpDisconnect = vi.fn();
    useTerminalsStore.setState({
      tabs: [
        { id: "t1", panes: [pane("s1", "a"), pane("s2", "b")] },
        { id: "t2", panes: [pane("s3", "a")] },
        { id: "t3", panes: [pane("s4", "c")] },
      ],
      closePane,
    } as never);
    usePortForwardsStore.setState({
      sessions: [{ sessionId: "f1", connection: conn("b") }],
      stopForwardsOf,
    } as never);
    useSftpStore.setState({ connectionId: "a", disconnect: sftpDisconnect } as never);
  });

  it("says what each connection has open in this window", () => {
    expect(openHere("a")).toEqual({ terminals: 2, forwards: 0, files: true });
    expect(describeOpen(openHere("a"))).toBe("2 terminals, Files");
    expect(describeOpen(openHere("b"))).toBe("1 terminal, 1 port forward");
    expect(describeOpen(openHere("z"))).toBeNull();
  });

  it("closes their terminals, forwards and Files session, and asks the other windows to close theirs", async () => {
    await disconnectConnections(["a", "b"]);
    expect(closePane.mock.calls.map(([id]) => id)).toEqual(["s1", "s2", "s3"]);
    expect(stopForwardsOf.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    expect(sftpDisconnect).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(DISCONNECT_EVENT, { connectionIds: ["a", "b"] });
  });

  it("starts every close at once, so a pane whose session opens meanwhile is not missed", async () => {
    const started: string[] = [];
    // Each close waits; the next must already have started.
    closePane.mockImplementation(async (id: string) => {
      started.push(id);
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const done = disconnectConnections(["a"]);
    await vi.waitFor(() => expect(started).toEqual(["s1", "s3"]));
    await done;
  });

  it("counts only what is live: a failed pane or forward is closed but not counted", () => {
    useTerminalsStore.setState({
      tabs: [{ id: "t", panes: [{ ...pane("s1", "a"), error: "refused" }, { ...pane("s2", "a"), ended: true }] }],
    } as never);
    usePortForwardsStore.setState({ sessions: [{ sessionId: "f", connection: conn("a"), error: "x" }] } as never);
    expect(openHere("a")).toEqual({ terminals: 0, forwards: 0, files: true });
  });

  it("leaves the Files view on another server, and does nothing for no connection", async () => {
    await disconnectConnections(["c"]);
    expect(closePane.mock.calls.map(([id]) => id)).toEqual(["s4"]);
    expect(sftpDisconnect).not.toHaveBeenCalled();
    closePane.mockClear();
    await disconnectConnections([]);
    expect(closePane).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("closes a detached window's own terminals when another window asks", async () => {
    let handler: ((event: { payload: { connectionIds: string[] } }) => void) | undefined;
    vi.mocked(listen).mockImplementation(async (_name, cb) => {
      handler = cb as typeof handler;
      return () => {};
    });
    await listenForDisconnects();
    expect(vi.mocked(listen).mock.calls[0][0]).toBe(DISCONNECT_EVENT);
    handler?.({ payload: { connectionIds: ["c"] } });
    await vi.waitFor(() => expect(closePane).toHaveBeenCalledWith("s4"));
  });
});
