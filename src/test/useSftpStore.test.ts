import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@/lib/tauri";
import { browseFiles, useSftpStore, type FileDialog } from "@/store/useSftpStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection, FileEntry, FileListing, OnConflict, TransferEvent, TransferInput } from "@/types";
import { otherError, rejection } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const file = (path: string, patch: Partial<FileEntry> = {}): FileEntry => ({
  name: path.split("/").pop() ?? path,
  path,
  kind: "file",
  target_is_dir: false,
  size: 5,
  modified: 100,
  mode: 0o644,
  ...patch,
});

const listing = (path: string, entries: FileEntry[] = []): FileListing => ({
  path,
  parent: path === "/" ? null : "/",
  entries,
  omitted: 0,
  truncated: false,
});

type Handler = (args: Record<string, unknown>) => unknown;

/** Answer backend calls by command name; an unlisted one resolves to nothing. */
function backend(handlers: Record<string, Handler> = {}) {
  invokeMock.mockImplementation(async (command: string, args?: unknown) =>
    handlers[command]?.((args ?? {}) as Record<string, unknown>),
  );
}

const calls = (command: string) =>
  invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args as never);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const initialState = useSftpStore.getState();

beforeEach(() => {
  invokeMock.mockReset();
  useSftpStore.setState(initialState, true);
});

async function connected() {
  backend({
    sftp_connect: () => ({ session_id: "s1", start_path: "/home/me", label: "me@host" }),
    sftp_list: ({ path }) => listing(path as string),
  });
  await useSftpStore.getState().connect("c1");
}

describe("connecting", () => {
  it("opens a session and lists where it starts", async () => {
    await connected();
    const state = useSftpStore.getState();
    expect(state.sessionId).toBe("s1");
    expect(state.label).toBe("me@host");
    expect(state.connecting).toBe(false);
    expect(state.remote.path).toBe("/home/me");
    expect(calls("sftp_list")).toEqual([{ target: { side: "remote", session_id: "s1" }, path: "/home/me" }]);
  });

  it("reports a failure without pretending to be connected", async () => {
    backend({
      sftp_connect: () => {
        throw "Authentication failed";
      },
    });
    await useSftpStore.getState().connect("c1");
    const state = useSftpStore.getState();
    expect(state.connectError?.message).toBe("Authentication failed");
    expect(state.sessionId).toBeNull();
    expect(state.connecting).toBe(false);
  });

  it("closes the session a superseded connect opens", async () => {
    let answerFirst: (value: unknown) => void = () => {};
    let sessions = 0;
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "sftp_connect") {
        sessions += 1;
        if (sessions === 1) return new Promise((resolve) => (answerFirst = resolve)) as never;
        return { session_id: "s2", start_path: "/two", label: "two" } as never;
      }
      if (command === "sftp_list") return listing((args as { path: string }).path) as never;
      return undefined as never;
    });
    const first = useSftpStore.getState().connect("c1");
    await useSftpStore.getState().connect("c2");
    answerFirst({ session_id: "s1", start_path: "/one", label: "one" });
    await first;
    const state = useSftpStore.getState();
    expect(state.connectionId).toBe("c2");
    expect(state.sessionId).toBe("s2");
    expect(state.remote.path).toBe("/two");
    expect(calls("sftp_disconnect")).toEqual([{ sessionId: "s1" }]);
  });

  it("closes the previous session when moving to another connection", async () => {
    await connected();
    await useSftpStore.getState().connect("c2");
    expect(calls("sftp_disconnect")).toEqual([{ sessionId: "s1" }]);
  });

  it("disconnecting closes the session and empties the pane", async () => {
    await connected();
    useSftpStore.getState().disconnect();
    const state = useSftpStore.getState();
    expect(calls("sftp_disconnect")).toEqual([{ sessionId: "s1" }]);
    expect(state.sessionId).toBeNull();
    expect(state.connectionId).toBeNull();
    expect(state.remote.path).toBe("");
  });

  it("trusts the fingerprint shown and connects again", async () => {
    await connected();
    await useSftpStore.getState().trustHostKey("h", 2222, "SHA256:new");
    expect(calls("ssh_trust_host_key")).toEqual([{ host: "h", port: 2222, fingerprint: "SHA256:new" }]);
    expect(calls("sftp_connect")).toHaveLength(2);
  });

  it("does not connect again if the key could not be trusted", async () => {
    await connected();
    backend({
      ssh_trust_host_key: () => {
        throw "not a fingerprint";
      },
    });
    await useSftpStore.getState().trustHostKey("h", 22, "SHA256:new");
    expect(useSftpStore.getState().connectError?.message).toBe("not a fingerprint");
    expect(calls("sftp_connect")).toHaveLength(1);
  });

  it("the row action opens the Files view and connects once", async () => {
    await connected();
    const connection = { id: "c1", name: "web" } as Connection;
    browseFiles(connection);
    expect(useViewStore.getState().view).toBe("files");
    expect(calls("sftp_connect")).toHaveLength(1);

    browseFiles({ id: "c2", name: "db" } as Connection);
    expect(calls("sftp_connect")).toHaveLength(2);
    await flush();
  });

  it("shows none of the last server's rows while opening another at a folder, even one that does not open", async () => {
    await connected();
    backend({
      sftp_connect: () => ({ session_id: "s2", start_path: "/root", label: "root@db" }),
      sftp_list: () => {
        throw "permission denied";
      },
    });
    browseFiles({ id: "c2", name: "db" } as Connection, "/root/secret");
    expect(useSftpStore.getState().remote.entries).toEqual([]);
    await flush();
    const { connectionId, remote } = useSftpStore.getState();
    expect(connectionId).toBe("c2");
    expect(remote.path).not.toBe("/home/me");
    expect(remote.entries).toEqual([]);
  });

  it("does not log in again while the same server is still connecting", async () => {
    backend({ sftp_connect: () => new Promise(() => {}) });
    void useSftpStore.getState().connect("c1");
    browseFiles({ id: "c1", name: "web" } as Connection, "/var/log");
    expect(calls("sftp_connect")).toHaveLength(1);
  });

  it("opens at the folder a shell reported: in the session already open, or a new one", async () => {
    await connected();
    browseFiles({ id: "c1", name: "web" } as Connection, "/var/log");
    await flush();
    expect(calls("sftp_connect")).toHaveLength(1);
    expect(useSftpStore.getState().remote.path).toBe("/var/log");

    browseFiles({ id: "c2", name: "db" } as Connection, "/srv");
    await flush();
    expect(calls("sftp_connect")).toHaveLength(2);
    expect(useSftpStore.getState().remote.path).toBe("/srv");
  });
});

