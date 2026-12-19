import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { FilesView } from "@/components/views/FilesView";
import { invoke } from "@/lib/tauri";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { browseFiles, editUnsaved, useSftpStore } from "@/store/useSftpStore";
import { useViewStore } from "@/store/useViewStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection, FileEntry, FileListing, PaneTarget } from "@/types";
import { renderInPanel } from "./panel";
import { withPointerCoordinates } from "./pointerEvents";
import { hostKeyMismatch, rejection } from "./backendErrors";
import { useSecretsStore } from "@/store/useSecretsStore";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const dropListeners: ((event: { payload: unknown }) => void)[] = [];
const unlisten = vi.fn();
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (listener: (event: { payload: unknown }) => void) => {
      dropListeners.push(listener);
      return unlisten;
    },
  }),
}));

const connections: Connection[] = [
  { id: "c1", name: "web", host: "web", port: 22, type: "direct", credential_id: "k" },
  {
    id: "f1",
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
  },
];

const entry = (dir: string, name: string, patch: Partial<FileEntry> = {}): FileEntry => ({
  name,
  path: `${dir}/${name}`,
  kind: "file",
  target_is_dir: false,
  size: 2048,
  modified: 100,
  mode: 0o644,
  ...patch,
});

const LOCAL: FileEntry[] = [
  entry("/work", "docs", { kind: "dir", size: null, mode: 0o755 }),
  entry("/work", "a.txt"),
  entry("/work", "b.txt"),
  entry("/work", "link", { kind: "symlink", mode: 0o777 }),
];
const REMOTE: FileEntry[] = [
  entry("/home/me", "site", { kind: "dir", size: null, mode: 0o755 }),
  entry("/home/me", "conf.txt"),
];

const listing = (path: string, entries: FileEntry[]): FileListing => ({
  path,
  parent: path === "/" ? null : "/",
  entries,
  omitted: 0,
  truncated: false,
});

const calls = (command: string) =>
  invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args as never);

function answer(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  invokeMock.mockImplementation(async (command: string, args?: unknown) => {
    const input = (args ?? {}) as Record<string, unknown>;
    if (overrides[command]) return overrides[command](input) as never;
    switch (command) {
      case "sftp_local_home":
        return "/work" as never;
      case "sftp_connect":
        return { session_id: "s1", start_path: "/home/me", label: "me@web" } as never;
      case "sftp_list":
        return ((input.target as PaneTarget).side === "remote"
          ? listing(input.path as string, input.path === "/home/me" ? REMOTE : [])
          : listing(input.path as string, input.path === "/work" ? LOCAL : [])) as never;
      case "sftp_start_transfer":
        return "t1" as never;
      default:
        return undefined as never;
    }
  });
}

const initialState = useSftpStore.getState();

/** Show the view; a `<form>` makes Radix render its native select for reading. */
async function show({ connect = true } = {}) {
  const result = renderInPanel(
    <form onSubmit={(e) => e.preventDefault()}>
      <FilesView />
    </form>,
  );
  await screen.findByTestId("files-pane-local");
  await waitFor(() =>
    expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work"),
  );
  if (connect) {
    await act(() => useSftpStore.getState().connect("c1"));
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"),
    );
  }
  return result;
}

const pane = (side: "local" | "remote") => within(screen.getByTestId(`files-pane-${side}`));
/** A row's name, which is what drags it: a press elsewhere in the row starts a rectangle. */
const nameOf = (row: HTMLElement) => row.querySelector<HTMLElement>("span[data-drag-handle]")!;
const row = (side: "local" | "remote", name: string) => {
  const found = pane(side)
    .getAllByTestId("file-row")
    .find((r) => r.dataset.name === name);
  if (!found) throw new Error(`No row ${name}`);
  return found;
};

beforeEach(() => {
  invokeMock.mockReset();
  answer();
  dropListeners.length = 0;
  unlisten.mockClear();
  useSftpStore.setState(initialState, true);
  useConnectionsStore.setState({ connections });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("FilesView", () => {
  it("starts on this computer's home with no connection open", async () => {
    await show({ connect: false });
    expect(calls("sftp_list")).toEqual([{ target: { side: "local" }, path: "/work" }]);
    expect(screen.getByText("No connection open")).toBeInTheDocument();
    expect(screen.getByTestId("files-disconnect")).toBeDisabled();
    expect(screen.getByTestId("files-disconnect")).toHaveTextContent("Disconnect");
    expect(screen.getByTestId("files-disconnect")).toHaveAttribute("data-variant", "outline");
  });

  it("offers every connection except forwards", async () => {
    await show({ connect: false });
    const native = screen
      .getByTestId("files-connection-select")
      .parentElement?.querySelector("select");
    const options = Array.from(native?.options ?? []).map((o) => o.value);
    expect(options).toContain("c1");
    expect(options).not.toContain("f1");
  });

  it("lists both sides with what each row is", async () => {
    await show();
    expect(screen.getByTestId("files-status")).toHaveAttribute("data-state", "connected");
    expect(screen.getByTestId("files-status")).toHaveTextContent("me@web");
    const a = row("local", "a.txt");
    expect(a).toHaveAttribute("data-kind", "file");
    expect(a).toHaveAttribute("data-mode", "644");
    expect(a).toHaveTextContent("2.0 KB");
    expect(a).toHaveTextContent("rw-r--r--");
    expect(row("remote", "site")).toHaveAttribute("data-drop-dir", "/home/me/site");
    expect(row("remote", "conf.txt")).not.toHaveAttribute("data-drop-dir");
    // "..": a drop on it goes to the parent the listing names, and Up from the first row reaches it.
    expect(screen.getByTestId("files-up-remote")).toHaveAttribute("data-drop-dir", "/");
    expect(screen.getByTestId("files-up-remote")).toHaveAttribute("tabindex", "-1");
  });

  it("shows why it could not connect, with no rows pretending otherwise", async () => {
    answer({
      sftp_connect: () => {
        throw "Authentication failed";
      },
    });
    await show({ connect: false });
    await act(() => useSftpStore.getState().connect("c1"));
    expect(screen.getByTestId("files-connect-error")).toHaveTextContent("Authentication failed");
    expect(screen.queryByTestId("files-list-remote")).not.toBeInTheDocument();

    answer();
    fireEvent.click(screen.getByTestId("files-connect-error-retry"));
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"),
    );
    expect(screen.queryByTestId("files-connect-error")).not.toBeInTheDocument();
  });

  it("offers to unlock the saved passwords when the connection waits for them", async () => {
    answer({
      sftp_connect: () => {
        throw rejection("Saved passwords and keys are locked.", "secrets_locked");
      },
    });
    await show({ connect: false });
    await act(() => useSftpStore.getState().connect("c1"));
    expect(screen.getByTestId("files-connect-error")).toHaveTextContent("are locked");
    useSecretsStore.setState({ dialog: null });
    fireEvent.click(screen.getByTestId("files-unlock"));
    expect(useSecretsStore.getState().dialog).toBe("unlock");
  });

  it("offers to trust a changed host key and connects again", async () => {
    let refuse = true;
    answer({
      sftp_connect: () => {
        if (refuse) {
          refuse = false;
          throw rejection(hostKeyMismatch("web", 22, "SHA256:new", "The key changed."));
        }
        return { session_id: "s1", start_path: "/home/me", label: "me@web" };
      },
    });
    await show({ connect: false });
    await act(() => useSftpStore.getState().connect("c1"));
    const error = screen.getByTestId("files-connect-error");
    expect(error).toHaveTextContent("Host key for web:22 has changed");
    expect(error).toHaveTextContent("SHA256:new");
    fireEvent.click(screen.getByTestId("files-trust-host-key"));
    await waitFor(() =>
      expect(screen.getByTestId("files-status")).toHaveAttribute("data-state", "connected"),
    );
    expect(calls("ssh_trust_host_key")).toEqual([
      { host: "web", port: 22, fingerprint: "SHA256:new" },
    ]);
    expect(screen.queryByTestId("files-connect-error")).not.toBeInTheDocument();
  });

  it("opens a shell in a new tab at the folder on screen, once connected", async () => {
    const connect = vi.spyOn(useTerminalsStore.getState(), "connect").mockResolvedValue();
    await show({ connect: false });
    expect(screen.getByTestId("files-open-shell")).toBeDisabled();
    await act(() => useSftpStore.getState().connect("c1"));
    await waitFor(() => expect(screen.getByTestId("files-open-shell")).toBeEnabled());
    // It says what it does, and that open terminals are left alone.
    const button = screen.getByTestId("files-open-shell");
    expect(button).toHaveAccessibleName("New terminal here");
    fireEvent.pointerMove(button);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      /New terminal here: opens a new terminal tab on .+, in this folder\. Terminals already open stay as they are\./,
    );
    fireEvent.click(screen.getByTestId("files-open-shell"));
    expect(connect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "c1" }),
      { mode: "tab", remotePath: "/home/me" },
    );
  });

  it("does not open a shell at a folder whose name the shell's cd cannot take", async () => {
    await show();
    await act(() => useSftpStore.getState().navigate("remote", "/tmp/a\nb"));
    await waitFor(() => expect(screen.getByTestId("files-open-shell")).toBeDisabled());
    expect(screen.getByTestId("files-open-shell-refused")).toHaveTextContent(
      "No shell here: the folder name holds a control character",
    );
  });

  it("disconnects from the header", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-disconnect"));
    expect(calls("sftp_disconnect")).toEqual([{ sessionId: "s1" }]);
    expect(screen.getByText("No connection open")).toBeInTheDocument();
  });
});

