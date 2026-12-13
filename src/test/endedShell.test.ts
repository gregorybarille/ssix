import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endedShell, shellEnded } from "@/components/terminal/endedShell";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { AppSettings, Connection } from "@/types";

const connection = { id: "c1", name: "prod" } as Connection;
const real = useTerminalsStore.getState();
const closePane = vi.fn();
const connect = vi.fn();

const ctx = (close_on_exit: boolean) =>
  ({ sessionId: "s1", settings: { close_on_exit } as AppSettings }) as TerminalExtensionContext;
const pane = () => useTerminalsStore.getState().tabs[0].panes[0];
const key = (init: KeyboardEventInit) => endedShell.onKey?.(ctx(false), new KeyboardEvent("keydown", init));

describe("a shell that ended", () => {
  let release: void | (() => void);

  beforeEach(() => {
    closePane.mockReset();
    connect.mockReset();
    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [{ sessionId: "s1", connectionName: "prod", connection }] }],
      activeTabId: "t1",
      closePane,
      connect,
    });
    release = endedShell.onCreate?.(ctx(false));
  });

  afterEach(() => {
    release?.();
    useTerminalsStore.setState({ closePane: real.closePane, connect: real.connect });
  });

  it("keeps its pane however it ended, unless the settings say to close it", () => {
    shellEnded(ctx(false), 0);
    expect(pane().ended).toBe(true);
    expect(closePane).not.toHaveBeenCalled();
  });

  it("closes the pane of a shell that exited cleanly, when asked to", () => {
    shellEnded(ctx(true), 0);
    expect(closePane).toHaveBeenCalledWith("s1");
    expect(pane().ended).toBeUndefined();
  });

  it("keeps the pane of a shell that was killed, or whose server never said how it ended", () => {
    key({ key: "x" });
    shellEnded(ctx(true), undefined);
    expect(closePane).not.toHaveBeenCalled();
    expect(pane().ended).toBe(true);
  });

  it("keeps a shell that failed before anything was typed, and closes one that failed after", () => {
    // A login command that failed: its error must stay readable.
    shellEnded(ctx(true), 1);
    expect(closePane).not.toHaveBeenCalled();
    expect(pane().ended).toBe(true);

    useTerminalsStore.setState({
      tabs: [{ id: "t1", panes: [{ sessionId: "s1", connectionName: "prod", connection }] }],
    });
    // `exit` after a command that failed carries that command's status.
    key({ key: "e" });
    shellEnded(ctx(true), 130);
    expect(closePane).toHaveBeenCalledWith("s1");
  });

  it("opens a new shell in its pane on R, and sends nothing typed there anywhere", () => {
    shellEnded(ctx(false), 0);

    expect(endedShell.onData?.(ctx(false), "ls\r")).toBeNull();
    expect(key({ key: "x" })).toBeUndefined();
    expect(key({ key: "r", ctrlKey: true })).toBeUndefined();
    expect(connect).not.toHaveBeenCalled();

    expect(key({ key: "R" })).toBe(false);
    expect(connect).toHaveBeenCalledWith(connection, { replaceSessionId: "s1" });
  });

  it("leaves the keys of a live shell alone", () => {
    expect(key({ key: "r" })).toBeUndefined();
    expect(endedShell.onData?.(ctx(false), "r")).toBe("r");
    expect(connect).not.toHaveBeenCalled();
  });
});