describe("listing", () => {
  it("drops an answer about a folder the user has left", async () => {
    let answerSlow: (value: unknown) => void = () => {};
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      const { path } = args as { path: string };
      if (command === "sftp_list" && path === "/slow") {
        return new Promise((resolve) => (answerSlow = resolve)) as never;
      }
      return listing(path) as never;
    });
    const slow = useSftpStore.getState().navigate("local", "/slow");
    await useSftpStore.getState().navigate("local", "/fast");
    answerSlow(listing("/slow"));
    await slow;
    expect(useSftpStore.getState().local.path).toBe("/fast");
    expect(useSftpStore.getState().local.loading).toBe(false);
  });

  it("uses no session for the local pane", async () => {
    backend({ sftp_list: ({ path }) => listing(path as string) });
    await useSftpStore.getState().navigate("local", "/tmp");
    expect(calls("sftp_list")).toEqual([{ target: { side: "local" }, path: "/tmp" }]);
  });

  it("does not ask the backend about a remote pane with no session", async () => {
    backend();
    await useSftpStore.getState().navigate("remote", "/x");
    expect(calls("sftp_list")).toEqual([]);
  });

  it("keeps the previous rows and shows why a load failed", async () => {
    backend({ sftp_list: ({ path }) => listing(path as string, [file("/a/f")]) });
    await useSftpStore.getState().navigate("local", "/a");
    backend({
      sftp_list: () => {
        throw "Permission denied";
      },
    });
    await useSftpStore.getState().navigate("local", "/secret");
    const { local } = useSftpStore.getState();
    expect(local.error).toBe("Permission denied");
    expect(local.path).toBe("/a");
    expect(local.entries).toHaveLength(1);
  });

  it("reconnects to the same folder when the session is lost", async () => {
    await connected();
    let lost = true;
    backend({
      sftp_connect: () => ({ session_id: "s2", start_path: "/home/me", label: "me@host" }),
      sftp_list: ({ path }) => {
        if (lost) {
          lost = false;
          throw rejection("The connection was lost", "sftp_session_lost");
        }
        return listing(path as string);
      },
    });
    await useSftpStore.getState().refresh("remote");
    await flush();
    const state = useSftpStore.getState();
    expect(state.sessionId).toBe("s2");
    expect(state.remote.path).toBe("/home/me");
    expect(state.remote.error).toBeNull();
  });

  it("stops reconnecting when the new session is lost as well, until asked again", async () => {
    await connected();
    backend({
      sftp_connect: () => ({ session_id: "s2", start_path: "/home/me", label: "me@host" }),
      sftp_list: () => {
        throw rejection("The connection was lost", "sftp_session_lost");
      },
    });
    invokeMock.mockClear();
    await useSftpStore.getState().refresh("remote");
    await flush();
    await flush();
    expect(calls("sftp_connect")).toHaveLength(1);
    expect(useSftpStore.getState().remote.error).toBe("The connection was lost");

    await useSftpStore.getState().refresh("remote");
    await flush();
    await flush();
    expect(calls("sftp_connect")).toHaveLength(2);
  });

  it("keeps the selection on a refresh, without what has gone", async () => {
    backend({ sftp_list: () => listing("/a", [file("/a/1"), file("/a/2")]) });
    await useSftpStore.getState().navigate("local", "/a");
    useSftpStore.getState().select("local", "/a/1", "replace");
    useSftpStore.getState().select("local", "/a/2", "toggle");
    backend({ sftp_list: () => listing("/a", [file("/a/2")]) });
    await useSftpStore.getState().refresh("local");
    expect(useSftpStore.getState().local.selected).toEqual(["/a/2"]);
  });

  it("clears the selection when moving to another folder", async () => {
    backend({ sftp_list: () => listing("/a", [file("/a/1")]) });
    await useSftpStore.getState().navigate("local", "/a");
    useSftpStore.getState().select("local", "/a/1", "replace");
    backend({ sftp_list: () => listing("/b", [file("/a/1")]) });
    await useSftpStore.getState().navigate("local", "/b");
    expect(useSftpStore.getState().local.selected).toEqual([]);
  });
});