describe("rows", () => {
  it("selects with click, ctrl-click and shift-click", async () => {
    await show();
    fireEvent.click(row("local", "docs"));
    expect(row("local", "docs")).toHaveAttribute("aria-current", "true");
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    expect(row("local", "docs")).toHaveAttribute("aria-current", "true");
    expect(row("local", "b.txt")).toHaveAttribute("aria-current", "true");
    fireEvent.click(row("local", "docs"));
    fireEvent.click(row("local", "b.txt"), { shiftKey: true });
    expect(row("local", "a.txt")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("files-footer-local")).toHaveTextContent("4 items, 3 selected");
  });

  it("opens a folder on double-click and Enter, not a file", async () => {
    await show();
    fireEvent.doubleClick(row("local", "a.txt"));
    expect(calls("sftp_list")).toHaveLength(2);
    fireEvent.doubleClick(row("local", "docs"));
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work/docs"),
    );
    fireEvent.change(screen.getByTestId("files-path-local"), { target: { value: "/work" } });
    fireEvent.keyDown(screen.getByTestId("files-path-local"), { key: "Enter" });
    await waitFor(() => expect(row("local", "docs")).toBeInTheDocument());
    const docs = row("local", "docs");
    docs.focus();
    fireEvent.keyDown(docs, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work/docs"),
    );
  });

  it("Space picks a row without opening it", async () => {
    await show();
    act(() => useSftpStore.getState().select("local", "/work/a.txt", "replace"));
    const docs = row("local", "docs");
    docs.focus();
    fireEvent.keyDown(docs, { key: " " });
    expect(row("local", "docs")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work");
  });

  describe("from the keyboard", () => {
    const DOCS: FileEntry[] = [
      entry("/work/docs", "guide.md"),
      entry("/work/docs", "notes.md"),
    ];
    const withDocs = () =>
      answer({
        sftp_list: (input) =>
          listing(
            input.path as string,
            input.path === "/work" ? LOCAL : input.path === "/work/docs" ? DOCS : [],
          ),
      });
    const focused = () => (document.activeElement as HTMLElement | null)?.dataset.name;
    const picked = (side: "local" | "remote" = "local") => useSftpStore.getState()[side].selected;

    it("keeps the focus in the list after Enter opens a folder, on its first row", async () => {
      withDocs();
      await show();
      const docs = row("local", "docs");
      docs.focus();
      fireEvent.keyDown(docs, { key: "Enter" });
      await waitFor(() => expect(row("local", "guide.md")).toBeInTheDocument());
      await waitFor(() => expect(focused()).toBe("guide.md"));
      expect(picked()).toEqual(["/work/docs/guide.md"]);
      fireEvent.keyDown(row("local", "guide.md"), { key: "ArrowDown" });
      await waitFor(() => expect(focused()).toBe("notes.md"));
    });

    it("goes back up with Backspace, on the folder it left", async () => {
      withDocs();
      answer({
        sftp_list: (input) => ({
          ...listing(
            input.path as string,
            input.path === "/work" ? LOCAL : input.path === "/work/docs" ? DOCS : [],
          ),
          parent: input.path === "/work/docs" ? "/work" : "/",
        }),
      });
      await show();
      const docs = row("local", "docs");
      docs.focus();
      fireEvent.keyDown(docs, { key: "Enter" });
      await waitFor(() => expect(focused()).toBe("guide.md"));
      fireEvent.keyDown(row("local", "guide.md"), { key: "Backspace" });
      await waitFor(() => expect(focused()).toBe("docs"));
      expect(picked()).toEqual(["/work/docs"]);
    });

    it("selects the row the list is entered on, and the arrows move the selection", async () => {
      await show();
      act(() => row("local", "docs").focus());
      expect(picked()).toEqual(["/work/docs"]);
      fireEvent.keyDown(row("local", "docs"), { key: "ArrowDown" });
      await waitFor(() => expect(focused()).toBe("a.txt"));
      expect(picked()).toEqual(["/work/a.txt"]);
      fireEvent.keyDown(row("local", "a.txt"), { key: "ArrowDown", shiftKey: true });
      await waitFor(() => expect(focused()).toBe("b.txt"));
      expect(picked()).toEqual(["/work/a.txt", "/work/b.txt"]);
    });

    it("leaves a selection made before the list is entered alone", async () => {
      await show();
      act(() => useSftpStore.getState().select("local", "/work/b.txt", "replace"));
      act(() => row("local", "docs").focus());
      expect(picked()).toEqual(["/work/b.txt"]);
    });

    it("does not select on the focus a click gives, so ctrl-click still adds", async () => {
      await show();
      fireEvent.click(row("local", "a.txt"));
      act(() => useSftpStore.getState().select("local", "/work/a.txt", "toggle"));
      expect(picked()).toEqual([]);
      const b = row("local", "b.txt");
      fireEvent.pointerDown(b);
      act(() => b.focus());
      fireEvent.click(b, { ctrlKey: true });
      expect(picked()).toEqual(["/work/b.txt"]);
    });

    const pressAt = (at: number, key: string) =>
      act(async () => {
        const element = document.activeElement!;
        const event = createEvent.keyDown(element, { key });
        Object.defineProperty(event, "timeStamp", { value: at });
        fireEvent(element, event);
      });

    it("jumps to a name as it is typed, and starts a new word after a pause", async () => {
      await show();
      act(() => row("local", "docs").focus());
      await pressAt(1000, "l");
      await waitFor(() => expect(focused()).toBe("link"));
      expect(picked()).toEqual(["/work/link"]);
      await pressAt(1100, "b");
      expect(focused()).toBe("link");
      await pressAt(1800, "b");
      await waitFor(() => expect(focused()).toBe("b.txt"));
    });

    it("forgets a key move that did not move, so entering again leaves the selection", async () => {
      await show();
      act(() => row("local", "docs").focus());
      fireEvent.keyDown(row("local", "docs"), { key: "Home" });
      await act(async () => {});
      act(() => screen.getByTestId("files-path-local").focus());
      act(() => useSftpStore.getState().select("local", "/work/b.txt", "replace"));
      act(() => row("local", "docs").focus());
      expect(picked()).toEqual(["/work/b.txt"]);
    });

    it("does not wrap round when Shift stretches past the end", async () => {
      await show();
      act(() => row("local", "b.txt").focus());
      fireEvent.keyDown(row("local", "b.txt"), { key: "ArrowDown", shiftKey: true });
      await waitFor(() => expect(focused()).toBe("link"));
      fireEvent.keyDown(row("local", "link"), { key: "ArrowDown", shiftKey: true });
      await act(async () => {});
      expect(focused()).toBe("link");
      expect(picked()).toEqual(["/work/b.txt", "/work/link"]);
    });

    it("leaves the focus where the user took it while a folder loads", async () => {
      let release: () => void = () => {};
      answer({
        sftp_list: (input) =>
          input.path === "/work/docs"
            ? new Promise((resolve) => {
                release = () => resolve(listing("/work/docs", DOCS));
              })
            : listing(input.path as string, input.path === "/work" ? LOCAL : []),
      });
      await show();
      act(() => row("local", "docs").focus());
      fireEvent.keyDown(row("local", "docs"), { key: "Enter" });
      const field = screen.getByTestId("files-path-local");
      act(() => field.focus());
      await act(async () => release());
      await waitFor(() => expect(row("local", "guide.md")).toBeInTheDocument());
      await act(async () => {});
      expect(document.activeElement).toBe(field);
    });

    it("takes a space into a name being typed", async () => {
      answer({
        sftp_list: (input) =>
          listing(
            input.path as string,
            input.path === "/work"
              ? [entry("/work", "a"), entry("/work", "my file"), entry("/work", "my folder")]
              : [],
          ),
      });
      await show();
      act(() => row("local", "a").focus());
      for (const [at, key] of [[1000, "m"], [1100, "y"], [1200, " "], [1300, "f"], [1400, "o"]] as const) {
        await pressAt(at, key);
      }
      await waitFor(() => expect(focused()).toBe("my folder"));
      expect(picked()).toEqual(["/work/my folder"]);
    });

    it("drops the hover look while the keys are used, until the pointer moves", async () => {
      await show();
      const list = screen.getByTestId("files-list-local");
      // The rows' hover background is off while the list carries data-keys.
      expect(row("local", "docs").className).toContain("group-not-data-keys/list:hover:");
      act(() => row("local", "docs").focus());
      fireEvent.keyDown(row("local", "docs"), { key: "ArrowDown" });
      expect(list).toHaveAttribute("data-keys");
      fireEvent.pointerMove(list);
      expect(list).not.toHaveAttribute("data-keys");
    });

    it("moves without selecting with Ctrl and an arrow, and Space adds the row", async () => {
      await show();
      act(() => row("local", "docs").focus());
      fireEvent.keyDown(row("local", "docs"), { key: "ArrowDown", ctrlKey: true });
      await waitFor(() => expect(focused()).toBe("a.txt"));
      expect(picked()).toEqual(["/work/docs"]);
      fireEvent.keyDown(row("local", "a.txt"), { key: " " });
      expect(picked()).toEqual(["/work/docs", "/work/a.txt"]);
    });
  });

  it("goes up to the parent folder", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-up-local"));
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/"),
    );
  });

  it("lets Tab reach the parent folder in an empty one, where no row leads up to it", async () => {
    await show();
    await act(() => useSftpStore.getState().navigate("local", "/work/empty"));
    await waitFor(() => expect(screen.getByTestId("files-empty-local")).toBeInTheDocument());
    const up = screen.getByTestId("files-up-local");
    expect(up).toHaveAttribute("tabindex", "0");
    expect(up).toHaveAttribute("data-drop-dir", "/");
  });

  it("reaches the parent folder above the first row from the keyboard", async () => {
    await show();
    const up = screen.getByTestId("files-up-local");
    const first = pane("local").getAllByTestId("file-row")[0];
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(up);
    fireEvent.keyDown(up, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: "ArrowUp" });
    fireEvent.keyDown(up, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/"),
    );
    // At the top there is nothing above.
    expect(pane("local").queryByTestId("files-up-local")).toBeNull();
  });

  it("lets the app's shortcuts through from the parent folder's row", async () => {
    await show();
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    try {
      fireEvent.keyDown(screen.getByTestId("files-up-local"), { key: "k", ctrlKey: true });
      expect(heard).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", heard);
    }
  });

  it("runs no row's action from the parent folder's row, but makes a folder and goes up", async () => {
    await show();
    const first = pane("local").getAllByTestId("file-row")[0];
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowUp" });
    const up = screen.getByTestId("files-up-local");
    expect(document.activeElement).toBe(up);
    // The row left stays selected; its actions must not run from "..".
    expect(useSftpStore.getState().local.selected).not.toEqual([]);
    for (const key of ["Delete", "F8", "F2", "F5"]) {
      fireEvent.keyDown(up, { key });
      expect(useSftpStore.getState().dialog).toBeNull();
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "sftp_start_transfer")).toBe(false);
    fireEvent.keyDown(up, { key: "F7" });
    expect(useSftpStore.getState().dialog).toMatchObject({ kind: "mkdir", side: "local" });
    act(() => useSftpStore.getState().setDialog(null));
    fireEvent.keyDown(up, { key: "Backspace" });
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/"),
    );
  });

  it("acts from the parent folder's row on a selection made on purpose", async () => {
    await show();
    const rows = pane("local").getAllByTestId("file-row");
    fireEvent.click(rows[2], { ctrlKey: true });
    fireEvent.click(rows[0], { ctrlKey: true });
    act(() => rows[0].focus());
    fireEvent.keyDown(rows[0], { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByTestId("files-up-local"), { key: "F8" });
    expect(useSftpStore.getState().dialog).toMatchObject({ kind: "delete", side: "local" });
    expect((useSftpStore.getState().dialog as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("goes up one folder for a double click on the parent folder's row", async () => {
    await show();
    // The double click's second click lands after the first one's listing.
    fireEvent.click(screen.getByTestId("files-up-local"), { detail: 1 });
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/"),
    );
    const listed = invokeMock.mock.calls.filter(([cmd]) => cmd === "sftp_list").length;
    useSftpStore.setState((s) => ({ local: { ...s.local, parent: "/up" } }));
    fireEvent.click(await screen.findByTestId("files-up-local"), { detail: 2 });
    await new Promise((r) => setTimeout(r, 50));
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "sftp_list").length).toBe(listed);
    expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/");
  });

  it("names each side, with the server's address under Remote once connected", async () => {
    await show({ connect: false });
    expect(screen.getByTestId("files-pane-local")).toHaveAccessibleName("Local");
    expect(screen.getByTestId("files-pane-remote")).toHaveAccessibleName("Remote");
    expect(screen.queryByTestId("files-subtitle-remote")).toBeNull();
    await act(() => useSftpStore.getState().connect("c1"));
    expect(await screen.findByTestId("files-subtitle-remote")).toHaveTextContent("me@web");
    // The list that switches connection is in that pane, and the address is drawn once.
    expect(within(screen.getByTestId("files-pane-remote")).getByTestId("files-connection-select")).toBeInTheDocument();
    expect(screen.getByTestId("files-status")).toHaveClass("sr-only");
  });

  it("puts the folder shown back in the path field when a typed one fails", async () => {
    await show();
    answer({
      sftp_list: () => {
        throw "No such file";
      },
    });
    const field = screen.getByTestId("files-path-local");
    fireEvent.change(field, { target: { value: "/nope" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByTestId("files-error-local");
    expect(field).toHaveValue("/work");
  });

  it("keeps what is being typed when a refresh fails", async () => {
    await show();
    const field = screen.getByTestId("files-path-local");
    fireEvent.change(field, { target: { value: "/half-typed" } });
    answer({
      sftp_list: () => {
        throw "No such file";
      },
    });
    fireEvent.click(screen.getByTestId("files-refresh-local"));
    await screen.findByTestId("files-error-local");
    expect(field).toHaveValue("/half-typed");
  });

  it("goes to a typed path ending in a space as typed, without a pasted leading space", async () => {
    await show();
    const field = screen.getByTestId("files-path-local");
    fireEvent.change(field, { target: { value: "  /work/a " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(calls("sftp_list")).toContainEqual({ target: { side: "local" }, path: "/work/a " }),
    );
  });

  it("opens a server file for editing on double-click, over the pane's session", async () => {
    answer({
      sftp_edit_open: () => ({
        edit_id: "e1",
        name: "conf.txt",
        remote_path: "/home/me/conf.txt",
        temp_path: "/tmp/e1/conf.txt",
        size: 4,
      }),
      sftp_edit_read: () => "text",
    });
    await show();
    fireEvent.doubleClick(row("remote", "conf.txt"));
    await waitFor(() =>
      expect(calls("sftp_edit_open")).toEqual([
        { connectionId: "c1", remotePath: "/home/me/conf.txt", sessionId: "s1" },
      ]),
    );
    // One at a time: a second double-click while it is open starts nothing.
    await waitFor(() => expect(useSftpStore.getState().edit?.text).toBe("text"));
    fireEvent.doubleClick(row("remote", "conf.txt"));
    expect(calls("sftp_edit_open")).toHaveLength(1);
  });

  it("opens a server file for editing on Enter, as a double-click does; a local file only gets picked", async () => {
    answer({
      sftp_edit_open: () => ({
        edit_id: "e1",
        name: "conf.txt",
        remote_path: "/home/me/conf.txt",
        temp_path: "/tmp/e1/conf.txt",
        size: 4,
      }),
      sftp_edit_read: () => "text",
    });
    await show();
    const local = row("local", "a.txt");
    local.focus();
    fireEvent.keyDown(local, { key: "Enter" });
    expect(useSftpStore.getState().local.selected).toEqual(["/work/a.txt"]);
    const conf = row("remote", "conf.txt");
    conf.focus();
    fireEvent.keyDown(conf, { key: "Enter" });
    await waitFor(() =>
      expect(calls("sftp_edit_open")).toEqual([
        { connectionId: "c1", remotePath: "/home/me/conf.txt", sessionId: "s1" },
      ]),
    );
  });

  it("offers Dismiss, not Retry, for a folder that refused to open", async () => {
    await show({ connect: false });
    answer({
      sftp_list: (args) => {
        if (args.path === "/root") throw "Could not read /root: Permission denied";
        return listing("/work", LOCAL);
      },
    });
    const field = screen.getByTestId("files-path-local");
    fireEvent.change(field, { target: { value: "/root" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByTestId("files-error-local")).toHaveTextContent("Permission denied"),
    );
    // The folder still listed is fine: listing it again would only hide the refusal.
    expect(screen.queryByTestId("files-error-local-retry")).not.toBeInTheDocument();
    const listed = calls("sftp_list").length;
    fireEvent.click(screen.getByTestId("files-error-local-dismiss"));
    expect(screen.queryByTestId("files-error-local")).not.toBeInTheDocument();
    expect(calls("sftp_list")).toHaveLength(listed);
    expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work");
  });

  it("retries the folder that failed when no folder is listed yet", async () => {
    await show({ connect: false });
    answer({
      sftp_list: () => {
        throw "Could not read /home/me: Timed out";
      },
    });
    await act(() => useSftpStore.getState().connect("c1"));
    await waitFor(() => expect(screen.getByTestId("files-error-remote")).toHaveTextContent("Timed out"));
    answer();
    fireEvent.click(screen.getByTestId("files-error-remote-retry"));
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"),
    );
    expect(calls("sftp_list").at(-1)).toEqual({
      target: { side: "remote", session_id: "s1" },
      path: "/home/me",
    });
  });

  it("shows a load failure with a retry", async () => {
    await show();
    answer({
      sftp_list: () => {
        throw "Permission denied";
      },
    });
    fireEvent.click(screen.getByTestId("files-refresh-local"));
    await waitFor(() =>
      expect(screen.getByTestId("files-error-local")).toHaveTextContent("Permission denied"),
    );
    answer();
    fireEvent.click(screen.getByTestId("files-error-local-retry"));
    await waitFor(() => expect(screen.queryByTestId("files-error-local")).not.toBeInTheDocument());
  });

  it("says when a listing is cut short or leaves names out", async () => {
    answer({
      sftp_list: () => ({ ...listing("/work", LOCAL), omitted: 2, truncated: true }),
    });
    await show({ connect: false });
    const footer = screen.getByTestId("files-footer-local");
    expect(footer).toHaveTextContent("Only the first 4 are shown");
    expect(footer).toHaveTextContent("2 with names that cannot be shown safely");
  });

  it("offers its actions in a context menu, from the keyboard too", async () => {
    await show();
    const conf = row("remote", "conf.txt");
    conf.focus();
    fireEvent.keyDown(conf, { key: "F10", shiftKey: true });
    const menu = await screen.findByRole("menu", { name: "Actions for conf.txt" });
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete…" }));
    expect(await screen.findByTestId("files-delete-confirm")).toHaveTextContent("Delete conf.txt?");
  });

  it("words a row's menu as the toolbar, the toolbar's buttons first and Delete… last", async () => {
    await show();
    fireEvent.contextMenu(row("remote", "conf.txt"));
    const menu = await screen.findByRole("menu", { name: "Actions for conf.txt" });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Download",
      "Edit",
      "Rename…",
      "Permissions…",
      "Delete…",
    ]);
    // What asks before it acts says so, on the toolbar too.
    for (const name of ["New file…", "New folder…", "Rename…", "Permissions…", "Delete…"]) {
      expect(pane("remote").getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("opens the folder's menu beside the rows, with the pane's buttons for it", async () => {
    await show();
    fireEvent.contextMenu(screen.getByTestId("files-list-local"));
    const menu = await screen.findByRole("menu", { name: "Actions for this folder on Local" });
    expect([...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent)).toEqual([
      "Refresh",
      "Show hidden files",
      "New file…",
      "New folder…",
    ]);
    // A setting, said as on or off, as the toolbar's pressed button is.
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Show hidden files" })).toHaveAttribute(
      "aria-checked",
      screen.getByTestId("files-hidden-local").getAttribute("aria-pressed"),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New folder…" }));
    await waitFor(() => expect(useSftpStore.getState().dialog).toEqual({ kind: "mkdir", side: "local", dir: "/work" }));
  });

  it("gives a symlink no permissions action", async () => {
    await show();
    fireEvent.click(row("local", "link"));
    expect(screen.getByTestId("files-chmod-local")).toBeDisabled();
    fireEvent.contextMenu(row("local", "link"));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Permissions…" })).toBeNull();
  });
});

describe("sorting, filtering and hidden files", () => {
  const initialSettings = useSettingsStore.getState().settings;
  const HIDDEN: FileEntry[] = [
    entry("/work", "docs", { kind: "dir", size: null, modified: 50 }),
    entry("/work", ".env", { size: 10, modified: 300 }),
    entry("/work", "big.iso", { size: 9000, modified: 100 }),
    entry("/work", "small.txt", { size: 5, modified: 200 }),
  ];
  const names = (side: "local" | "remote" = "local") =>
    pane(side).getAllByTestId("file-row").map((r) => r.dataset.name);

  beforeEach(() => {
    useSettingsStore.setState({ settings: initialSettings, loaded: true });
    answer({
      sftp_list: (input) => listing(input.path as string, input.path === "/work" ? HIDDEN : []),
      save_settings: (input) => input.settings,
    });
  });

  it("sorts by a column title, folders first, and reverses on a second click", async () => {
    await show({ connect: false });
    expect(names()).toEqual(["docs", ".env", "big.iso", "small.txt"]);
    fireEvent.click(screen.getByTestId("files-sort-size-local"));
    await waitFor(() => expect(names()).toEqual(["docs", "small.txt", ".env", "big.iso"]));
    expect(screen.getByTestId("files-sort-size-local")).toHaveAccessibleName("Size, sorted ascending");
    expect(screen.getByTestId("files-sort-name-local")).toHaveAccessibleName("Sort by name");
    fireEvent.click(screen.getByTestId("files-sort-size-local"));
    await waitFor(() => expect(names()).toEqual(["docs", "big.iso", ".env", "small.txt"]));
    const [saved] = calls("save_settings").slice(-1) as { settings: { files_sort: string; files_sort_descending: boolean } }[];
    expect(saved.settings).toMatchObject({ files_sort: "size", files_sort_descending: true });
    fireEvent.click(screen.getByTestId("files-sort-name-local"));
    await waitFor(() => expect(names()).toEqual(["docs", ".env", "big.iso", "small.txt"]));
  });

  it("hides names that start with a dot, and unpicks them", async () => {
    await show({ connect: false });
    fireEvent.click(row("local", ".env"));
    expect(screen.getByTestId("files-hidden-local")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("files-hidden-local"));
    await waitFor(() => expect(names()).toEqual(["docs", "big.iso", "small.txt"]));
    expect(useSftpStore.getState().local.selected).toEqual([]);
    expect(screen.getByTestId("files-footer-local")).toHaveTextContent("3 of 4 items");
    expect(screen.getByTestId("files-delete-local")).toBeDisabled();
  });

  it("shows or hides hidden files on each pane by itself, and saves each pane's choice", async () => {
    answer({
      sftp_list: (input) =>
        (input.target as PaneTarget).side === "remote"
          ? listing("/home/me", [entry("/home/me", ".profile"), entry("/home/me", "conf.txt")])
          : listing("/work", HIDDEN),
      save_settings: (input) => input.settings,
    });
    await show();
    expect(names("remote")).toEqual([".profile", "conf.txt"]);

    // The server's pane: its own setting, and this computer's is left as it was.
    fireEvent.click(row("remote", ".profile"));
    fireEvent.click(screen.getByTestId("files-hidden-remote"));
    await waitFor(() => expect(names("remote")).toEqual(["conf.txt"]));
    expect(screen.getByTestId("files-hidden-remote")).toHaveAttribute("aria-pressed", "false");
    expect(useSftpStore.getState().remote.selected).toEqual([]);
    expect(screen.getByTestId("files-hidden-local")).toHaveAttribute("aria-pressed", "true");
    expect(names()).toContain(".env");
    const saved = () =>
      (calls("save_settings").slice(-1) as { settings: Record<string, unknown> }[])[0].settings;
    expect(calls("save_settings")).toHaveLength(1);
    expect(saved()).toMatchObject({ files_show_hidden: true, files_show_hidden_remote: false });

    // This computer's: saved too, and the server's pane stays as it was left.
    fireEvent.click(screen.getByTestId("files-hidden-local"));
    await waitFor(() => expect(names()).not.toContain(".env"));
    expect(calls("save_settings")).toHaveLength(2);
    expect(saved()).toMatchObject({ files_show_hidden: false, files_show_hidden_remote: false });
    fireEvent.click(screen.getByTestId("files-hidden-remote"));
    await waitFor(() => expect(names("remote")).toEqual([".profile", "conf.txt"]));
    expect(names()).not.toContain(".env");
  });

  it("leaves the server's pane as it is when this computer's hidden files go first", async () => {
    answer({
      sftp_list: (input) =>
        (input.target as PaneTarget).side === "remote"
          ? listing("/home/me", [entry("/home/me", ".profile")])
          : listing("/work", HIDDEN),
      save_settings: (input) => input.settings,
    });
    await show();
    fireEvent.click(screen.getByTestId("files-hidden-local"));
    await waitFor(() => expect(names()).not.toContain(".env"));
    expect(names("remote")).toEqual([".profile"]);
    expect(screen.getByTestId("files-hidden-remote")).toHaveAttribute("aria-pressed", "true");
  });

  it("opens each pane with its saved hidden files choice", async () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, files_show_hidden_remote: false } }));
    answer({
      sftp_list: (input) =>
        (input.target as PaneTarget).side === "remote"
          ? listing("/home/me", [entry("/home/me", ".profile"), entry("/home/me", "conf.txt")])
          : listing("/work", HIDDEN),
    });
    await show();
    expect(names("remote")).toEqual(["conf.txt"]);
    expect(screen.getByTestId("files-hidden-remote")).toHaveAttribute("aria-pressed", "false");
    expect(names()).toContain(".env");
  });

  it("filters by a part of the name, and Escape clears it", async () => {
    await show({ connect: false });
    fireEvent.click(row("local", "big.iso"));
    const filter = screen.getByTestId("files-filter-local");
    fireEvent.change(filter, { target: { value: "TXT" } });
    expect(names()).toEqual(["small.txt"]);
    expect(useSftpStore.getState().local.selected).toEqual([]);
    fireEvent.change(filter, { target: { value: "zzz" } });
    expect(screen.getByTestId("files-empty-local")).toHaveTextContent("Nothing here matches the filter.");
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(filter).toHaveValue("");
    expect(names()).toHaveLength(4);
  });

  it("moves from the filter into the rows with the down arrow", async () => {
    await show({ connect: false });
    const filter = screen.getByTestId("files-filter-local");
    fireEvent.change(filter, { target: { value: "i" } });
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(row("local", "big.iso")));
  });

  it("forgets the filter when another folder opens", async () => {
    await show({ connect: false });
    fireEvent.change(screen.getByTestId("files-filter-local"), { target: { value: "docs" } });
    fireEvent.doubleClick(row("local", "docs"));
    await waitFor(() => expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work/docs"));
    expect(screen.getByTestId("files-filter-local")).toHaveValue("");
  });

  it("stretches a Shift selection over the rows in the order shown", async () => {
    await show({ connect: false });
    fireEvent.click(screen.getByTestId("files-sort-size-local"));
    await waitFor(() => expect(names()).toEqual(["docs", "small.txt", ".env", "big.iso"]));
    fireEvent.click(row("local", "small.txt"));
    fireEvent.click(row("local", "big.iso"), { shiftKey: true });
    expect(useSftpStore.getState().local.selected).toEqual(["/work/small.txt", "/work/.env", "/work/big.iso"]);
  });

  it("answers the commander keys on the selection or the focused row", async () => {
    await show();
    const big = row("local", "big.iso");
    big.focus();
    fireEvent.keyDown(big, { key: "F2" });
    // In the row itself, not in a panel.
    const renaming = await within(row("local", "big.iso")).findByTestId("files-rename-input");
    expect(renaming).toHaveValue("big.iso");
    expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(renaming, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());

    fireEvent.keyDown(row("local", "big.iso"), { key: "F7" });
    expect(await screen.findByTestId("files-name-input")).toHaveValue("");
    fireEvent.keyDown(screen.getByTestId("files-name-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument());

    fireEvent.click(row("local", "big.iso"));
    fireEvent.click(row("local", "small.txt"), { ctrlKey: true });
    fireEvent.keyDown(row("local", "small.txt"), { key: "F8" });
    expect(await screen.findByTestId("files-delete-confirm")).toHaveTextContent("Delete 2 items?");
    fireEvent.click(screen.getByTestId("files-delete-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument());
    fireEvent.keyDown(row("local", "small.txt"), { key: "Delete" });
    expect(await screen.findByTestId("files-delete-confirm")).toHaveTextContent("Delete 2 items?");
    fireEvent.click(screen.getByTestId("files-delete-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument());

    fireEvent.keyDown(row("local", "small.txt"), { key: "F5" });
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    expect(calls("sftp_delete")).toEqual([]);
  });

  it("starts one copy for an F5 held down", async () => {
    await show();
    fireEvent.click(row("local", "big.iso"));
    fireEvent.keyDown(row("local", "big.iso"), { key: "F5" });
    fireEvent.keyDown(row("local", "big.iso"), { key: "F5", repeat: true });
    fireEvent.keyDown(row("local", "big.iso"), { key: "F5", repeat: true });
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls("sftp_start_transfer")).toHaveLength(1);
  });

  it("counts a cut-off listing by what the backend sent, filtered or not", async () => {
    answer({
      sftp_list: (input) => ({ ...listing(input.path as string, input.path === "/work" ? HIDDEN : []), truncated: true }),
    });
    await show({ connect: false });
    fireEvent.change(screen.getByTestId("files-filter-local"), { target: { value: "big" } });
    expect(screen.getByTestId("files-footer-local")).toHaveTextContent("1 of 4 items");
    expect(screen.getByTestId("files-footer-local")).toHaveTextContent("Only the first 4 are shown.");
  });

  it("keeps what is typed in the filter while another folder loads", async () => {
    let release = () => {};
    answer({
      sftp_list: (input) =>
        input.path === "/work/docs"
          ? new Promise((resolve) => (release = () => resolve(listing("/work/docs", [entry("/work/docs", "guide.md")]))))
          : listing(input.path as string, input.path === "/work" ? HIDDEN : []),
    });
    await show({ connect: false });
    fireEvent.change(screen.getByTestId("files-filter-local"), { target: { value: "doc" } });
    fireEvent.doubleClick(row("local", "docs"));
    await waitFor(() => expect(screen.getByTestId("files-filter-local")).toHaveValue(""));
    fireEvent.change(screen.getByTestId("files-filter-local"), { target: { value: "gui" } });
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("files-pane-local")).toHaveAttribute("data-path", "/work/docs"));
    expect(screen.getByTestId("files-filter-local")).toHaveValue("gui");
    expect(names()).toEqual(["guide.md"]);
  });

  it("shows the sorting column in a narrow window too", async () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, files_sort: "modified" } }));
    await show({ connect: false });
    expect(screen.getByTestId("files-sort-modified-local").className).toMatch(/(^| )inline-flex/);
    expect(screen.getByTestId("files-sort-modified-local").className).not.toMatch(/(^| )hidden/);
    expect(screen.getByTestId("files-sort-size-local").className).not.toMatch(/(^| )hidden/);
    fireEvent.click(screen.getByTestId("files-sort-size-local"));
    await waitFor(() => expect(screen.getByTestId("files-sort-modified-local").className).toMatch(/(^| )hidden/));
  });

  it("leaves F2 alone with several rows picked", async () => {
    await show({ connect: false });
    fireEvent.click(row("local", "big.iso"));
    fireEvent.click(row("local", "small.txt"), { ctrlKey: true });
    fireEvent.keyDown(row("local", "small.txt"), { key: "F2" });
    expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument();
  });
});

