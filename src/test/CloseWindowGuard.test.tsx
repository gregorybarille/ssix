import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CloseWindowGuard } from "@/components/app/CloseWindowGuard";
import { useDialogsStore } from "@/store/useDialogsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSftpStore, type EditState } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import type { Connection } from "@/types";
import { otherError } from "./backendErrors";

type CloseHandler = (event: { preventDefault: () => void }) => Promise<void>;
const windowMocks = (globalThis as unknown as {
  __windowMocks: { onCloseRequested: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
}).__windowMocks;

let handler: CloseHandler | null = null;
beforeEach(() => {
  handler = null;
  windowMocks.onCloseRequested.mockImplementation(async (cb: CloseHandler) => {
    handler = cb;
    return () => {};
  });
  windowMocks.destroy.mockClear();
});

afterEach(async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  vi.mocked(invoke).mockReset();
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
  useSftpStore.setState({ edit: null, transfers: [] });
  useDialogsStore.setState({ scpBusy: false });
  usePortForwardsStore.setState({ sessions: [] });
  useScriptsStore.setState({ running: false });
});

const conn = { id: "c1", name: "web", host: "web", port: 22, type: "direct", credential_id: "k" } as Connection;

/** Ask to close the window as Tauri would; true when the guard kept it open. */
async function requestClose(): Promise<boolean> {
  await act(async () => {});
  expect(handler).not.toBeNull();
  let prevented = false;
  await act(async () => {
    await handler!({ preventDefault: () => (prevented = true) });
  });
  return prevented;
}

describe("closing the window", () => {
  it("closes at once when nothing would be lost", async () => {
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(false);
    expect(screen.queryByTestId("confirm-close-window")).toBeNull();
  });

  it("asks first with a live shell, and closes only on confirm", async () => {
    useTerminalsStore.setState({
      tabs: [{ id: "t", panes: [{ sessionId: "s", connectionName: "web", connection: conn }] }],
    });
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(true);
    expect(screen.getByTestId("confirm-close-window")).toHaveTextContent("an open shell");

    fireEvent.click(screen.getByTestId("confirm-close-window-cancel"));
    expect(windowMocks.destroy).not.toHaveBeenCalled();

    expect(await requestClose()).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-close-window-confirm"));
    });
    expect(windowMocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("asks for an edit not uploaded and a running transfer, not for a failed pane", async () => {
    useTerminalsStore.setState({
      tabs: [
        {
          id: "t",
          panes: [{ sessionId: "failed-c1-1", connectionName: "web", connection: conn, error: otherError("refused") }],
        },
      ],
    });
    // Saved in the editor since the last poll: the guard polls before it decides.
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "window_close_heard" ? undefined : { modified: true, missing: false },
    );
    useSftpStore.setState({
      edit: { session: { edit_id: "e1" }, modified: false, missing: false, saving: false } as EditState,
    });
    useDialogsStore.setState({ scpBusy: true });
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(true);
    const text = screen.getByTestId("confirm-close-window").textContent;
    expect(text).toContain("an edit not uploaded and a running transfer");
    expect(text).not.toContain("shell");
  });

  it("asks for text typed in the edit panel, which the copy does not have yet", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "window_close_heard" ? undefined : { modified: false, missing: false },
    );
    useSftpStore.setState({
      edit: {
        session: { edit_id: "e1" },
        modified: false,
        missing: false,
        saving: false,
        external: false,
        text: "one\n",
        draft: "two\n",
      } as EditState,
    });
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(true);
    expect(screen.getByTestId("confirm-close-window")).toHaveTextContent("an edit not uploaded");
  });

  it("asks for shells in other windows, which close with the main one", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "ssh_sessions_elsewhere" ? ["c1", "c2"] : undefined,
    );
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(true);
    expect(screen.getByTestId("confirm-close-window")).toHaveTextContent("2 shells in other windows");
  });

  it("asks for running port forwards and a running script, not for a forward that failed", async () => {
    const forward = (sessionId: string, more: object = {}) => ({
      sessionId,
      connectionName: "db-tunnel",
      connection: { ...conn, type: "port_forward" },
      ...more,
    });
    usePortForwardsStore.setState({
      sessions: [forward("f1"), forward("f2", { retrying: true }), forward("f3", { error: "refused" })],
    } as never);
    useScriptsStore.setState({ running: true });
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(true);
    expect(screen.getByTestId("confirm-close-window")).toHaveTextContent(
      "SSIX still has 2 running port forwards and a running command, lost if the window closes now.",
    );
  });

  it("closes at once when the only forward failed and the last script run is over", async () => {
    usePortForwardsStore.setState({
      sessions: [{ sessionId: "f", connectionName: "db-tunnel", connection: conn, error: otherError("refused") }],
    } as never);
    useScriptsStore.setState({ running: false });
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(false);
  });

  it("asks while a form has unsaved changes, and not once it is clean or gone", async () => {
    function Form({ dirty }: { dirty: boolean }) {
      useUnsavedChangesGuard(dirty);
      return null;
    }
    const { rerender, unmount } = render(
      <>
        <CloseWindowGuard />
        <Form dirty={false} />
      </>,
    );
    expect(await requestClose()).toBe(false);

    rerender(
      <>
        <CloseWindowGuard />
        <Form dirty />
      </>,
    );
    expect(await requestClose()).toBe(true);
    expect(screen.getByTestId("confirm-close-window")).toHaveTextContent(
      "SSIX still has unsaved changes in a form, lost if the window closes now.",
    );
    fireEvent.click(screen.getByTestId("confirm-close-window-cancel"));

    rerender(
      <>
        <CloseWindowGuard />
        <Form dirty={false} />
      </>,
    );
    expect(await requestClose()).toBe(false);

    rerender(
      <>
        <CloseWindowGuard />
        <Form dirty />
      </>,
    );
    unmount();
    render(<CloseWindowGuard />);
    expect(await requestClose()).toBe(false);
  });

  it("tells the app it heard each close request, so only a frozen page is closed without it", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    render(<CloseWindowGuard />);
    await requestClose();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("window_close_heard", undefined));
  });
});