describe("selecting", () => {
  beforeEach(async () => {
    backend({
      sftp_list: () => listing("/a", [file("/a/1"), file("/a/2"), file("/a/3"), file("/a/4")]),
    });
    await useSftpStore.getState().navigate("local", "/a");
  });
  const selected = () => useSftpStore.getState().local.selected;

  it("replaces, toggles and extends", () => {
    const { select } = useSftpStore.getState();
    select("local", "/a/2", "replace");
    expect(selected()).toEqual(["/a/2"]);
    select("local", "/a/4", "toggle");
    expect(selected()).toEqual(["/a/2", "/a/4"]);
    select("local", "/a/2", "toggle");
    expect(selected()).toEqual(["/a/4"]);
  });

  it("extends a range from the last row picked, in either direction", () => {
    const { select } = useSftpStore.getState();
    select("local", "/a/3", "replace");
    select("local", "/a/1", "range");
    expect(selected()).toEqual(["/a/1", "/a/2", "/a/3"]);
    select("local", "/a/4", "range");
    expect(selected()).toEqual(["/a/3", "/a/4"]);
  });

  it("treats a range with nothing to extend from as a plain pick", () => {
    useSftpStore.getState().select("local", "/a/2", "range");
    expect(selected()).toEqual(["/a/2"]);
  });
  it("never stretches a range over rows the filter leaves out", () => {
    const { select, setFilter } = useSftpStore.getState();
    useSftpStore.setState((s) => ({
      local: { ...s.local, entries: s.local.entries.map((e) => ({ ...e, name: e.path.endsWith("3") ? "x3" : `y${e.path.slice(-1)}` })) },
    }));
    select("local", "/a/1", "replace");
    setFilter("local", "y");
    select("local", "/a/4", "range");
    expect(selected()).toEqual(["/a/1", "/a/2", "/a/4"]);
  });

  it("keeps the filter typed for a folder on its way through a refresh", async () => {
    const waiting: (() => void)[] = [];
    backend({
      sftp_list: (input) =>
        input.path === "/b"
          ? new Promise((resolve) => waiting.push(() => resolve(listing("/b", [file("/b/gui")]))))
          : listing("/a", [file("/a/1")]),
    });
    const { navigate, refresh, setFilter } = useSftpStore.getState();
    const going = navigate("local", "/b");
    setFilter("local", "gui");
    const refreshed = refresh("local");
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting.forEach((release) => release());
    await Promise.all([going, refreshed]);
    expect(useSftpStore.getState().local.path).toBe("/b");
    expect(useSftpStore.getState().local.filter).toBe("gui");
  });

  it("gives the folder still listed its filter back when another fails to open", async () => {
    const waiting: (() => void)[] = [];
    backend({
      sftp_list: (input) =>
        input.path === "/a"
          ? listing("/a", [file("/a/1")])
          : new Promise((_, reject) => waiting.push(() => reject(new Error("Permission denied")))),
    });
    const { navigate, setFilter } = useSftpStore.getState();
    setFilter("local", "1");
    const first = navigate("local", "/b");
    setFilter("local", "typed for b");
    // A second folder asked for before the first answers: the one listed is still /a.
    setFilter("local", "");
    const second = navigate("local", "/c");
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting.forEach((fail) => fail());
    await Promise.allSettled([first, second]);
    expect(useSftpStore.getState().local.path).toBe("/a");
    expect(useSftpStore.getState().local.error).toBeTruthy();
    expect(useSftpStore.getState().local.filter).toBe("1");
  });

  it("keeps the filter when the folder asked for turns out to be the one listed", async () => {
    const waiting: (() => void)[] = [];
    backend({
      sftp_list: (input) =>
        input.path === "/b"
          ? new Promise((resolve) => waiting.push(() => resolve(listing("/b", []))))
          : listing("/a", [file("/a/1")]),
    });
    const { navigate, setFilter } = useSftpStore.getState();
    setFilter("local", "1");
    const away = navigate("local", "/b");
    await navigate("local", "/a/");
    waiting.forEach((release) => release());
    await away;
    expect(useSftpStore.getState().local.path).toBe("/a");
    expect(useSftpStore.getState().local.filter).toBe("1");
  });

  it("unpicks the rows a filter leaves out", () => {
    const { select, setFilter } = useSftpStore.getState();
    useSftpStore.setState((s) => ({
      local: { ...s.local, entries: s.local.entries.map((e) => ({ ...e, name: `n${e.path.slice(-1)}` })) },
    }));
    select("local", "/a/2", "replace");
    select("local", "/a/3", "toggle");
    setFilter("local", "3");
    expect(selected()).toEqual(["/a/3"]);
  });
});

describe("changing files", () => {
  beforeEach(connected);

  it("refreshes the pane after a change", async () => {
    invokeMock.mockClear();
    await useSftpStore.getState().mkdir("remote", "/home/me", "new");
    expect(calls("sftp_mkdir")).toEqual([{ target: { side: "remote", session_id: "s1" }, dir: "/home/me", name: "new" }]);
    expect(calls("sftp_list")).toHaveLength(1);
  });

  it("passes rename and chmod through with the session of their side", async () => {
    const entry = file("/home/me/f");
    await useSftpStore.getState().rename("remote", entry, "g");
    await useSftpStore.getState().chmod("local", entry, 0o600);
    expect(calls("sftp_rename")).toEqual([{ target: { side: "remote", session_id: "s1" }, path: entry.path, newName: "g" }]);
    expect(calls("sftp_chmod")).toEqual([{ target: { side: "local" }, path: entry.path, mode: 0o600 }]);
  });

  describe("on the server's pane with no session", () => {
    const entry = file("/home/me/f");
    const refusals: [string, string, () => Promise<void>][] = [
      ["mkdir", "sftp_mkdir", () => useSftpStore.getState().mkdir("remote", "/home/me", "new")],
      ["rename", "sftp_rename", () => useSftpStore.getState().rename("remote", entry, "g")],
      ["chmod", "sftp_chmod", () => useSftpStore.getState().chmod("remote", entry, 0o600)],
      ["delete", "sftp_delete", () => useSftpStore.getState().remove("remote", [entry])],
    ];

    it.each(refusals)("%s fails without reaching the backend", async (_, command, change) => {
      useSftpStore.setState({ sessionId: null });
      invokeMock.mockClear();
      await expect(change()).rejects.toThrow("not connected");
      expect(calls(command)).toEqual([]);
    });

    it("the same goes while a connect is under way", async () => {
      let answer: (value: unknown) => void = () => {};
      invokeMock.mockImplementation(async (command: string) => {
        if (command === "sftp_connect") {
          return new Promise((resolve) => (answer = resolve)) as never;
        }
        return undefined as never;
      });
      const connecting = useSftpStore.getState().connect("c1", "/home/me");
      await expect(useSftpStore.getState().remove("remote", [entry])).rejects.toThrow(
        "not connected",
      );
      expect(calls("sftp_delete")).toEqual([]);
      answer({ session_id: "s2", start_path: "/home/me", label: "me@host" });
      await connecting;
    });
  });

  it("names the local side explicitly", async () => {
    await useSftpStore.getState().remove("local", [file("/work/f")]);
    expect(calls("sftp_delete")).toEqual([{ target: { side: "local" }, path: "/work/f" }]);
  });

  it("keeps one target for a whole delete, even if the session is replaced partway", async () => {
    backend({
      sftp_delete: ({ path, target }) => {
        if (path === "/home/me/a") useSftpStore.setState({ sessionId: "s2" });
        if ((target as { session_id: string }).session_id !== "s2") return;
        throw rejection("unexpected", "sftp_session_lost");
      },
      sftp_list: ({ path }) => listing(path as string),
    });
    await useSftpStore.getState().remove("remote", [file("/home/me/a"), file("/home/me/b")]);
    expect(calls("sftp_delete")).toEqual([
      { target: { side: "remote", session_id: "s1" }, path: "/home/me/a" },
      { target: { side: "remote", session_id: "s1" }, path: "/home/me/b" },
    ]);
  });

  it("hands a refusal to the dialog that asked, readably", async () => {
    backend({
      sftp_mkdir: () => {
        throw "Permission denied";
      },
    });
    useSftpStore.getState().setDialog({ kind: "mkdir", side: "remote", dir: "/home/me" });
    await expect(useSftpStore.getState().mkdir("remote", "/home/me", "x")).rejects.toThrow("Permission denied");
    const state = useSftpStore.getState();
    expect(state.dialog).toEqual({ kind: "mkdir", side: "remote", dir: "/home/me" });
    expect(state.changeError).toBeNull();
  });

  it("closes the dialog on a lost session, says the change did not finish and reconnects", async () => {
    backend({
      sftp_delete: () => {
        throw rejection("The connection was lost", "sftp_session_lost");
      },
      sftp_connect: () => ({ session_id: "s2", start_path: "/home/me", label: "me@host" }),
      sftp_list: ({ path }) => listing(path as string),
    });
    const entries = [file("/home/me/a")];
    useSftpStore.getState().setDialog({ kind: "delete", side: "remote", entries });
    await expect(useSftpStore.getState().remove("remote", entries)).rejects.toThrow(
      "The connection was lost",
    );
    await flush();
    const state = useSftpStore.getState();
    expect(state.sessionId).toBe("s2");
    expect(state.dialog).toBeNull();
    expect(state.changeError).toBe("That change did not finish. The connection was lost");

    state.dismissChangeError();
    expect(useSftpStore.getState().changeError).toBeNull();
  });

  it("stops deleting at the first failure, reports it and shows what is left", async () => {
    const deleted: unknown[] = [];
    backend({
      sftp_delete: ({ path }) => {
        if (path === "/home/me/b") throw "Permission denied";
        deleted.push(path);
      },
      sftp_list: () => listing("/home/me", [file("/home/me/b"), file("/home/me/c")]),
    });
    await expect(
      useSftpStore
        .getState()
        .remove("remote", [file("/home/me/a"), file("/home/me/b"), file("/home/me/c")]),
    ).rejects.toThrow("Permission denied");
    expect(deleted).toEqual(["/home/me/a"]);
    expect(useSftpStore.getState().remote.entries).toHaveLength(2);
  });

  it("leaves only what was not deleted in the dialog, so a retry deletes the rest", async () => {
    let locked = true;
    const deleted: unknown[] = [];
    backend({
      sftp_delete: ({ path }) => {
        if (path === "/home/me/b" && locked) throw "Permission denied";
        if (deleted.includes(path)) throw "No such file";
        deleted.push(path);
      },
      sftp_list: ({ path }) => listing(path as string),
    });
    const entries = [file("/home/me/a"), file("/home/me/b"), file("/home/me/c")];
    useSftpStore.getState().setDialog({ kind: "delete", side: "remote", entries });
    await expect(useSftpStore.getState().remove("remote", entries)).rejects.toThrow(
      "Permission denied",
    );
    const dialog = useSftpStore.getState().dialog;
    expect(dialog?.kind === "delete" && dialog.entries.map((e) => e.path)).toEqual([
      "/home/me/b",
      "/home/me/c",
    ]);
    locked = false;
    await useSftpStore.getState().remove("remote", dialog?.kind === "delete" ? dialog.entries : []);
    expect(deleted).toEqual(["/home/me/a", "/home/me/b", "/home/me/c"]);
  });
});