describe("folder sizes", () => {
  const initialSettings = useSettingsStore.getState().settings;
  const sizeOf = (side: "local" | "remote", name: string) =>
    within(row(side, name)).queryByTestId("file-size")?.textContent;
  const calculate = async (side: "local" | "remote", name: string) => {
    fireEvent.contextMenu(row(side, name));
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Calculate size" }));
  };

  beforeEach(() => {
    useSettingsStore.setState({ settings: initialSettings, loaded: true });
  });

  it("adds up a folder on request, and forgets it in another folder", async () => {
    answer({ sftp_folder_size: () => ({ bytes: 2048, files: 3, unreadable: 0 }) });
    await show();
    expect(sizeOf("local", "docs")).toBe("");
    await calculate("local", "docs");
    await waitFor(() => expect(sizeOf("local", "docs")).toBe("2.0 KB"));
    expect(calls("sftp_folder_size")).toEqual([{ target: { side: "local" }, path: "/work/docs" }]);
    // A refresh of the same folder keeps it.
    await act(() => useSftpStore.getState().refresh("local"));
    expect(sizeOf("local", "docs")).toBe("2.0 KB");
    await act(() => useSftpStore.getState().navigate("local", "/"));
    expect(useSftpStore.getState().local.sizes).toEqual({});
  });

  it("marks a total missing folders it could not read", async () => {
    answer({ sftp_folder_size: () => ({ bytes: 10, files: 1, unreadable: 2 }) });
    await show();
    await calculate("remote", "site");
    await waitFor(() => expect(sizeOf("remote", "site")).toBe("10 B+"));
    expect(within(row("remote", "site")).getByTestId("file-size")).toHaveAttribute(
      "title",
      "1 file; 2 could not be read, so it holds more",
    );
  });

  it("stops counting when another folder opens, and says nothing of the cancel", async () => {
    let finish!: (size: unknown) => void;
    let listRoot!: () => void;
    answer({
      sftp_folder_size: () => new Promise((resolve) => (finish = resolve)),
      sftp_cancel_sizes: () => undefined,
      sftp_list: (input) =>
        input.path === "/"
          ? // The server's listing waits behind the walk until it is cancelled.
            new Promise((resolve) => (listRoot = () => resolve(listing("/", []))))
          : (input.target as PaneTarget).side === "remote"
            ? listing(input.path as string, input.path === "/home/me" ? REMOTE : [])
            : listing(input.path as string, input.path === "/work" ? LOCAL : []),
    });
    await show();
    await calculate("remote", "site");
    await waitFor(() => expect(sizeOf("remote", "site")).toBe("…"));
    const going = act(() => useSftpStore.getState().navigate("remote", "/"));
    expect(calls("sftp_cancel_sizes")).toEqual([{ target: { side: "remote", session_id: "s1" } }]);
    await act(async () => {
      finish(Promise.reject("Cancelled"));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(useSftpStore.getState().changeError).toBeNull();
    listRoot();
    await going;
  });

  it("keeps a size from the server left behind out of the next one's pane", async () => {
    let finish!: (size: unknown) => void;
    answer({ sftp_folder_size: () => new Promise((resolve) => (finish = resolve)) });
    await show();
    await calculate("remote", "site");
    await waitFor(() => expect(sizeOf("remote", "site")).toBe("…"));
    // Another connection that opens at the same folder, on a session of its own.
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "sftp_connect") return { session_id: "s2", start_path: "/home/me", label: "me@other" } as never;
      const input = (args ?? {}) as Record<string, unknown>;
      if (command === "sftp_list") return listing(input.path as string, REMOTE) as never;
      return undefined as never;
    });
    await act(() => useSftpStore.getState().connect("c1"));
    await waitFor(() => expect(useSftpStore.getState().sessionId).toBe("s2"));
    await act(async () => finish({ bytes: 99, files: 1, unreadable: 0 }));
    expect(useSftpStore.getState().remote.sizes).toEqual({});
  });

  it("does not reconnect for a size that ends lost on the server left behind", async () => {
    let fail!: (reason: unknown) => void;
    answer({ sftp_folder_size: () => new Promise((_, reject) => (fail = reject)) });
    await show();
    await calculate("remote", "site");
    await waitFor(() => expect(sizeOf("remote", "site")).toBe("…"));
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "sftp_connect") return { session_id: "s2", start_path: "/home/me", label: "me@other" } as never;
      const input = (args ?? {}) as Record<string, unknown>;
      if (command === "sftp_list") return listing(input.path as string, REMOTE) as never;
      return undefined as never;
    });
    await act(() => useSftpStore.getState().connect("c1"));
    await waitFor(() => expect(useSftpStore.getState().sessionId).toBe("s2"));
    const connects = calls("sftp_connect").length;
    await act(async () => {
      fail(rejection("The connection to the server was lost.", "sftp_session_lost"));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(calls("sftp_connect")).toHaveLength(connects);
    expect(useSftpStore.getState().sessionId).toBe("s2");
    expect(useSftpStore.getState().changeError).toBeNull();
  });

  it("stops at a lost connection and says so, not that the rest had no server", async () => {
    answer({
      sftp_list: (input) =>
        (input.target as PaneTarget).side === "remote"
          ? listing(input.path as string, input.path === "/home/me" ? [...REMOTE, entry("/home/me", "other", { kind: "dir", size: null })] : [])
          : listing(input.path as string, input.path === "/work" ? LOCAL : []),
      sftp_folder_size: () => {
        throw rejection(
          "The connection to the server was lost (could not read /home/me/site: timed out)",
          "sftp_session_lost",
        );
      },
    });
    await show();
    await act(() => useSftpStore.getState().measureFolders("remote", ["/home/me/site", "/home/me/other"]));
    expect(calls("sftp_folder_size")).toHaveLength(1);
    expect(useSftpStore.getState().changeError).toMatch(/connection to the server was lost/);
    // The reconnect that follows leaves no size counting on the old session.
    await waitFor(() => expect(useSftpStore.getState().sessionId).toBe("s1"));
    await waitFor(() => expect(useSftpStore.getState().remote.loading).toBe(false));
    expect(useSftpStore.getState().remote.sizes).toEqual({});
  });

  it("goes on to the next folder when one is gone from the listing meanwhile", async () => {
    const dir = (name: string) => entry("/work", name, { kind: "dir", size: null });
    let folders = [dir("one"), dir("two"), dir("three")];
    let finish!: (size: unknown) => void;
    answer({
      sftp_list: (input) =>
        (input.target as PaneTarget).side === "remote"
          ? listing(input.path as string, input.path === "/home/me" ? REMOTE : [])
          : listing(input.path as string, input.path === "/work" ? folders : []),
      sftp_folder_size: (input) =>
        input.path === "/work/one"
          ? new Promise((resolve) => (finish = resolve))
          : { bytes: 7, files: 1, unreadable: 0 },
    });
    await show();
    const counting = act(() =>
      useSftpStore.getState().measureFolders("local", ["/work/one", "/work/two", "/work/three"]),
    );
    await waitFor(() => expect(calls("sftp_folder_size")).toHaveLength(1));
    // "two" is deleted while "one" is counted.
    folders = [dir("one"), dir("three")];
    await act(() => useSftpStore.getState().refresh("local"));
    await act(async () => finish({ bytes: 5, files: 1, unreadable: 0 }));
    await counting;
    expect(useSftpStore.getState().local.sizes).toEqual({
      "/work/one": { bytes: 5, files: 1, unreadable: 0 },
      "/work/three": { bytes: 7, files: 1, unreadable: 0 },
    });
  });

  it("says why a folder could not be added up", async () => {
    answer({
      sftp_folder_size: () => {
        throw "Could not read /work/docs: Permission denied";
      },
    });
    await show();
    await calculate("local", "docs");
    await waitFor(() =>
      expect(useSftpStore.getState().changeError).toBe(
        "Could not add up docs. Could not read /work/docs: Permission denied",
      ),
    );
    expect(sizeOf("local", "docs")).toBe("");
  });

  it("hides the Size column, and the way to add up a folder, when turned off", async () => {
    useSettingsStore.setState({ settings: { ...initialSettings, files_show_size: false } });
    await show();
    expect(within(row("local", "a.txt")).queryByTestId("file-size")).toBeNull();
    expect(screen.queryByTestId("files-sort-size-local")).toBeNull();
    // Sorted by size, the title stays so the sort can be reversed or changed.
    act(() =>
      useSettingsStore.setState({
        settings: { ...initialSettings, files_show_size: false, files_sort: "size" },
      }),
    );
    expect(screen.getByTestId("files-sort-size-local")).toBeInTheDocument();
    fireEvent.contextMenu(row("local", "docs"));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Calculate size" })).toBeNull();
  });
});