describe("dialogs and connections", () => {
  const entry = file("/home/me/f");
  const dialogs: FileDialog[] = [
    { kind: "mkdir", side: "remote", dir: "/home/me" },
    { kind: "rename", side: "remote", entry },
    { kind: "chmod", side: "remote", entry },
    { kind: "delete", side: "remote", entries: [entry] },
  ];
  const localDialog: FileDialog = { kind: "mkdir", side: "local", dir: "/Users/me" };

  it("disconnecting or reconnecting keeps a dialog about this computer", async () => {
    await connected();
    useSftpStore.getState().setDialog(localDialog);
    await useSftpStore.getState().connect("c1", "/home/me");
    expect(useSftpStore.getState().dialog).toEqual(localDialog);
    useSftpStore.getState().disconnect();
    expect(useSftpStore.getState().dialog).toEqual(localDialog);
  });

  it("a lost session replaced in the background keeps a dialog about this computer", async () => {
    let lost = false;
    backend({
      sftp_connect: () => ({ session_id: "s2", start_path: "/home/me", label: "me@host" }),
      sftp_list: ({ path, target }) => {
        if ((target as { side: string }).side === "remote" && lost) {
          lost = false;
          throw rejection("The connection was lost", "sftp_session_lost");
        }
        return listing(path as string);
      },
    });
    await useSftpStore.getState().connect("c1");
    useSftpStore.getState().setDialog(localDialog);
    lost = true;
    await useSftpStore.getState().refresh("remote");
    await flush();
    expect(useSftpStore.getState().sessionId).toBe("s2");
    expect(useSftpStore.getState().dialog).toEqual(localDialog);
  });

  it.each(dialogs)("disconnecting closes a $kind dialog on the $side side", async (dialog) => {
    await connected();
    useSftpStore.getState().setDialog(dialog);
    expect(useSftpStore.getState().dialog).toEqual(dialog);
    useSftpStore.getState().disconnect();
    expect(useSftpStore.getState().dialog).toBeNull();
  });

  it.each(dialogs)("moving to another connection closes a $kind dialog", async (dialog) => {
    await connected();
    useSftpStore.getState().setDialog(dialog);
    const moving = useSftpStore.getState().connect("c2");
    expect(useSftpStore.getState().dialog).toBeNull();
    await moving;
    expect(useSftpStore.getState().dialog).toBeNull();
  });

  it("a replaced session closes the dialog too, on the same connection", async () => {
    await connected();
    useSftpStore.getState().setDialog({ kind: "rename", side: "remote", entry });
    await useSftpStore.getState().connect("c1", "/home/me");
    expect(useSftpStore.getState().dialog).toBeNull();
  });

  it("opens no dialog for the server's pane without a session", () => {
    useSftpStore.getState().setDialog({ kind: "delete", side: "remote", entries: [entry] });
    expect(useSftpStore.getState().dialog).toBeNull();
    useSftpStore.getState().setDialog({ kind: "delete", side: "local", entries: [entry] });
    expect(useSftpStore.getState().dialog).not.toBeNull();
  });
});