describe("changing files", () => {
  it("creates a folder, and keeps the dialog open on a refusal", async () => {
    answer({
      sftp_mkdir: () => {
        throw "Could not create it: Permission denied";
      },
    });
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-remote"));
    const input = await screen.findByTestId("files-name-input");

    fireEvent.click(screen.getByTestId("files-name-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name is required");
    expect(calls("sftp_mkdir")).toEqual([]);

    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("files-name-dialog")).toHaveTextContent("Permission denied"),
    );
    expect(calls("sftp_mkdir")).toEqual([{ target: { side: "remote", session_id: "s1" }, dir: "/home/me", name: "new" }]);

    // The button stays disabled until the refused action has finished.
    await waitFor(() => expect(screen.getByTestId("files-name-submit")).toBeEnabled());
    answer();
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() => expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument());
  });

  it("creates an empty file from the pane's button", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-mkfile-remote"));
    const dialog = await screen.findByTestId("files-name-dialog");
    expect(dialog).toHaveTextContent("New file");
    expect(dialog).toHaveTextContent("Create an empty file in /home/me on the server.");
    // The same checks as a folder's name, before anything is sent.
    fireEvent.change(screen.getByTestId("files-name-input"), { target: { value: "conf.txt" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("conf.txt already exists");
    expect(calls("sftp_new_file")).toEqual([]);

    fireEvent.change(screen.getByTestId("files-name-input"), { target: { value: "notes.txt" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() => expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument());
    expect(calls("sftp_new_file")).toEqual([
      { target: { side: "remote", session_id: "s1" }, dir: "/home/me", name: "notes.txt" },
    ]);
    expect(calls("sftp_mkdir")).toEqual([]);
  });

  it("refuses, under the field, a name the folder already has", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-remote"));
    fireEvent.change(await screen.findByTestId("files-name-input"), { target: { value: "site" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("site already exists");
    expect(calls("sftp_mkdir")).toEqual([]);
    fireEvent.keyDown(screen.getByTestId("files-name-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("files-name-dialog")).not.toBeInTheDocument());

    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const field = await screen.findByTestId("files-rename-input");
    fireEvent.change(field, { target: { value: "b.txt" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByTestId("files-rename-error")).toHaveTextContent("b.txt already exists");
    expect(calls("sftp_rename")).toEqual([]);
    // A change of case alone is still sent: the server decides.
    fireEvent.change(field, { target: { value: "A.txt" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(calls("sftp_rename")).toHaveLength(1));
  });

  it("keeps a dialog opened while a slow New folder was being made", async () => {
    let made: () => void = () => {};
    answer({ sftp_mkdir: () => new Promise<void>((resolve) => (made = resolve)) });
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-remote"));
    fireEvent.change(await screen.findByTestId("files-name-input"), { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() => expect(calls("sftp_mkdir")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("files-mkfile-remote"));
    await waitFor(() => expect(screen.getByTestId("files-name-dialog")).toHaveTextContent("New file"));

    await act(async () => made());
    await act(async () => {});
    expect(screen.getByTestId("files-name-dialog")).toHaveTextContent("New file");
  });

  it("creates a folder where the dialog was opened, even after the pane moved on", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-remote"));
    const input = await screen.findByTestId("files-name-input");
    expect(screen.getByTestId("files-name-dialog")).toHaveTextContent("/home/me");
    await act(() => useSftpStore.getState().navigate("remote", "/srv"));
    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() =>
      expect(calls("sftp_mkdir")).toEqual([
        { target: { side: "remote", session_id: "s1" }, dir: "/home/me", name: "new" },
      ]),
    );
  });

  it("keeps spaces at the ends of a name, and refuses what the server would", async () => {
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-remote"));
    const input = await screen.findByTestId("files-name-input");
    for (const [typed, refusal] of [
      ["   ", "Name is required"],
      ["..", "not a valid name"],
      ["a/b", "cannot contain /"],
      ["n".repeat(256), "255 bytes or shorter"],
    ]) {
      fireEvent.change(input, { target: { value: typed } });
      fireEvent.click(screen.getByTestId("files-name-submit"));
      expect(await screen.findByRole("alert")).toHaveTextContent(refusal);
    }
    expect(calls("sftp_mkdir")).toEqual([]);
    fireEvent.change(input, { target: { value: " new " } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() =>
      expect(calls("sftp_mkdir")).toEqual([
        { target: { side: "remote", session_id: "s1" }, dir: "/home/me", name: " new " },
      ]),
    );
  });

  it("refuses on this computer what Windows cannot store, as the backend does there", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    await show();
    fireEvent.click(screen.getByTestId("files-mkdir-local"));
    const input = await screen.findByTestId("files-name-input");
    for (const typed of ["a\\b", "C:evil", "a*b", 'a"b', "a<b", "a|b", "a?b", "end.", "end ", "CON", "con.txt", "lpt1.log", "Nul"]) {
      fireEvent.change(input, { target: { value: typed } });
      fireEvent.click(screen.getByTestId("files-name-submit"));
      expect(await screen.findByTestId("files-name-error")).toHaveTextContent(
        `"${typed}" is not a valid name on this system`,
      );
    }
    expect(calls("sftp_mkdir")).toEqual([]);
    // A name that only looks reserved.
    fireEvent.change(input, { target: { value: "console" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() =>
      expect(calls("sftp_mkdir")).toEqual([{ target: { side: "local" }, dir: "/work", name: "console" }]),
    );
  });

  it.each([
    ["Linux", "Mozilla/5.0 (X11; Linux x86_64)", "local"],
    ["Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "remote"],
  ] as const)("takes a Windows-reserved name on %s for the %s side", async (_os, ua, side) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    await show();
    fireEvent.click(screen.getByTestId(`files-mkdir-${side}`));
    fireEvent.change(await screen.findByTestId("files-name-input"), { target: { value: "CON:x" } });
    fireEvent.click(screen.getByTestId("files-name-submit"));
    await waitFor(() => expect(calls("sftp_mkdir")).toHaveLength(1));
  });

  it("does not rename a name submitted unchanged", async () => {
    answer({
      sftp_list: ({ path }) => listing(path as string, path === "/work" ? [entry("/work", "a ")] : []),
    });
    await show({ connect: false });
    fireEvent.click(row("local", "a "));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const input = await screen.findByTestId("files-rename-input");
    expect(input).toHaveValue("a ");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());
    expect(calls("sftp_rename")).toEqual([]);
  });

  it("renames in the row, starting from the current name, and keeps the field open on a refusal", async () => {
    answer({
      sftp_rename: () => {
        throw "Could not rename it: Permission denied";
      },
    });
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const input = await within(row("local", "a.txt")).findByTestId("files-rename-input");
    expect(input).toHaveValue("a.txt");
    // The name without its extension is picked, ready to be typed over.
    await waitFor(() => expect(input).toHaveFocus());
    expect([(input as HTMLInputElement).selectionStart, (input as HTMLInputElement).selectionEnd]).toEqual([0, 1]);

    // What the server would refuse is refused here, under the field.
    fireEvent.change(input, { target: { value: "a/b" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("files-rename-error")).toHaveTextContent("cannot contain /");
    expect(calls("sftp_rename")).toEqual([]);

    // The row's own keys are not for the field: Delete deletes a character, not the file.
    fireEvent.change(input, { target: { value: "c.txt" } });
    fireEvent.keyDown(input, { key: "Delete" });
    expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument();
    // A stray focus move keeps what was typed.
    fireEvent.blur(input);
    expect(screen.getByTestId("files-rename-input")).toHaveValue("c.txt");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("files-rename-error")).toHaveTextContent("Permission denied");
    expect(screen.getByTestId("files-rename-input")).toHaveValue("c.txt");
    answer();
    fireEvent.keyDown(screen.getByTestId("files-rename-input"), { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());
    expect(calls("sftp_rename").at(-1)).toEqual({ target: { side: "local" }, path: "/work/a.txt", newName: "c.txt" });
  });

  it("leaves the focus where the user puts it when an unchanged field closes", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const input = await screen.findByTestId("files-rename-input");
    await waitFor(() => expect(input).toHaveFocus());
    const filter = screen.getByTestId("files-filter-local");
    act(() => filter.focus());
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 20));
    expect(filter).toHaveFocus();
  });

  it("drops the field, with what was typed, once a filter hides its row", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    fireEvent.change(await screen.findByTestId("files-rename-input"), { target: { value: "zz.txt" } });
    const filter = screen.getByTestId("files-filter-local");
    fireEvent.change(filter, { target: { value: "big" } });
    await waitFor(() => expect(useSftpStore.getState().dialog).toBeNull());
    fireEvent.change(filter, { target: { value: "" } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument();
  });

  it("keeps the field able to take the focus while a change runs", async () => {
    let answerRename!: () => void;
    answer({ sftp_rename: () => new Promise<void>((resolve) => (answerRename = resolve)) });
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const input = await screen.findByTestId("files-rename-input");
    expect(input).toHaveAttribute("aria-required", "true");
    fireEvent.change(input, { target: { value: "c.txt" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input).toHaveAttribute("readonly"));
    // Disabled, it would lose the focus, and not get it back after a refusal.
    expect(input).not.toBeDisabled();
    // Sent, it cannot be taken back: Escape does not hide how it ends.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("files-rename-input")).toBeInTheDocument();
    await act(async () => answerRename());
  });

  it("puts the name back when the field is left unchanged, or the folder changes", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    fireEvent.blur(await screen.findByTestId("files-rename-input"));
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("files-rename-local"));
    await screen.findByTestId("files-rename-input");
    await act(() => useSftpStore.getState().navigate("local", "/"));
    await waitFor(() => expect(screen.queryByTestId("files-rename-input")).not.toBeInTheDocument());
    expect(useSftpStore.getState().dialog).toBeNull();
  });

  it("refuses a mode that is not octal and previews one that is", async () => {
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-chmod-remote"));
    // In the row itself, not in a panel.
    const input = await within(row("remote", "conf.txt")).findByTestId("files-chmod-input");
    expect(screen.queryByTestId("files-chmod-dialog")).not.toBeInTheDocument();
    expect(input).toHaveValue("644");
    expect(input).toHaveAttribute("aria-required", "true");
    expect(screen.getByTestId("files-chmod-preview")).toHaveTextContent("rw-r--r--");

    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("files-chmod-error")).toHaveTextContent("octal");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(calls("sftp_chmod")).toEqual([]);

    fireEvent.change(input, { target: { value: "600" } });
    expect(screen.getByTestId("files-chmod-preview")).toHaveTextContent("rw-------");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(calls("sftp_chmod")).toEqual([
        { target: { side: "remote", session_id: "s1" }, path: "/home/me/conf.txt", mode: 0o600 },
      ]),
    );
  });

  it("deletes only after confirming, starting on Cancel", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("files-delete-local"));
    const dialog = await screen.findByTestId("files-delete-confirm");
    expect(dialog).toHaveTextContent("Delete 2 items?");
    expect(dialog).toHaveTextContent("Symbolic links are removed, not what they point to");
    expect(screen.getByTestId("files-delete-confirm-cancel")).toHaveFocus();
    expect(calls("sftp_delete")).toEqual([]);

    fireEvent.click(screen.getByTestId("files-delete-confirm-confirm"));
    await waitFor(() => expect(calls("sftp_delete")).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument(),
    );
  });

  it("keeps the confirmation open when the delete fails", async () => {
    answer({
      sftp_delete: () => {
        throw "Permission denied";
      },
    });
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-delete-local"));
    fireEvent.click(await screen.findByTestId("files-delete-confirm-confirm"));
    expect(await screen.findByTestId("files-delete-confirm-error")).toHaveTextContent(
      "Permission denied",
    );
  });

  it("closes an open dialog when the connection closes", async () => {
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-delete-remote"));
    await screen.findByTestId("files-delete-confirm");
    act(() => useSftpStore.getState().disconnect());
    await waitFor(() =>
      expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument(),
    );
    expect(calls("sftp_delete")).toEqual([]);
  });

  it("says a lost session stopped a change, since its dialog closes", async () => {
    answer({
      sftp_delete: () => {
        throw rejection("The connection to the server was lost.", "sftp_session_lost");
      },
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-delete-remote"));
    fireEvent.click(await screen.findByTestId("files-delete-confirm-confirm"));
    expect(await screen.findByTestId("files-change-error")).toHaveTextContent(
      "That change did not finish",
    );
    expect(screen.queryByTestId("files-delete-confirm")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("files-change-error-dismiss"));
    expect(screen.queryByTestId("files-change-error")).not.toBeInTheDocument();
  });

  it("offers no change to the server's files while it has no session", async () => {
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    for (const id of ["rename", "chmod", "delete"]) {
      expect(screen.getByTestId(`files-${id}-remote`)).toBeEnabled();
    }
    act(() => useSftpStore.setState({ sessionId: null }));
    for (const id of ["rename", "chmod", "delete", "mkdir"]) {
      expect(screen.getByTestId(`files-${id}-remote`)).toBeDisabled();
    }
    expect(screen.getByTestId("files-edit")).toBeDisabled();
  });

  it("disables what the selection does not allow", async () => {
    await show();
    for (const id of ["rename", "chmod", "delete"]) {
      expect(screen.getByTestId(`files-${id}-local`)).toBeDisabled();
    }
    expect(screen.getByTestId("files-transfer-local")).toBeDisabled();
    expect(screen.getByTestId("files-edit")).toBeDisabled();
    fireEvent.click(row("remote", "site"));
    expect(screen.getByTestId("files-edit")).toBeDisabled();
    fireEvent.click(row("remote", "conf.txt"));
    expect(screen.getByTestId("files-edit")).toBeEnabled();
    expect(screen.getByTestId("files-rename-remote")).toBeEnabled();
    fireEvent.click(row("remote", "site"), { ctrlKey: true });
    expect(screen.getByTestId("files-edit")).toBeDisabled();
    expect(screen.getByTestId("files-rename-remote")).toBeDisabled();
    expect(screen.getByTestId("files-delete-remote")).toBeEnabled();
  });

  it("cannot copy with no connection open", async () => {
    await show({ connect: false });
    fireEvent.click(row("local", "a.txt"));
    expect(screen.getByTestId("files-transfer-local")).toBeDisabled();
  });
});

describe("transfers", () => {
  const onEvent = () => {
    const [args] = calls("sftp_start_transfer").slice(-1) as {
      onEvent: { onmessage: (e: unknown) => void };
    }[];
    return args.onEvent.onmessage;
  };

  async function uploading() {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-transfer-local"));
    return await screen.findByTestId("files-transfer");
  }

  it("shows progress and cancels", async () => {
    const transfer = await uploading();
    expect(transfer).toHaveAttribute("data-name", "a.txt");
    expect(transfer).toHaveAttribute("data-status", "running");
    act(() =>
      onEvent()({
        type: "progress",
        id: "t1",
        bytes_done: 1024,
        bytes_total: 4096,
        files_done: 0,
        files_total: 1,
      }),
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent("25%, 1.0 KB of 4.0 KB");

    fireEvent.click(screen.getByTestId("files-transfer-cancel"));
    await waitFor(() => expect(calls("sftp_cancel_transfer")).toEqual([{ id: "t1" }]));
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent("Cancelling");
    expect(screen.getByTestId("files-transfer-cancel")).toBeDisabled();

    act(() => onEvent()({ type: "cancelled", id: "t1" }));
    expect(screen.getByTestId("files-transfer")).toHaveAttribute("data-status", "cancelled");
    fireEvent.click(screen.getByTestId("files-transfer-dismiss"));
    expect(screen.queryByTestId("files-transfer")).not.toBeInTheDocument();
  });

  it("offers a row's buttons in its menu too, by right-click or Shift+F10", async () => {
    const transfer = await uploading();
    fireEvent.contextMenu(transfer);
    let menu = within(await screen.findByRole("menu", { name: "Actions for a.txt" }));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Cancel"]);
    fireEvent.click(menu.getByRole("menuitem", { name: "Cancel" }));
    await waitFor(() => expect(calls("sftp_cancel_transfer")).toEqual([{ id: "t1" }]));
    act(() => onEvent()({ type: "cancelled", id: "t1" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.keyDown(screen.getByTestId("files-transfer-dismiss"), { key: "F10", shiftKey: true });
    menu = within(await screen.findByRole("menu", { name: "Actions for a.txt" }));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Dismiss"]);
    fireEvent.click(menu.getByRole("menuitem", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByTestId("files-transfer")).not.toBeInTheDocument());
  });

  it("keeps a full bar on a copy that is done, which a small file is at once", async () => {
    await uploading();
    act(() =>
      onEvent()({
        type: "done",
        id: "t1",
        bytes: 10,
        files: 1,
        skipped: 0,
        notes: [],
        notes_dropped: 0,
        kept: 0,
        target: "/home/me/a.txt",
      }),
    );
    expect(screen.getByTestId("files-transfer")).toHaveAttribute("data-status", "done");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("says what was left out of a finished folder", async () => {
    await uploading();
    act(() =>
      onEvent()({
        type: "done",
        id: "t1",
        bytes: 2048,
        files: 3,
        skipped: 1,
        notes: [],
        notes_dropped: 0, kept: 0,
        target: "/home/me/a",
      }),
    );
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent(
      "3 files, 2.0 KB, 1 skipped",
    );
    fireEvent.click(screen.getByTestId("files-transfers-clear"));
    expect(screen.queryByTestId("files-transfers")).not.toBeInTheDocument();
  });

  it("names a file left out for differing from another only by case", async () => {
    await uploading();
    const note = "makefile was skipped: it differs from Makefile only by case here";
    act(() =>
      onEvent()({
        type: "done",
        id: "t1",
        bytes: 10,
        files: 1,
        skipped: 1,
        notes: [note],
        notes_dropped: 0, kept: 0,
        target: "/home/me/a",
      }),
    );
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent(`1 file, 10 B. ${note}`);
  });

  it("counts the skipped entries whose notes were left out", async () => {
    await uploading();
    act(() =>
      onEvent()({
        type: "done",
        id: "t1",
        bytes: 10,
        files: 1,
        skipped: 4,
        notes: ["a was skipped: its name cannot be used on the server"],
        notes_dropped: 2, kept: 0,
        target: "/home/me/a",
      }),
    );
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent(
      "1 file, 10 B, 1 skipped (symbolic links and special files). a was skipped: its name cannot be used on the server. 2 more skipped",
    );
  });

  it("shows why one failed", async () => {
    await uploading();
    act(() => onEvent()({ type: "failed", id: "t1", error: { code: "other", message: "No space left" } }));
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent("No space left");
  });

  it.each([
    ["files-conflict-replace", "replace"],
    ["files-conflict-keep-both", "keep_both"],
  ])("asks what to do with a file, and %s starts it again so", async (button, answer) => {
    await uploading();
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }),
    );
    const dialog = await screen.findByTestId("files-conflict");
    expect(dialog).toHaveTextContent("a.txt already exists");
    expect(dialog).toHaveTextContent("/home/me/a.txt is already on");
    // A file has nothing to add: no Add missing, and Skip has the focus.
    expect(screen.queryByTestId("files-conflict-add-missing")).not.toBeInTheDocument();
    expect(screen.getByTestId("files-conflict-skip")).toHaveFocus();
    // Nothing else is running: nothing for "the others" to mean.
    expect(screen.queryByTestId("files-conflict-for-others")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(button));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const [, second] = calls("sftp_start_transfer") as { input: { on_conflict: string } }[];
    expect(second.input.on_conflict).toBe(answer);
    await waitFor(() => expect(screen.queryByTestId("files-conflict")).not.toBeInTheDocument());
  });

  it("asks about a conflict after Local was hidden with a rename still open in it", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(screen.getByTestId("files-rename-local"));
    const input = await screen.findByTestId("files-rename-input");
    fireEvent.change(input, { target: { value: "a2.txt" } });
    // A click elsewhere: kept open, since it changed.
    fireEvent.blur(input);
    fireEvent.click(screen.getByTestId("files-hide-local"));
    await act(() => useSftpStore.getState().uploadPaths(["/work/a.txt"], "/home/me"));
    act(() => onEvent()({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }));
    expect(await screen.findByTestId("files-conflict")).toBeInTheDocument();
  });

  it("answers one question per double-click, not the next one too", async () => {
    await show();
    await act(() => useSftpStore.getState().uploadPaths(["/work/a.txt", "/work/b.txt"], "/home/me"));
    const [first, second] = calls("sftp_start_transfer") as { onEvent: { onmessage: (e: unknown) => void } }[];
    act(() => first.onEvent.onmessage({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }));
    act(() => second.onEvent.onmessage({ type: "conflict", id: "t2", target: "/home/me/b.txt", target_is_dir: false }));
    fireEvent.click(await screen.findByTestId("files-conflict-replace"), { detail: 1 });
    // The second click lands where the next question's Replace now is.
    fireEvent.click(await screen.findByTestId("files-conflict-replace"), { detail: 2 });
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls("sftp_start_transfer")).toHaveLength(3);
    expect(screen.getByTestId("files-conflict")).toHaveTextContent("b.txt already exists");
  });

  it("skips on Escape", async () => {
    await uploading();
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }),
    );
    fireEvent.keyDown(await screen.findByTestId("files-conflict"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("files-transfer")).not.toBeInTheDocument());
    expect(calls("sftp_start_transfer")).toHaveLength(1);
  });

  it("names the computer that holds what would be replaced", async () => {
    await uploading();
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }),
    );
    expect(await screen.findByTestId("files-conflict")).toHaveTextContent(
      "/home/me/a.txt is already on web",
    );
    fireEvent.click(screen.getByTestId("files-conflict-skip"));
    await waitFor(() => expect(screen.queryByTestId("files-conflict")).not.toBeInTheDocument());

    fireEvent.click(row("remote", "site"));
    fireEvent.click(screen.getByTestId("files-transfer-remote"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    act(() => onEvent()({ type: "conflict", id: "t1", target: "/work/site", target_is_dir: true }));
    expect(await screen.findByTestId("files-conflict")).toHaveTextContent(
      "The folder /work/site is already on this computer",
    );
  });

  it("waits for an open confirmation before asking about a conflict", async () => {
    await uploading();
    fireEvent.click(row("local", "b.txt"));
    fireEvent.click(screen.getByTestId("files-delete-local"));
    await screen.findByTestId("files-delete-confirm");
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false }),
    );
    expect(screen.queryByTestId("files-conflict")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("files-delete-confirm-cancel"));
    expect(await screen.findByTestId("files-conflict")).toBeInTheDocument();
  });

  it("offers to add what a folder lacks, and skip writes nothing", async () => {
    await uploading();
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a", target_is_dir: true }),
    );
    const dialog = await screen.findByTestId("files-conflict");
    expect(dialog).toHaveTextContent("Add missing copies only what is not there yet");
    expect(dialog).toHaveTextContent("Replace changed also writes over files whose size or date differs");
    expect(screen.getByTestId("files-conflict-add-missing")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("files-conflict-skip"));
    await waitFor(() => expect(screen.queryByTestId("files-transfer")).not.toBeInTheDocument());
    expect(calls("sftp_start_transfer")).toHaveLength(1);
  });

  it.each([
    ["adds what a folder lacks", "add-missing", "add_missing"],
    ["replaces what changed in a folder", "replace-changed", "replace_changed"],
  ])("%s when asked", async (_, button, answer) => {
    await uploading();
    act(() =>
      onEvent()({ type: "conflict", id: "t1", target: "/home/me/a", target_is_dir: true }),
    );
    fireEvent.click(await screen.findByTestId(`files-conflict-${button}`));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const [, second] = calls("sftp_start_transfer") as {
      input: { on_conflict: string };
      sessionId: string;
    }[];
    expect(second.input.on_conflict).toBe(answer);
    expect(second.sessionId).toBe("s1");
  });

  it("retries a failed transfer from its row", async () => {
    await uploading();
    act(() =>
      onEvent()({
        type: "progress",
        id: "t1",
        bytes_done: 5,
        bytes_total: 10,
        files_done: 0,
        files_total: 1,
      }),
    );
    act(() => onEvent()({ type: "failed", id: "t1", error: { code: "other", message: "Connection lost" } }));
    fireEvent.click(screen.getByTestId("files-transfer-retry"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const [, second] = calls("sftp_start_transfer") as { input: { on_conflict: string } }[];
    expect(second.input.on_conflict).toBe("add_missing");
  });

  it("says how many files were already there", async () => {
    await uploading();
    act(() =>
      onEvent()({
        type: "done",
        id: "t1",
        bytes: 10,
        files: 1,
        skipped: 0,
        notes: [],
        notes_dropped: 0,
        kept: 3,
        target: "/home/me/a",
      }),
    );
    expect(screen.getByTestId("files-transfer-status")).toHaveTextContent(
      "1 file, 10 B, 3 already there",
    );
  });

  it("asks about one conflict at a time", async () => {
    await show();
    let id = 0;
    answer({ sftp_start_transfer: () => `t${++id}` });
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("files-transfer-local"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const channels = calls("sftp_start_transfer") as {
      input: { source: string };
      onEvent: { onmessage: (e: unknown) => void };
    }[];
    act(() => {
      channels[0].onEvent.onmessage({
        type: "conflict",
        id: "t1",
        target: "/home/me/a.txt",
        target_is_dir: false,
      });
      channels[1].onEvent.onmessage({
        type: "conflict",
        id: "t2",
        target: "/home/me/b.txt",
        target_is_dir: false,
      });
    });
    expect(await screen.findByTestId("files-conflict")).toHaveTextContent("a.txt");
    fireEvent.click(screen.getByTestId("files-conflict-skip"));
    await waitFor(() => expect(screen.getByTestId("files-conflict")).toHaveTextContent("b.txt"));
  });

  it("skips only the question on screen on Escape, even with the box ticked", async () => {
    await show();
    let id = 0;
    answer({ sftp_start_transfer: () => `t${++id}` });
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("files-transfer-local"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const channels = calls("sftp_start_transfer") as {
      onEvent: { onmessage: (e: unknown) => void };
    }[];
    act(() => {
      channels[0].onEvent.onmessage({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false });
      channels[1].onEvent.onmessage({ type: "conflict", id: "t2", target: "/home/me/b.txt", target_is_dir: false });
    });
    fireEvent.click(await screen.findByTestId("files-conflict-for-others"));
    fireEvent.keyDown(screen.getByTestId("files-conflict"), { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("files-conflict")).toHaveTextContent("b.txt"));
  });

  it("answers the others the same when asked to", async () => {
    await show();
    let id = 0;
    answer({ sftp_start_transfer: () => `t${++id}` });
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("files-transfer-local"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    const channels = calls("sftp_start_transfer") as {
      onEvent: { onmessage: (e: unknown) => void };
    }[];
    act(() => {
      channels[0].onEvent.onmessage({ type: "conflict", id: "t1", target: "/home/me/a.txt", target_is_dir: false });
      channels[1].onEvent.onmessage({ type: "conflict", id: "t2", target: "/home/me/b.txt", target_is_dir: false });
    });
    fireEvent.click(await screen.findByTestId("files-conflict-for-others"));
    fireEvent.click(screen.getByTestId("files-conflict-keep-both"));
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(4));
    const answers = (calls("sftp_start_transfer") as { input: { on_conflict: string } }[])
      .slice(2)
      .map((c) => c.input.on_conflict);
    expect(answers).toEqual(["keep_both", "keep_both"]);
    expect(screen.queryByTestId("files-conflict")).not.toBeInTheDocument();
  });
});

describe("dragging", () => {
  /** What the pointer is over, as `elementFromPoint` would report it. */
  function pointerOver(element: Element | null) {
    document.elementFromPoint = vi.fn(() => element);
  }

  const drag = (from: HTMLElement, over: Element | null, point = { x: 50, y: 50 }) => {
    fireEvent.pointerDown(nameOf(from), { button: 0, clientX: 0, clientY: 0 });
    pointerOver(over);
    fireEvent.pointerMove(window, { clientX: point.x, clientY: point.y, buttons: 1 });
  };

  withPointerCoordinates();

  const lastInput = () => {
    const [args] = calls("sftp_start_transfer").slice(-1) as {
      input: { source: string; target_dir: string; direction: string };
    }[];
    return args?.input;
  };

  it("uploads into the folder the other pane shows", async () => {
    await show();
    drag(row("local", "a.txt"), screen.getByTestId("files-list-remote"));
    expect(screen.getByTestId("files-drag-chip")).toHaveTextContent("a.txt");
    fireEvent.pointerUp(window, { clientX: 50, clientY: 50 });
    await waitFor(() =>
      expect(lastInput()).toMatchObject({
        direction: "upload",
        source: "/work/a.txt",
        target_dir: "/home/me",
      }),
    );
    expect(screen.queryByTestId("files-drag-chip")).not.toBeInTheDocument();
  });

  it("drops onto a folder row, and takes the selection along", async () => {
    await show();
    fireEvent.click(row("local", "a.txt"));
    fireEvent.click(row("local", "b.txt"), { ctrlKey: true });
    drag(row("local", "a.txt"), row("remote", "site"));
    expect(screen.getByTestId("files-drag-chip")).toHaveTextContent("2 items");
    fireEvent.pointerUp(window, { clientX: 50, clientY: 50 });
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(2));
    expect(lastInput().target_dir).toBe("/home/me/site");
  });

  it("downloads the other way", async () => {
    await show();
    drag(row("remote", "conf.txt"), screen.getByTestId("files-list-local"));
    fireEvent.pointerUp(window, { clientX: 50, clientY: 50 });
    await waitFor(() =>
      expect(lastInput()).toMatchObject({
        direction: "download",
        source: "/home/me/conf.txt",
        target_dir: "/work",
      }),
    );
  });

  it("does nothing dropped on its own pane, after Escape, or for a small move", async () => {
    await show();
    drag(row("local", "a.txt"), screen.getByTestId("files-list-local"));
    fireEvent.pointerUp(window, { clientX: 50, clientY: 50 });

    drag(row("local", "a.txt"), screen.getByTestId("files-list-remote"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("files-drag-chip")).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 50, clientY: 50 });

    drag(row("local", "a.txt"), screen.getByTestId("files-list-remote"), { x: 2, y: 2 });
    expect(screen.queryByTestId("files-drag-chip")).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 2, clientY: 2 });

    await act(async () => {});
    expect(calls("sftp_start_transfer")).toEqual([]);
  });
});

describe("a rectangle dragged over the rows", () => {
  withPointerCoordinates();

  // jsdom lays nothing out: rows 24 px high, one under the other, in the order shown,
  // in a list 400 by 300 at the window's corner, as if it held 1000 px of rows.
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    document.elementFromPoint = vi.fn(() => null);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return Number(this.dataset.rovingIndex ?? 0) * 24;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(24);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1000);
  });

  const band = () => screen.getByTestId("files-band-local");
  const press = (on: HTMLElement, y: number, modifiers = {}) =>
    fireEvent.pointerDown(on, { button: 0, clientX: 350, clientY: y, ...modifiers });
  const moveTo = (y: number) => fireEvent.pointerMove(window, { clientX: 350, clientY: y, buttons: 1 });
  const picked = () => useSftpStore.getState().local.selected;

  it("picks the rows it touches, shows itself meanwhile, and is not a click on the last row", async () => {
    await show({ connect: false });
    expect(band()).not.toBeVisible();
    // Rows in order: docs, a.txt, b.txt, link. From the first row's empty part down into the third.
    press(row("local", "docs"), 10);
    moveTo(12);
    expect(picked()).toEqual([]);
    moveTo(60);
    expect(band()).toBeVisible();
    expect(band().style.top).toBe("10px");
    expect(band().style.height).toBe("50px");
    expect(picked()).toEqual(["/work/docs", "/work/a.txt", "/work/b.txt"]);
    // Back up: the rows it left are unpicked.
    moveTo(30);
    expect(picked()).toEqual(["/work/docs", "/work/a.txt"]);

    fireEvent.pointerUp(window, { clientX: 350, clientY: 30 });
    fireEvent.click(row("local", "a.txt"));
    expect(band()).not.toBeVisible();
    expect(picked()).toEqual(["/work/docs", "/work/a.txt"]);
    expect(screen.queryByTestId("files-drag-chip")).not.toBeInTheDocument();
    // The next click is a click again.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
    fireEvent.click(row("local", "link"));
    expect(picked()).toEqual(["/work/link"]);
  });

  it("adds to the selection with Ctrl held, and clears it over no row", async () => {
    await show({ connect: false });
    fireEvent.click(row("local", "link"));
    press(row("local", "docs"), 10, { ctrlKey: true });
    moveTo(40);
    expect(picked()).toEqual(["/work/link", "/work/docs", "/work/a.txt"]);
    fireEvent.pointerUp(window, { clientX: 350, clientY: 40 });

    // Under the last row there is nothing to touch.
    press(screen.getByTestId("files-list-local"), 200);
    moveTo(230);
    expect(picked()).toEqual([]);
    fireEvent.pointerUp(window, { clientX: 350, clientY: 230 });
  });

  it("scrolls the list after a pointer taken past its edge, and reaches further with it", async () => {
    await show({ connect: false });
    const list = screen.getByTestId("files-list-local");
    press(row("local", "docs"), 10);
    moveTo(320);
    expect(list.scrollTop).toBe(20);
    // From 10 down to where the pointer is in the scrolled rows: 320 + 20.
    expect(band().style.height).toBe("330px");
    expect(picked()).toHaveLength(4);
    fireEvent.pointerUp(window, { clientX: 350, clientY: 320 });
  });

  it("stops at the edges of what the list holds, which a browser would otherwise grow to follow it", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
    await show({ connect: false });
    press(row("local", "docs"), 10);
    fireEvent.pointerMove(window, { clientX: 600, clientY: 360, buttons: 1 });
    // From 10 to the list's bottom, 300 (360 past the edge, plus the 60 it scrolled), and
    // from 350 to its right edge.
    expect(band().style.height).toBe("290px");
    expect(band().style.width).toBe("50px");
    fireEvent.pointerMove(window, { clientX: -50, clientY: -40, buttons: 1 });
    expect(band().style.top).toBe("0px");
    expect(band().style.left).toBe("0px");
    fireEvent.pointerUp(window, { clientX: -50, clientY: -40 });
  });

  it("leaves a press on a name to drag the file, and one on the scrollbar to scroll", async () => {
    await show({ connect: false });
    press(nameOf(row("local", "a.txt")), 30);
    moveTo(80);
    expect(band()).not.toBeVisible();
    expect(screen.getByTestId("files-drag-chip")).toHaveTextContent("a.txt");
    fireEvent.pointerUp(window, { clientX: 350, clientY: 80 });

    fireEvent.pointerDown(screen.getByTestId("files-list-local"), { button: 0, clientX: 405, clientY: 10 });
    moveTo(80);
    expect(band()).not.toBeVisible();
    expect(picked()).toEqual([]);
    fireEvent.pointerUp(window, { clientX: 405, clientY: 80 });
  });
});

describe("a path being typed", () => {
  const field = () => screen.getByTestId("files-path-local") as HTMLInputElement;
  const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

  it("is completed with the first folder that starts that way, the added part selected", async () => {
    answer({ sftp_list: (input) => listing(input.path as string, /^\/work\/?$/.test(input.path as string) ? LOCAL : []) });
    await show({ connect: false });
    act(() => field().focus());
    type("/work/");
    type("/work/d");
    await waitFor(() => expect(field().value).toBe("/work/docs/"));
    expect([field().selectionStart, field().selectionEnd]).toEqual([7, 11]);
    // Files are not offered, and one listing serves every letter of the name.
    expect(calls("sftp_list").filter((c) => (c as { path: string }).path === "/work/")).toHaveLength(1);

    // Backspace removes what was added, and it does not come back.
    type("/work/d");
    await act(async () => {});
    expect(field().value).toBe("/work/d");
    // Typing on asks again; Enter opens what the field shows.
    type("/work/do");
    await waitFor(() => expect(field().value).toBe("/work/docs/"));
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() =>
      expect(calls("sftp_list")).toContainEqual({ target: { side: "local" }, path: "/work/docs/" }),
    );
  });

  it("does not select a completion that a key typed meanwhile already went past", async () => {
    let list: () => void = () => {};
    answer({
      // The folder shown comes at once; the one a name is typed in waits for `list`.
      sftp_list: (input) =>
        input.path === "/work/"
          ? new Promise((resolve) => {
              list = () => resolve(listing("/work/", LOCAL));
            })
          : listing(input.path as string, input.path === "/work" ? LOCAL : []),
    });
    await show({ connect: false });
    act(() => field().focus());
    type("/work/docs");
    // The listing comes back and the completion is on its way to the screen when
    // the user types the slash it would add: the next key must not replace that slash.
    list();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    type("/work/docs/");
    expect(field().value).toBe("/work/docs/");
    expect([field().selectionStart, field().selectionEnd]).toEqual([11, 11]);
  });

  it("deletes on the first Backspace after a completion was kept", async () => {
    answer({ sftp_list: (input) => listing(input.path as string, /^\/work\/?$/.test(input.path as string) ? LOCAL : []) });
    await show({ connect: false });
    act(() => field().focus());
    type("/work/d");
    await waitFor(() => expect(field().value).toBe("/work/docs/"));
    // End keeps it, which changes nothing; Backspace then removes the slash.
    fireEvent.input(field(), { target: { value: "/work/docs" }, inputType: "deleteContentBackward" });
    await act(async () => {});
    expect(field().value).toBe("/work/docs");
  });

  it("lists a folder again once the field is come back to", async () => {
    let names = LOCAL;
    answer({ sftp_list: (input) => listing(input.path as string, /^\/work\/?$/.test(input.path as string) ? names : []) });
    await show({ connect: false });
    act(() => field().focus());
    type("/work/d");
    await waitFor(() => expect(field().value).toBe("/work/docs/"));
    // A folder made meanwhile, or the same path on another server.
    names = [...LOCAL, entry("/work", "data", { kind: "dir", size: null, mode: 0o755 })];
    act(() => field().blur());
    act(() => field().focus());
    type("/work/");
    type("/work/da");
    await waitFor(() => expect(field().value).toBe("/work/data/"));
  });

  it("is left as typed when no folder starts that way, or the folder cannot be listed", async () => {
    await show({ connect: false });
    act(() => field().focus());
    type("/work/a");
    await act(async () => {});
    expect(field().value).toBe("/work/a");

    answer({
      sftp_list: () => {
        throw "Permission denied";
      },
    });
    type("/root/x");
    await act(async () => {});
    expect(field().value).toBe("/root/x");
    expect(screen.queryByTestId("files-error-local")).not.toBeInTheDocument();
  });
});