describe("transfers", () => {
  const event = (channel: unknown, payload: TransferEvent) =>
    (channel as { onmessage: (e: TransferEvent) => void }).onmessage(payload);

  /** The channel and input of every started transfer, by call. */
  const started = () =>
    calls("sftp_start_transfer") as { input: TransferInput; onEvent: unknown }[];

  async function ready() {
    backend({
      sftp_connect: () => ({ session_id: "s1", start_path: "/home/me", label: "me@host" }),
      sftp_list: ({ path }) => listing(path as string),
      sftp_start_transfer: () => "t1",
    });
    await useSftpStore.getState().navigate("local", "/work");
    await useSftpStore.getState().connect("c1");
  }
  const row = (id = "t1") => useSftpStore.getState().transfers.find((t) => t.id === id);

  it("uploads to the folder the other pane shows", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a.txt")]);
    expect(started()[0].input).toEqual({
      connection_id: "c1",
      direction: "upload",
      source: "/work/a.txt",
      target_dir: "/home/me",
      on_conflict: "ask",
    });
    expect(row()?.status).toBe("running");
    expect(row()?.name).toBe("a.txt");
  });

  it("downloads the same way, and a drop can name its own folder", async () => {
    await ready();
    await useSftpStore.getState().transfer("remote", [file("/home/me/b")], "/work/sub");
    expect(started()[0].input).toMatchObject({
      direction: "download",
      source: "/home/me/b",
      target_dir: "/work/sub",
    });
  });

  it("does nothing without a connection", async () => {
    backend();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    expect(started()).toEqual([]);
  });

  it("starts many one at a time, in the order picked", async () => {
    await ready();
    const answers: ((id: string) => void)[] = [];
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "sftp_start_transfer") {
        return new Promise((resolve) => answers.push(resolve)) as never;
      }
      return undefined as never;
    });
    const starting = useSftpStore
      .getState()
      .transfer("local", [file("/work/a"), file("/work/b"), file("/work/c")]);
    for (let i = 0; i < 3; i += 1) {
      await flush();
      expect(started()).toHaveLength(i + 1);
      answers[i](`t${i}`);
    }
    await starting;
    expect(started().map((s) => s.input.source)).toEqual(["/work/a", "/work/b", "/work/c"]);
  });

  it("transfers ending together share a listing, and one more after it", async () => {
    await ready();
    await useSftpStore
      .getState()
      .transfer("local", [file("/work/a"), file("/work/b"), file("/work/c")]);
    const [first, second, third] = started().map((s) => s.onEvent);
    const done = (id: string) =>
      ({
        type: "done",
        id,
        bytes: 1,
        files: 1,
        skipped: 0,
        notes: [] as string[],
        notes_dropped: 0, kept: 0,
        target: "/home/me/x",
      }) as const;

    let answerList: (value: unknown) => void = () => {};
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "sftp_list") {
        return new Promise((resolve) => (answerList = resolve)) as never;
      }
      return undefined as never;
    });
    event(first, done("t1"));
    event(second, done("t2"));
    event(third, done("t3"));
    await flush();
    expect(calls("sftp_list")).toHaveLength(1);

    answerList(listing("/home/me"));
    await flush();
    expect(calls("sftp_list")).toHaveLength(2);
    answerList(listing("/home/me"));
    await flush();
    expect(calls("sftp_list")).toHaveLength(2);
  });

  it("follows progress and refreshes the target when it ends", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    const { onEvent } = started()[0];
    event(onEvent, {
      type: "progress",
      id: "t1",
      bytes_done: 5,
      bytes_total: 10,
      files_done: 0,
      files_total: 1,
    });
    expect(row()).toMatchObject({ bytesDone: 5, bytesTotal: 10, filesTotal: 1 });

    invokeMock.mockClear();
    event(onEvent, {
      type: "done",
      id: "t1",
      bytes: 10,
      files: 1,
      skipped: 2,
      notes: [],
      notes_dropped: 0, kept: 0,
      target: "/home/me/a",
    });
    await flush();
    expect(row()).toMatchObject({ status: "done", bytesDone: 10, skipped: 2 });
    expect(calls("sftp_list")).toEqual([{ target: { side: "remote", session_id: "s1" }, path: "/home/me" }]);
  });

  it("a transfer ending while another folder loads leaves that folder to load", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    const { onEvent } = started()[0];
    const held: (() => void)[] = [];
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command !== "sftp_list") return undefined as never;
      const { path } = args as { path: string };
      return new Promise((resolve) => held.push(() => resolve(listing(path)))) as never;
    });
    const opening = useSftpStore.getState().navigate("remote", "/home/me/sub");
    event(onEvent, {
      type: "done",
      id: "t1",
      bytes: 1,
      files: 1,
      skipped: 0,
      notes: [],
      notes_dropped: 0, kept: 0,
      target: "/home/me/a",
    });
    await flush();
    held.forEach((answer) => answer());
    await opening;
    await flush();
    expect(useSftpStore.getState().remote.path).toBe("/home/me/sub");
  });

  it("keeps the last 200 finished rows, and every failed one", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    const old = Array.from({ length: 250 }, (_, i) => ({
      ...baseTransfer,
      id: `old${i}`,
      status: i === 10 ? ("failed" as const) : ("done" as const),
    }));
    useSftpStore.setState((s) => ({ transfers: [...old, ...s.transfers] }));
    event(started()[0].onEvent, {
      type: "done",
      id: "t1",
      bytes: 1,
      files: 1,
      skipped: 0,
      notes: [],
      notes_dropped: 0, kept: 0,
      target: "/home/me/a",
    });
    const { transfers } = useSftpStore.getState();
    expect(transfers.filter((t) => t.status === "done")).toHaveLength(200);
    expect(transfers.map((t) => t.id)).toContain("old10");
    expect(transfers.at(-1)?.id).toBe("t1");
    expect(transfers.map((t) => t.id)).not.toContain("old0");
  });

  it("keeps a row whose events arrive before the start call answers", async () => {
    let answer: (id: string) => void = () => {};
    await ready();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "sftp_start_transfer") {
        return new Promise((resolve) => (answer = resolve)) as never;
      }
      return undefined as never;
    });
    const starting = useSftpStore.getState().transfer("local", [file("/work/a")]);
    await flush();
    event(started()[0].onEvent, { type: "failed", id: "t1", error: otherError("disk full") });
    expect(row()).toMatchObject({ status: "failed", error: "disk full" });
    answer("t1");
    await starting;
    expect(useSftpStore.getState().transfers).toHaveLength(1);
    expect(row()).toMatchObject({ status: "failed", error: "disk full" });
  });

  it("shows a refused start as a failed row", async () => {
    await ready();
    backend({
      sftp_start_transfer: () => {
        throw "Connection not found";
      },
    });
    await useSftpStore.getState().transfer("local", [file("/work/a"), file("/work/b")]);
    const { transfers } = useSftpStore.getState();
    expect(transfers).toHaveLength(2);
    expect(transfers.every((t) => t.status === "failed")).toBe(true);
    expect(new Set(transfers.map((t) => t.id)).size).toBe(2);
  });

  it("asks the backend to stop and marks the row until it does", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    await useSftpStore.getState().cancelTransfer("t1");
    expect(calls("sftp_cancel_transfer")).toEqual([{ id: "t1" }]);
    expect(row()).toMatchObject({ status: "running", cancelling: true });
    event(started()[0].onEvent, { type: "cancelled", id: "t1" });
    expect(row()?.status).toBe("cancelled");
  });

  it.each(["replace", "keep_both", "add_missing", "replace_changed"] as const)(
    "starts again with the answer %s",
    async (answer) => {
      await ready();
      await useSftpStore.getState().transfer("local", [file("/work/a")]);
      event(started()[0].onEvent, { type: "conflict", id: "t1", target: "/home/me/a", target_is_dir: true });
      invokeMock.mockClear();
      await useSftpStore.getState().resolveConflict("t1", answer);
      expect(started()[0].input.on_conflict).toBe(answer);
      // Only a Replace goes on from the download the backend kept.
      const keep = answer === "replace" || answer === "replace_changed";
      expect(calls("sftp_conflict_answered")).toEqual([{ id: "t1", keep }]);
    },
  );

  it("starts again with replace once a conflict is answered so", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    event(started()[0].onEvent, {
      type: "conflict",
      id: "t1",
      target: "/home/me/a",
      target_is_dir: false,
    });
    expect(row()).toMatchObject({
      status: "conflict",
      conflict: { target: "/home/me/a", targetIsDir: false },
    });
    invokeMock.mockClear();
    await useSftpStore.getState().resolveConflict("t1", "replace");
    expect(started()[0].input.on_conflict).toBe("replace");
  });

  it("answering skip writes nothing and removes the row", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    event(started()[0].onEvent, {
      type: "conflict",
      id: "t1",
      target: "/home/me/a",
      target_is_dir: false,
    });
    invokeMock.mockClear();
    await useSftpStore.getState().resolveConflict("t1", "skip");
    expect(started()).toEqual([]);
    expect(calls("sftp_conflict_answered")).toEqual([{ id: "t1", keep: false }]);
    expect(row()).toBeUndefined();
  });

  /** Three uploads started, each with its own id: t1, t2, t3. */
  async function threeStarted() {
    await ready();
    let n = 0;
    backend({
      sftp_list: ({ path }) => listing(path as string),
      sftp_start_transfer: () => `t${++n}`,
    });
    await useSftpStore.getState().transfer("local", [file("/work/a"), file("/work/b"), file("/work/c")]);
    const channels = started().map((call) => call.onEvent);
    invokeMock.mockClear();
    return channels;
  }
  const conflict = (id: string) =>
    ({ type: "conflict", id, target: `/home/me/${id}`, target_is_dir: false }) as const;
  const done = (id: string) =>
    ({ type: "done", id, bytes: 1, files: 1, skipped: 0, notes: [], notes_dropped: 0, kept: 0, target: "/x" }) satisfies TransferEvent;

  it("gives the same answer to the others waiting and to those still to come, while any is left", async () => {
    const [one, two, three] = await threeStarted();
    event(one, conflict("t1"));
    event(two, conflict("t2"));
    await useSftpStore.getState().resolveConflict("t1", "keep_both", true);
    expect(started().map((c) => [c.input.source, c.input.on_conflict])).toEqual([
      ["/work/a", "keep_both"],
      ["/work/b", "keep_both"],
    ]);
    expect(useSftpStore.getState().transfers.some((t) => t.status === "conflict")).toBe(false);

    // The third, still running, meets a conflict later: answered the same, unasked.
    invokeMock.mockClear();
    event(three, conflict("t3"));
    await flush();
    expect(started().map((c) => c.input.source)).toEqual(["/work/c"]);
    expect(row("t3")).toBeUndefined();
    expect(calls("sftp_conflict_answered")).toEqual([{ id: "t3", keep: false }]);
  });

  it("forgets the answer for the others once nothing is running or waiting", async () => {
    const [one, two, three] = await threeStarted();
    event(one, conflict("t1"));
    await useSftpStore.getState().resolveConflict("t1", "skip", true);
    expect(useSftpStore.getState().conflictAnswer?.answer).toBe("skip");
    event(two, done("t2"));
    expect(useSftpStore.getState().conflictAnswer?.answer).toBe("skip");
    event(three, done("t3"));
    expect(useSftpStore.getState().conflictAnswer).toBeNull();
  });

  it("forgets a skip for the others once the last one it answered is gone", async () => {
    const [one, two, three] = await threeStarted();
    event(three, done("t3"));
    event(one, conflict("t1"));
    await useSftpStore.getState().resolveConflict("t1", "skip", true);
    event(two, conflict("t2"));
    await flush();
    expect(row("t2")).toBeUndefined();
    // Nothing is left running: a later transfer must be asked, not skipped.
    expect(useSftpStore.getState().conflictAnswer).toBeNull();
  });

  it("asks a transfer started after the answer for the others was given", async () => {
    const [one] = await threeStarted();
    event(one, conflict("t1"));
    await useSftpStore.getState().resolveConflict("t1", "replace", true);
    // t2 and t3 still run; a new upload starts now.
    let n = 10;
    backend({ sftp_list: ({ path }) => listing(path as string), sftp_start_transfer: () => `t${++n}` });
    await useSftpStore.getState().transfer("local", [file("/work/d")]);
    const [later] = started().slice(-1);
    invokeMock.mockClear();
    event(later.onEvent, conflict("t11"));
    await flush();
    expect(row("t11")?.status).toBe("conflict");
    expect(started()).toEqual([]);
  });

  it("takes every answered question down before starting any of them", async () => {
    const [one, two] = await threeStarted();
    event(one, conflict("t1"));
    event(two, conflict("t2"));
    invokeMock.mockImplementation(async (command: string) =>
      command === "sftp_start_transfer" ? (new Promise(() => {}) as never) : (undefined as never),
    );
    void useSftpStore.getState().resolveConflict("t1", "replace", true);
    await flush();
    // The first start is still waiting: the second question must not show meanwhile.
    expect(useSftpStore.getState().transfers.some((t) => t.status === "conflict")).toBe(false);
  });

  it("asks about each conflict when the answer was for this one only", async () => {
    const [one, two] = await threeStarted();
    event(one, conflict("t1"));
    event(two, conflict("t2"));
    await useSftpStore.getState().resolveConflict("t1", "replace");
    expect(started()).toHaveLength(1);
    expect(row("t2")?.status).toBe("conflict");
    expect(useSftpStore.getState().conflictAnswer).toBeNull();
  });

  it("retries a failed transfer, adding what the first try did not copy", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    // Its plan was made, so the name was looked at: what is there now came from it.
    event(started()[0].onEvent, {
      type: "progress",
      id: "t1",
      bytes_done: 5,
      bytes_total: 10,
      files_done: 0,
      files_total: 1,
    });
    event(started()[0].onEvent, { type: "failed", id: "t1", error: otherError("Connection lost") });
    invokeMock.mockClear();
    await useSftpStore.getState().retryTransfer("t1");
    expect(started()[0].input).toMatchObject({ source: "/work/a", on_conflict: "add_missing" });
    expect(row()?.status).toBe("running");
  });

  it("adds to its own folder on a retry when that folder holds no files", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/empty-tree")]);
    event(started()[0].onEvent, {
      type: "progress",
      id: "t1",
      bytes_done: 0,
      bytes_total: 0,
      files_done: 0,
      files_total: 0,
    });
    event(started()[0].onEvent, { type: "failed", id: "t1", error: otherError("Connection lost") });
    invokeMock.mockClear();
    await useSftpStore.getState().retryTransfer("t1");
    expect(started()[0].input.on_conflict).toBe("add_missing");
  });

  it("asks again on a retry when the first try failed before looking at the name", async () => {
    await ready();
    await useSftpStore.getState().transfer("local", [file("/work/a")]);
    event(started()[0].onEvent, { type: "failed", id: "t1", error: otherError("Connection refused") });
    invokeMock.mockClear();
    await useSftpStore.getState().retryTransfer("t1");
    expect(started()[0].input.on_conflict).toBe("ask");
  });

  it("retries with the answer the transfer was given, and only a failed one", async () => {
    await ready();
    useSftpStore.setState({
      transfers: [
        { ...baseTransfer, id: "f", status: "failed", input: { ...baseTransfer.input, on_conflict: "keep_both" } },
        { ...baseTransfer, id: "d", status: "done" },
      ],
    });
    await useSftpStore.getState().retryTransfer("d");
    expect(started()).toEqual([]);
    await useSftpStore.getState().retryTransfer("f");
    expect(started()[0].input.on_conflict).toBe("keep_both");
  });

  it("clearing finished leaves what is running or waiting", async () => {
    await ready();
    useSftpStore.setState({
      transfers: (["running", "conflict", "done", "failed", "cancelled"] as const).map(
        (status) => ({ ...baseTransfer, id: status, status }),
      ),
    });
    useSftpStore.getState().clearFinished();
    expect(useSftpStore.getState().transfers.map((t) => t.id)).toEqual(["running", "conflict"]);
  });

  const baseTransfer = {
    input: {
      connection_id: "c1",
      direction: "upload" as const,
      source: "/a",
      target_dir: "/b",
      on_conflict: "ask" as OnConflict,
    },
    name: "a",
    cancelling: false,
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 0,
    skipped: 0,
    kept: 0,
    planned: false,
    notes: [],
    notesDropped: 0,
    error: null,
    conflict: null,
  };
});