describe("a drag cancelled with Escape", () => {
  withPointerCoordinates();

  it("does not select the row the release lands on", async () => {
    await show();
    fireEvent.click(row("local", "b.txt"));
    fireEvent.pointerDown(nameOf(row("local", "a.txt")), { button: 0, clientX: 0, clientY: 0 });
    document.elementFromPoint = vi.fn(() => screen.getByTestId("files-list-remote"));
    fireEvent.pointerMove(window, { clientX: 50, clientY: 50, buttons: 1 });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("files-drag-chip")).not.toBeInTheDocument();

    // The button stays down for a while after Escape.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
    fireEvent.pointerUp(window, { clientX: 0, clientY: 0 });
    fireEvent.click(row("local", "a.txt"));

    expect(row("local", "a.txt")).not.toHaveAttribute("aria-current");
    expect(row("local", "b.txt")).toHaveAttribute("aria-current", "true");
  });
});

describe("files dropped from the desktop", () => {
  const drop = (paths: string[]) =>
    act(() =>
      dropListeners[0]({ payload: { type: "drop", paths, position: { x: 100, y: 100 } } }),
    );

  it("upload when dropped on the server's pane", async () => {
    await show();
    await waitFor(() => expect(dropListeners).toHaveLength(1));
    document.elementFromPoint = vi.fn(() => screen.getByTestId("files-list-remote"));
    drop(["/desktop/x.bin"]);
    await waitFor(() => expect(calls("sftp_start_transfer")).toHaveLength(1));
    const [args] = calls("sftp_start_transfer") as {
      input: { source: string; target_dir: string; direction: string };
    }[];
    expect(args.input).toMatchObject({
      direction: "upload",
      source: "/desktop/x.bin",
      target_dir: "/home/me",
    });
  });

  it("do nothing on this computer's pane", async () => {
    await show();
    await waitFor(() => expect(dropListeners).toHaveLength(1));
    document.elementFromPoint = vi.fn(() => screen.getByTestId("files-list-local"));
    drop(["/desktop/x.bin"]);
    await act(async () => {});
    expect(calls("sftp_start_transfer")).toEqual([]);
  });

  it("stop being listened for when the view goes", async () => {
    const { unmount } = await show();
    await waitFor(() => expect(dropListeners).toHaveLength(1));
    unmount();
    expect(unlisten).toHaveBeenCalled();
  });
});

describe("editing in place", () => {
  const session = {
    edit_id: "e1",
    name: "conf.txt",
    remote_path: "/home/me/conf.txt",
    temp_path: "/cache/e1/conf.txt",
    size: 5,
  };

  /** `uploadable`: wait for Upload to be on, as the copy reads modified by default. */
  async function editing(overrides = {}, { uploadable = true } = {}) {
    answer({
      sftp_edit_open: () => session,
      sftp_edit_read: () => "hello\n",
      sftp_edit_status: () => ({ modified: true, missing: false }),
      ...overrides,
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-edit"));
    const panel = await screen.findByTestId("files-edit-panel");
    if (uploadable) await waitFor(() => expect(screen.getByTestId("files-edit-save")).toBeEnabled());
    return panel;
  }

  it.each(["rename", "filter"])("keeps the panel when Escape cancels a %s field beside it", async (where) => {
    // Nothing changed: without the fix, the Escape would close the edit outright.
    await editing({ sftp_edit_status: () => ({ modified: false, missing: false }) }, { uploadable: false });
    let field: HTMLElement;
    if (where === "rename") {
      fireEvent.click(row("remote", "conf.txt"));
      fireEvent.click(screen.getByTestId("files-rename-remote"));
      field = await screen.findByTestId("files-rename-input");
    } else {
      field = screen.getByTestId("files-filter-remote");
      fireEvent.change(field, { target: { value: "c" } });
    }
    act(() => field.focus());
    fireEvent.keyDown(field, { key: "Escape" });
    // The field handled it...
    if (where === "rename") await waitFor(() => expect(screen.queryByTestId("files-rename-input")).toBeNull());
    else expect(field).toHaveValue("");
    // ...and the edit stays open.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("files-edit-panel")).toBeInTheDocument();
    expect(calls("sftp_edit_close")).toEqual([]);
  });

  it("still closes on Escape from inside the panel", async () => {
    await editing({ sftp_edit_status: () => ({ modified: false, missing: false }) }, { uploadable: false });
    const text = await screen.findByTestId("files-edit-text");
    act(() => text.focus());
    fireEvent.keyDown(text, { key: "Escape" });
    await waitFor(() => expect(calls("sftp_edit_close")).toHaveLength(1));
  });

  it("shows the text in the panel, and hands it to the user's editor only when asked", async () => {
    const panel = await editing();
    expect(panel).toHaveAttribute("data-temp-path", "/cache/e1/conf.txt");
    expect(await screen.findByTestId("files-edit-text")).toHaveValue("hello\n");
    expect(calls("sftp_edit_launch")).toEqual([]);

    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_launch")).toEqual([{ editId: "e1" }]));
    // Nothing typed, so nothing written; the panel turns to the editor's copy.
    expect(calls("sftp_edit_write")).toEqual([]);
    expect(screen.queryByTestId("files-edit-text")).not.toBeInTheDocument();
    expect(panel).toHaveTextContent("/cache/e1/conf.txt");
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_launch")).toHaveLength(2));
  });

  it("uploads what was typed, with the file's own line ends, and asks before dropping it", async () => {
    await editing({
      sftp_edit_read: () => "one\r\ntwo\r\n",
      sftp_edit_status: () => ({ modified: false, missing: false }),
      sftp_edit_save: () => ({ outcome: "saved", size: 10 }),
    }, { uploadable: false });
    const text = await screen.findByTestId("files-edit-text");
    expect(text).toHaveValue("one\ntwo\n");
    expect(screen.getByTestId("files-edit-save")).toBeDisabled();

    fireEvent.change(text, { target: { value: "one\nthree\n" } });
    expect(screen.getByTestId("files-edit-status")).toHaveTextContent("Changed here, not uploaded yet.");
    // Typed, not uploaded: the window asks before it closes, and so does the panel.
    expect(editUnsaved(useSftpStore.getState().edit!)).toBe(true);
    fireEvent.click(screen.getByTestId("files-edit-close"));
    await screen.findByTestId("files-edit-discard");
    expect(calls("sftp_edit_close")).toEqual([]);
    fireEvent.click(screen.getByTestId("files-edit-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("files-edit-discard")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("files-edit-save"));
    await waitFor(() =>
      expect(screen.getByTestId("files-edit-status")).toHaveTextContent("Uploaded"),
    );
    expect(calls("sftp_edit_write")).toEqual([{ editId: "e1", text: "one\r\nthree\r\n" }]);
    expect(calls("sftp_edit_save")).toEqual([{ editId: "e1", force: false, sessionId: "s1" }]);
    const order = invokeMock.mock.calls.map(([command]) => command);
    expect(order.indexOf("sftp_edit_write")).toBeLessThan(order.indexOf("sftp_edit_save"));
    expect(screen.getByTestId("files-edit-save")).toBeDisabled();
    expect(editUnsaved(useSftpStore.getState().edit!)).toBe(false);
  });

  it("hands what was typed to the user's editor", async () => {
    await editing();
    fireEvent.change(await screen.findByTestId("files-edit-text"), { target: { value: "typed\n" } });
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_launch")).toHaveLength(1));
    expect(calls("sftp_edit_write")).toEqual([{ editId: "e1", text: "typed\n" }]);
  });

  it("keeps what was typed when the copy cannot be written, and says why", async () => {
    await editing({
      sftp_edit_write: () => {
        throw "Could not write the copy: disk full";
      },
    });
    const text = await screen.findByTestId("files-edit-text");
    fireEvent.change(text, { target: { value: "typed\n" } });
    fireEvent.click(screen.getByTestId("files-edit-save"));
    expect(await screen.findByTestId("files-edit-error")).toHaveTextContent("disk full");
    expect(calls("sftp_edit_save")).toEqual([]);
    expect(text).toHaveValue("typed\n");
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_write")).toHaveLength(2));
    expect(calls("sftp_edit_launch")).toEqual([]);
  });

  it("refuses in the panel what the backend would, before Upload", async () => {
    await editing();
    const text = await screen.findByTestId("files-edit-text");
    fireEvent.change(text, { target: { value: "x".repeat(1024 * 1024 + 1) } });
    expect(screen.getByTestId("files-edit-text-error")).toHaveTextContent("shorten it to upload it");
    expect(text).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("files-edit-save")).toBeDisabled();
    fireEvent.change(text, { target: { value: "x".repeat(1024 * 1024) } });
    expect(screen.queryByTestId("files-edit-text-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("files-edit-save")).toBeEnabled();
  });

  it("counts the CR a CRLF file gets back on each line against the limit", async () => {
    await editing({ sftp_edit_read: () => "a\r\n" });
    const text = await screen.findByTestId("files-edit-text");
    // 1 MiB with its newlines as LF, over it once each becomes CRLF.
    const lines = "x\n".repeat(512 * 1024);
    fireEvent.change(text, { target: { value: lines } });
    expect(screen.getByTestId("files-edit-text-error")).toBeInTheDocument();
    fireEvent.change(text, { target: { value: lines.slice(0, 2 * 1024 * 1024 / 3) } });
    expect(screen.queryByTestId("files-edit-text-error")).not.toBeInTheDocument();
  });

  it("hands the editor what was typed during the write too", async () => {
    let release!: () => void;
    let first = true;
    await editing({
      sftp_edit_write: () => {
        if (!first) return undefined;
        first = false;
        return new Promise<void>((resolve) => (release = resolve));
      },
    });
    fireEvent.change(await screen.findByTestId("files-edit-text"), { target: { value: "two\n" } });
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_write")).toHaveLength(1));
    act(() => useSftpStore.getState().setEditDraft("two three\n"));
    // Neither a second hand-over nor an upload while it writes.
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    fireEvent.click(screen.getByTestId("files-edit-save"));
    await act(async () => release());
    await waitFor(() => expect(calls("sftp_edit_launch")).toHaveLength(1));
    expect(calls("sftp_edit_write")).toEqual([
      { editId: "e1", text: "two\n" },
      { editId: "e1", text: "two three\n" },
    ]);
    expect(calls("sftp_edit_save")).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls("sftp_edit_launch")).toHaveLength(1);
  });

  it.each([
    ["not text", () => {
      throw "It is not plain text (UTF-8): open it in your editor.";
    }, "not plain text"],
    ["mixed line ends", () => "one\r\ntwo\n", "a lone CR, or CRLF mixed with LF"],
    ["a lone CR", () => "one\rtwo", "a lone CR, or CRLF mixed with LF"],
  ])("offers only the user's editor for %s", async (_what, read, why) => {
    await editing({ sftp_edit_read: read });
    expect(await screen.findByTestId("files-edit-text-refused")).toHaveTextContent(why);
    expect(screen.queryByTestId("files-edit-text")).not.toBeInTheDocument();
    expect(screen.getByTestId("files-edit-panel")).toHaveTextContent("/cache/e1/conf.txt");
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    await waitFor(() => expect(calls("sftp_edit_launch")).toHaveLength(1));
  });

  it("names the server the file is on, also once the view shows another", async () => {
    useConnectionsStore.setState({
      connections: [
        ...connections,
        { id: "c2", name: "db", host: "db", port: 22, type: "direct", credential_id: "k" },
      ],
    });
    const panel = await editing();
    expect(panel).toHaveTextContent("/home/me/conf.txt on web");
    await act(() => useSftpStore.getState().connect("c2"));
    expect(screen.getByTestId("files-edit-panel")).toHaveTextContent("/home/me/conf.txt on web");
  });

  it("uploads nothing until asked", async () => {
    await editing();
    expect(calls("sftp_edit_save")).toEqual([]);
    expect(screen.getByTestId("files-edit-status")).toHaveTextContent("not uploaded yet");
  });

  it("shows why no editor opened, and stays usable", async () => {
    await editing({
      sftp_edit_launch: () => {
        throw "No editor found; the copy is at /cache/e1/conf.txt";
      },
    });
    fireEvent.click(screen.getByTestId("files-edit-open-editor"));
    expect(await screen.findByTestId("files-edit-launch-error")).toHaveTextContent(
      "/cache/e1/conf.txt",
    );
    expect(screen.getByTestId("files-edit-save")).toBeEnabled();
  });

  it("asks before overwriting a change on the server", async () => {
    await editing({
      sftp_edit_save: ({ force }: { force: boolean }) =>
        force
          ? { outcome: "saved", size: 9 }
          : { outcome: "remote_changed", deleted: false, size: 7, modified: 200 },
    });
    fireEvent.click(screen.getByTestId("files-edit-save"));
    const conflict = await screen.findByTestId("files-edit-conflict");
    expect(conflict).toHaveTextContent("changed after you opened it");
    expect(screen.getByTestId("files-edit-conflict-cancel")).toHaveFocus();

    fireEvent.click(screen.getByTestId("files-edit-conflict-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("files-edit-conflict")).not.toBeInTheDocument(),
    );
    expect(calls("sftp_edit_save")).toEqual([{ editId: "e1", force: false, sessionId: "s1" }]);

    fireEvent.click(screen.getByTestId("files-edit-save"));
    fireEvent.click(await screen.findByTestId("files-edit-conflict-confirm"));
    await waitFor(() =>
      expect(calls("sftp_edit_save")).toContainEqual({ editId: "e1", force: true, sessionId: "s1" }),
    );
  });

  it("says when the file was deleted on the server", async () => {
    await editing({
      sftp_edit_save: () => ({ outcome: "remote_changed", deleted: true, size: null, modified: null }),
    });
    fireEvent.click(screen.getByTestId("files-edit-save"));
    expect(await screen.findByTestId("files-edit-conflict")).toHaveTextContent(
      "deleted on the server",
    );
  });

  it("asks before dropping changes that were not uploaded", async () => {
    await editing();
    fireEvent.click(screen.getByTestId("files-edit-close"));
    await screen.findByTestId("files-edit-discard");
    expect(calls("sftp_edit_close")).toEqual([]);
    fireEvent.click(screen.getByTestId("files-edit-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("files-edit-discard")).not.toBeInTheDocument());
    expect(screen.getByTestId("files-edit-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("files-edit-close"));
    fireEvent.click(await screen.findByTestId("files-edit-discard-confirm"));
    await waitFor(() => expect(calls("sftp_edit_close")).toEqual([{ editId: "e1" }]));
    await waitFor(() => expect(screen.queryByTestId("files-edit-panel")).not.toBeInTheDocument());
  });

  it("asks about a change the last poll has not seen yet", async () => {
    let modified = false;
    answer({
      sftp_edit_open: () => session,
      sftp_edit_status: () => ({ modified, missing: false }),
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-edit"));
    const close = await screen.findByTestId("files-edit-close");
    await waitFor(() => expect(calls("sftp_edit_status").length).toBeGreaterThan(0));
    expect(screen.getByTestId("files-edit-save")).toBeDisabled();

    modified = true;
    fireEvent.click(close);
    await screen.findByTestId("files-edit-discard");
    expect(calls("sftp_edit_close")).toEqual([]);
  });

  it("closes straight away with nothing to lose", async () => {
    answer({
      sftp_edit_open: () => session,
      sftp_edit_status: () => ({ modified: false, missing: false }),
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-edit"));
    fireEvent.click(await screen.findByTestId("files-edit-close"));
    await waitFor(() => expect(calls("sftp_edit_close")).toEqual([{ editId: "e1" }]));
    expect(screen.queryByTestId("files-edit-discard")).not.toBeInTheDocument();
  });

  it("says when the temporary copy is gone", async () => {
    answer({
      sftp_edit_open: () => session,
      sftp_edit_status: () => ({ modified: false, missing: true }),
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-edit"));
    await waitFor(() =>
      expect(screen.getByTestId("files-edit-status")).toHaveTextContent("temporary copy is gone"),
    );
    expect(screen.getByTestId("files-edit-save")).toBeDisabled();
  });

  it("shows a copy that could not be made", async () => {
    answer({
      sftp_edit_open: () => {
        throw "The file is too large to edit here";
      },
    });
    await show();
    fireEvent.click(row("remote", "conf.txt"));
    fireEvent.click(screen.getByTestId("files-edit"));
    expect(await screen.findByTestId("files-edit-open-error")).toHaveTextContent("too large");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("files-edit-open-error")).not.toBeInTheDocument();
  });
});

describe("a server's files alone", () => {
  const pickNext = async (result: string | string[] | null) => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockResolvedValueOnce(result as never);
  };
  const menuOf = async (name: string) => {
    fireEvent.contextMenu(row("remote", name));
    return within(await screen.findByRole("menu"));
  };
  const transfers = () =>
    calls("sftp_start_transfer").map(({ input }: { input: Record<string, unknown> }) => ({
      direction: input.direction,
      source: input.source,
      target_dir: input.target_dir,
    }));

  beforeEach(() => {
    useViewStore.setState({ view: "connections" });
  });

  it("shows only the server's pane when opened for a connection, until Local is asked for", async () => {
    act(() => browseFiles(connections[0]));
    expect(useViewStore.getState().view).toBe("files");
    renderInPanel(<FilesView />);
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"),
    );
    expect(screen.queryByTestId("files-pane-local")).toBeNull();
    // Shown from the Remote pane's own header, hidden from the Local pane's: no header button.
    expect(within(screen.getByTestId("files-pane-remote")).getByTestId("files-show-local")).toHaveAccessibleName(
      "Show the Local pane",
    );
    expect(screen.getByTestId("files-show-local")).toHaveTextContent("Local");
    expect(screen.queryByTestId("files-hide-local")).toBeNull();
    fireEvent.click(screen.getByTestId("files-show-local"));
    expect(screen.getByTestId("files-pane-local")).toBeInTheDocument();
    expect(screen.queryByTestId("files-show-local")).toBeNull();
    fireEvent.click(within(screen.getByTestId("files-pane-local")).getByTestId("files-hide-local"));
    expect(screen.queryByTestId("files-pane-local")).toBeNull();
    expect(screen.queryByTestId("files-split-separator")).toBeNull();
    // Leaving the view ends it: the sidebar opens both panes.
    act(() => useViewStore.getState().setView("connections"));
    expect(useSftpStore.getState().remoteOnly).toBe(false);
  });

  it("keeps the Remote pane and the keyboard's place when Local is shown or hidden", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() =>
      expect(screen.getByTestId("files-pane-remote")).toHaveAttribute("data-path", "/home/me"),
    );
    const remote = screen.getByTestId("files-pane-remote");
    const show = screen.getByTestId("files-show-local");
    act(() => show.focus());
    fireEvent.click(show);
    // Not remounted: its scroll, its focused row and an open field stay.
    expect(screen.getByTestId("files-pane-remote")).toBe(remote);
    expect(screen.getByTestId("files-hide-local")).toHaveFocus();
    fireEvent.click(screen.getByTestId("files-hide-local"));
    expect(screen.getByTestId("files-pane-remote")).toBe(remote);
    expect(screen.getByTestId("files-show-local")).toHaveFocus();
  });

  it("puts the panes back half and half on a double-click of the divider, or Enter on it", async () => {
    useSftpStore.setState({ paneSplit: 30 });
    renderInPanel(<FilesView />);
    const divider = await screen.findByTestId("files-split-separator");
    fireEvent.doubleClick(divider);
    expect(useSftpStore.getState().paneSplit).toBe(50);
    // And from the keyboard.
    act(() => useSftpStore.setState({ paneSplit: 30 }));
    fireEvent.keyDown(divider, { key: "Enter" });
    expect(useSftpStore.getState().paneSplit).toBe(50);
  });

  it("puts a named divider between the panes, which starts them half and half", async () => {
    // Moving it needs real sizes, which jsdom has not: E2E 17 drags it.
    renderInPanel(<FilesView />);
    const divider = await screen.findByTestId("files-split-separator");
    expect(divider).toHaveAttribute("role", "separator");
    expect(divider).toHaveAccessibleName("Width of the Local and Remote panes");
    expect(useSftpStore.getState().paneSplit).toBe(50);
  });

  it("leaves both panes for the sidebar when an unsaved form keeps the user where they were", async () => {
    useViewStore.setState({ leaveGuards: [() => {}] });
    try {
      act(() => browseFiles(connections[0]));
      expect(useViewStore.getState().view).toBe("connections");
      expect(useSftpStore.getState().remoteOnly).toBe(false);
    } finally {
      useViewStore.setState({ leaveGuards: [] });
    }
  });

  it("downloads to a folder picked on this computer, and nothing when the pick is cancelled", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() => expect(row("remote", "conf.txt")).toBeInTheDocument());
    await pickNext(null);
    fireEvent.click((await menuOf("conf.txt")).getByRole("menuitem", { name: "Download to…" }));
    await act(async () => {});
    expect(transfers()).toEqual([]);
    await pickNext("/picked");
    fireEvent.click((await menuOf("conf.txt")).getByRole("menuitem", { name: "Download to…" }));
    await waitFor(() =>
      expect(transfers()).toEqual([
        { direction: "download", source: "/home/me/conf.txt", target_dir: "/picked" },
      ]),
    );
  });

  it("uploads files or a folder picked on this computer into a server folder", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() => expect(row("remote", "site")).toBeInTheDocument());
    expect((await menuOf("conf.txt")).queryByRole("menuitem", { name: "Upload files here…" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await pickNext(["/a.txt", "/b.txt"]);
    fireEvent.click((await menuOf("site")).getByRole("menuitem", { name: "Upload files here…" }));
    await waitFor(() => expect(transfers()).toHaveLength(2));
    expect(transfers()[1]).toEqual({ direction: "upload", source: "/b.txt", target_dir: "/home/me/site" });
    await pickNext("/project");
    fireEvent.click(screen.getByTestId("files-upload-here"));
    await waitFor(() => expect(transfers()).toHaveLength(3));
    expect(transfers()[2]).toEqual({ direction: "upload", source: "/project", target_dir: "/home/me" });
  });

  it("names the upload buttons as the folder's menu does", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() => expect(row("remote", "site")).toBeInTheDocument());
    expect(screen.getByTestId("files-upload-here")).toHaveAccessibleName("Upload files…");
    expect(screen.getByTestId("files-upload-folder-here")).toHaveAccessibleName("Upload a folder…");
    fireEvent.contextMenu(screen.getByTestId("files-list-remote"));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Upload files…" })).toBeInTheDocument();
    expect(menu.getByRole("menuitem", { name: "Upload a folder…" })).toBeInTheDocument();
  });

  it("uploads a folder into the folder shown, asking for a folder", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() => expect(row("remote", "site")).toBeInTheDocument());
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockResolvedValueOnce("/project" as never);
    fireEvent.click(screen.getByTestId("files-upload-folder-here"));
    await waitFor(() =>
      expect(transfers()).toEqual([{ direction: "upload", source: "/project", target_dir: "/home/me" }]),
    );
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ directory: true, multiple: false }));
  });

  it("sends nothing when another server is opened while the picker is up", async () => {
    act(() => browseFiles(connections[0]));
    renderInPanel(<FilesView />);
    await waitFor(() => expect(row("remote", "conf.txt")).toBeInTheDocument());
    let answer: (value: string) => void = () => {};
    const { open } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(open).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve as (value: string) => void)) as never,
    );
    fireEvent.click((await menuOf("conf.txt")).getByRole("menuitem", { name: "Download to…" }));
    await waitFor(() => expect(open).toHaveBeenCalled());
    act(() => useSftpStore.setState({ connectionId: "another" }));
    await act(async () => answer("/picked"));
    expect(transfers()).toEqual([]);
  });

  it("keeps the two-pane copy when both panes show", async () => {
    await show();
    fireEvent.contextMenu(row("remote", "site"));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Upload files here…" })).toBeNull();
    expect(screen.queryByTestId("files-upload-here")).toBeNull();
    expect(screen.queryByTestId("files-upload-folder-here")).toBeNull();
  });
});