describe("editing in place", () => {
  const session = {
    edit_id: "e1",
    name: "f.txt",
    remote_path: "/home/me/f.txt",
    temp_path: "/cache/e1/f.txt",
    size: 5,
  };

  async function editing() {
    await connected();
    backend({
      sftp_edit_open: () => session,
      sftp_edit_read: () => "text\n",
      sftp_list: ({ path }) => listing(path as string),
    });
    await useSftpStore.getState().openEdit(file("/home/me/f.txt"));
  }
  const edit = () => useSftpStore.getState().edit;

  it("opens a copy and reads its text for the panel, launching no editor", async () => {
    await editing();
    expect(calls("sftp_edit_open")).toEqual([
      { connectionId: "c1", remotePath: "/home/me/f.txt", sessionId: "s1" },
    ]);
    expect(calls("sftp_edit_read")).toEqual([{ editId: "e1" }]);
    expect(calls("sftp_edit_launch")).toEqual([]);
    expect(edit()?.session).toEqual(session);
    expect(edit()).toMatchObject({ text: "text\n", draft: "text\n", external: false, textError: null });
  });

  it("stays open when no editor can be launched, with the reason", async () => {
    await connected();
    backend({
      sftp_edit_open: () => session,
      sftp_edit_launch: () => {
        throw "No editor";
      },
    });
    await useSftpStore.getState().openEdit(file("/home/me/f.txt"));
    await useSftpStore.getState().openInEditor();
    expect(edit()?.launchError).toBe("No editor");
  });

  it("reports a copy that could not be made", async () => {
    await connected();
    backend({
      sftp_edit_open: () => {
        throw "Too large";
      },
    });
    await useSftpStore.getState().openEdit(file("/home/me/f.txt"));
    expect(edit()).toBeNull();
    expect(useSftpStore.getState().editError).toBe("Too large");
    expect(useSftpStore.getState().editOpening).toBe(false);
  });

  it("opens one file at a time", async () => {
    await editing();
    invokeMock.mockClear();
    await useSftpStore.getState().openEdit(file("/home/me/other"));
    expect(calls("sftp_edit_open")).toEqual([]);
  });

  it("follows the copy's status", async () => {
    await editing();
    backend({ sftp_edit_status: () => ({ modified: true, missing: false }) });
    await useSftpStore.getState().pollEdit();
    expect(edit()?.modified).toBe(true);
  });

  it("drops a poll answer read before a save that has since landed", async () => {
    await editing();
    let answerPoll: (value: unknown) => void = () => {};
    backend({
      sftp_edit_status: () => new Promise((resolve) => (answerPoll = resolve)),
      sftp_edit_save: () => ({ outcome: "saved", size: 9 }),
      sftp_list: ({ path }) => listing(path as string),
    });
    useSftpStore.setState((s) => ({ edit: s.edit && { ...s.edit, modified: true } }));
    const poll = useSftpStore.getState().pollEdit();
    await useSftpStore.getState().saveEdit(false);
    answerPoll({ modified: true, missing: false });
    await poll;
    expect(edit()?.modified).toBe(false);
  });

  it("saves without forcing and refreshes the pane", async () => {
    await editing();
    backend({
      sftp_edit_save: () => ({ outcome: "saved", size: 9 }),
      sftp_list: ({ path }) => listing(path as string),
    });
    useSftpStore.setState((s) => ({ edit: s.edit && { ...s.edit, modified: true } }));
    invokeMock.mockClear();
    await useSftpStore.getState().saveEdit(false);
    expect(calls("sftp_edit_save")).toEqual([{ editId: "e1", force: false, sessionId: "s1" }]);
    expect(edit()).toMatchObject({ saving: false, modified: false });
    expect(edit()?.savedAt).not.toBeNull();
    expect(calls("sftp_list")).toHaveLength(1);
  });

  it("asks instead of overwriting a file changed on the server", async () => {
    await editing();
    backend({
      sftp_edit_save: () => ({ outcome: "remote_changed", deleted: false, size: 7, modified: 200 }),
    });
    useSftpStore.setState((s) => ({ edit: s.edit && { ...s.edit, modified: true } }));
    await useSftpStore.getState().saveEdit(false);
    expect(edit()?.remoteChange).toEqual({ deleted: false, size: 7, modified: 200 });
    expect(edit()?.savedAt).toBeNull();
    expect(edit()?.modified).toBe(true);

    useSftpStore.getState().dismissRemoteChange();
    expect(edit()?.remoteChange).toBeNull();
    expect(edit()?.modified).toBe(true);
  });

  it("forces only when told to", async () => {
    await editing();
    backend({ sftp_edit_save: () => ({ outcome: "saved", size: 9 }) });
    await useSftpStore.getState().saveEdit(true);
    expect(calls("sftp_edit_save")).toEqual([{ editId: "e1", force: true, sessionId: "s1" }]);
  });

  it("shows a failed save and keeps the edit", async () => {
    await editing();
    backend({
      sftp_edit_save: () => {
        throw "Permission denied";
      },
    });
    await useSftpStore.getState().saveEdit(false);
    expect(edit()).toMatchObject({ saving: false, saveError: "Permission denied" });
  });

  describe("an answer about an edit that has since closed", () => {
    const later = { ...session, edit_id: "e2", name: "g.txt" };

    /** With the edit open and `command` unanswered, move on to another edit. */
    async function replacedWhile(command: string, start: () => Promise<void>) {
      await editing();
      let answer: { resolve: (value: unknown) => void; reject: (why: unknown) => void } = {
        resolve: () => {},
        reject: () => {},
      };
      invokeMock.mockImplementation(async (name: string) => {
        if (name === command) {
          return new Promise((resolve, reject) => (answer = { resolve, reject })) as never;
        }
        if (name === "sftp_edit_open") return later as never;
        return undefined as never;
      });
      const pending = start();
      await flush();
      await useSftpStore.getState().closeEdit();
      backend({ sftp_edit_open: () => later });
      await useSftpStore.getState().openEdit(file("/home/me/g.txt"));
      expect(edit()?.session.edit_id).toBe("e2");
      return { answer, pending };
    }

    const untouched = () =>
      expect(edit()).toMatchObject({
        saving: false,
        saveError: null,
        remoteChange: null,
        savedAt: null,
        launchError: null,
        modified: false,
      });

    it("a finished save leaves the new edit alone", async () => {
      const { answer, pending } = await replacedWhile("sftp_edit_save", () =>
        useSftpStore.getState().saveEdit(false),
      );
      answer.resolve({ outcome: "saved", size: 9 });
      await pending;
      untouched();
    });

    it("a change on the server leaves the new edit alone", async () => {
      const { answer, pending } = await replacedWhile("sftp_edit_save", () =>
        useSftpStore.getState().saveEdit(false),
      );
      answer.resolve({ outcome: "remote_changed", deleted: true, size: null, modified: null });
      await pending;
      untouched();
    });

    it("a failed save leaves the new edit alone", async () => {
      const { answer, pending } = await replacedWhile("sftp_edit_save", () =>
        useSftpStore.getState().saveEdit(false),
      );
      answer.reject("Permission denied");
      await pending;
      untouched();
    });

    it("a failed launch leaves the new edit alone", async () => {
      const { answer, pending } = await replacedWhile("sftp_edit_launch", () =>
        useSftpStore.getState().launchEditor(),
      );
      answer.reject("No editor");
      await pending;
      untouched();
    });
  });

  describe("closing unless modified", () => {
    const close = () => useSftpStore.getState().closeEditUnlessModified();

    it("asks when the copy changed after the last poll", async () => {
      await editing();
      expect(edit()?.modified).toBe(false);
      backend({ sftp_edit_status: () => ({ modified: true, missing: false }) });
      expect(await close()).toBe(true);
      expect(calls("sftp_edit_close")).toEqual([]);
      expect(edit()?.modified).toBe(true);
    });

    it("closes when the copy has gone back to what the server holds", async () => {
      await editing();
      useSftpStore.setState((s) => ({ edit: s.edit && { ...s.edit, modified: true } }));
      backend({ sftp_edit_status: () => ({ modified: false, missing: false }) });
      expect(await close()).toBe(false);
      expect(calls("sftp_edit_close")).toEqual([{ editId: "e1" }]);
      expect(edit()).toBeNull();
    });

    it("treats a status that cannot be read as modified", async () => {
      await editing();
      backend({
        sftp_edit_status: () => {
          throw "Could not read the copy";
        },
      });
      expect(await close()).toBe(true);
      expect(calls("sftp_edit_close")).toEqual([]);
      expect(edit()).not.toBeNull();
    });

    it("closes when the copy is gone, with nothing left to lose", async () => {
      await editing();
      backend({ sftp_edit_status: () => ({ modified: false, missing: true }) });
      expect(await close()).toBe(false);
      expect(edit()).toBeNull();
    });
  });

  it("closing removes the copy", async () => {
    await editing();
    await useSftpStore.getState().closeEdit();
    expect(edit()).toBeNull();
    expect(calls("sftp_edit_close")).toEqual([{ editId: "e1" }]);
  });
});

describe("listing the same folder again", () => {
  it("keeps the rows that did not change, so they do not redraw", async () => {
    let size = 5;
    backend({
      sftp_connect: () => ({ session_id: "s1", start_path: "/d", label: "me@host" }),
      sftp_list: ({ path }) => listing(path as string, [file("/d/a"), file("/d/b", { size })]),
    });
    await useSftpStore.getState().connect("c1");
    const before = useSftpStore.getState().remote.entries;

    await useSftpStore.getState().refresh("remote");
    expect(useSftpStore.getState().remote.entries).toBe(before);

    size = 9;
    await useSftpStore.getState().refresh("remote");
    const after = useSftpStore.getState().remote.entries;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].size).toBe(9);
  });
});
