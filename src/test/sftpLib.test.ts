import { describe, it, expect, vi, afterEach } from "vitest";
import {
  arrangeEntries,
  baseName,
  createTransferChannel,
  formatModeOctal,
  formatModeSymbolic,
  formatModified,
  formatSize,
  isSessionLost,
  mayOpenAsFolder,
  opensAsFolder,
  parseMode,
  readableSftpError,
} from "@/lib/sftp";
import { TAURI_UNAVAILABLE_MESSAGE } from "@/lib/runtime";
import type { FileEntry, TransferEvent } from "@/types";

const entry = (patch: Partial<FileEntry>): FileEntry => ({
  name: "x",
  path: "/x",
  kind: "file",
  target_is_dir: false,
  size: 1,
  modified: null,
  mode: null,
  ...patch,
});

describe("sftp errors", () => {
  it("recognises a lost session and drops the marker from what is shown", () => {
    const error = "SFTP_SESSION_LOST The connection to the server was lost: timed out";
    expect(isSessionLost(error)).toBe(true);
    expect(readableSftpError(error)).toBe("The connection to the server was lost: timed out");
  });

  it("leaves other errors as they are", () => {
    expect(isSessionLost("Permission denied")).toBe(false);
    expect(readableSftpError("Permission denied")).toBe("Permission denied");
  });

  it("shows a host key mismatch as its explanation", () => {
    const error =
      "HOST_KEY_MISMATCH host=h port=22 fingerprint=SHA256:abc\nThe host key for h:22 has changed.";
    expect(readableSftpError(error)).toBe("The host key for h:22 has changed.");
  });
});

describe("formatSize", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [1024 ** 2, "1.0 MB"],
    [1024 ** 3, "1.0 GB"],
    [1024 ** 4, "1.0 TB"],
    [1024 ** 5, "1024.0 TB"],
  ])("%d is %s", (bytes, text) => {
    expect(formatSize(bytes)).toBe(text);
  });
});

describe("formatModified", () => {
  it("is empty when the time is unknown", () => {
    expect(formatModified(null)).toBe("");
  });

  it("is empty for a time no date can hold, rather than throwing", () => {
    // A disk can hold such a time (btrfs, ZFS, NFS): one row must not take the view down.
    expect(formatModified(1e14)).toBe("");
    expect(formatModified(-1e14)).toBe("");
  });

  it("reads seconds, not milliseconds", () => {
    expect(formatModified(86_400)).toBe(new Date(86_400_000).toLocaleString());
  });

  it("shares one formatter across calls", () => {
    const made = vi.spyOn(Intl, "DateTimeFormat");
    const perCall = vi.spyOn(Date.prototype, "toLocaleString");
    for (let seconds = 0; seconds < 5; seconds += 1) formatModified(seconds);
    expect(made).not.toHaveBeenCalled();
    expect(perCall).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("parseMode", () => {
  it.each([
    ["644", 0o644],
    ["0755", 0o755],
    [" 600 ", 0o600],
    ["4755", 0o4755],
  ])("accepts %s", (text, mode) => {
    expect(parseMode(text)).toBe(mode);
  });

  it.each(["", "64", "888", "77777", "rwx", "0x1ff", "-644", "6 4 4"])("refuses %j", (text) => {
    expect(parseMode(text)).toBeNull();
  });
});

describe("mode display", () => {
  it("writes octal with at least three digits", () => {
    expect(formatModeOctal(0o644)).toBe("644");
    expect(formatModeOctal(0o7)).toBe("007");
    expect(formatModeOctal(0o4755)).toBe("4755");
    expect(formatModeOctal(null)).toBe("");
  });

  it.each([
    [0o644, "rw-r--r--"],
    [0o755, "rwxr-xr-x"],
    [0o000, "---------"],
    [0o4755, "rwsr-xr-x"],
    [0o4644, "rwSr--r--"],
    [0o2755, "rwxr-sr-x"],
    [0o1777, "rwxrwxrwt"],
    [0o1776, "rwxrwxrwT"],
  ])("shows %o as %s", (mode, text) => {
    expect(formatModeSymbolic(mode)).toBe(text);
  });

  it("shows nothing for an unknown mode", () => {
    expect(formatModeSymbolic(null)).toBe("");
  });
});

describe("opensAsFolder", () => {
  it("opens folders and links to folders, nothing else", () => {
    expect(opensAsFolder(entry({ kind: "dir" }))).toBe(true);
    expect(opensAsFolder(entry({ kind: "symlink", target_is_dir: true }))).toBe(true);
    expect(opensAsFolder(entry({ kind: "symlink" }))).toBe(false);
    expect(opensAsFolder(entry({ kind: "file" }))).toBe(false);
    expect(opensAsFolder(entry({ kind: "other" }))).toBe(false);
    expect(opensAsFolder(entry({ kind: "symlink", target_is_dir: null }))).toBe(false);
  });

  it("tries a link not looked up as a folder, but no known file", () => {
    expect(mayOpenAsFolder(entry({ kind: "symlink", target_is_dir: null }))).toBe(true);
    expect(mayOpenAsFolder(entry({ kind: "symlink", target_is_dir: true }))).toBe(true);
    expect(mayOpenAsFolder(entry({ kind: "symlink" }))).toBe(false);
    expect(mayOpenAsFolder(entry({ kind: "file" }))).toBe(false);
  });
});

describe("baseName", () => {
  it.each([
    ["/home/me/a.txt", "a.txt"],
    ["/home/me/dir/", "dir"],
    ["C:\\Users\\me\\a.txt", "a.txt"],
    ["a.txt", "a.txt"],
    ["/", "/"],
  ])("%s is %s", (path, name) => {
    expect(baseName(path)).toBe(name);
  });
});

describe("createTransferChannel", () => {
  const bridge = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  afterEach(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = bridge;
  });

  it("delivers what the channel receives", async () => {
    const onEvent = vi.fn();
    const channel = (await createTransferChannel(onEvent)) as {
      onmessage: (event: TransferEvent) => void;
    };
    channel.onmessage({ type: "cancelled", id: "t" });
    expect(onEvent).toHaveBeenCalledWith({ type: "cancelled", id: "t" });
  });

  it("refuses outside the desktop app with the readable message", async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(createTransferChannel(vi.fn())).rejects.toThrow(TAURI_UNAVAILABLE_MESSAGE);
  });
});

describe("arrangeEntries", () => {
  const rows = [
    entry({ name: "src", path: "/src", kind: "dir", size: null, modified: 5 }),
    entry({ name: ".git", path: "/.git", kind: "dir", size: null, modified: 9 }),
    entry({ name: ".env", path: "/.env", size: 3, modified: 7 }),
    entry({ name: "a.txt", path: "/a.txt", size: 30, modified: null }),
    entry({ name: "B.md", path: "/B.md", size: 20, modified: 1 }),
    entry({ name: "link", path: "/link", kind: "symlink", target_is_dir: true, size: null, modified: 2 }),
  ];
  const view = { sort: "name" as const, descending: false, showHidden: true, filter: "" };
  const names = (list: FileEntry[]) => list.map((e) => e.name);

  it("hands the backend's order back untouched by default", () => {
    expect(arrangeEntries(rows, view)).toBe(rows);
  });

  it("leaves out dot names and names without the filter, in any case", () => {
    expect(names(arrangeEntries(rows, { ...view, showHidden: false }))).toEqual(["src", "a.txt", "B.md", "link"]);
    expect(names(arrangeEntries(rows, { ...view, filter: "b." }))).toEqual(["B.md"]);
    expect(names(arrangeEntries(rows, { ...view, filter: "E", showHidden: false }))).toEqual([]);
  });

  it("keeps folders and links to folders first in every sort", () => {
    const size = arrangeEntries(rows, { ...view, sort: "size", descending: true });
    expect(names(size)).toEqual(["src", ".git", "link", "a.txt", "B.md", ".env"]);
    expect(names(arrangeEntries(rows, { ...view, descending: true }))).toEqual(["link", ".git", "src", "B.md", "a.txt", ".env"]);
  });

  it("puts a row with no date last whichever way it sorts", () => {
    const oldest = arrangeEntries(rows, { ...view, sort: "modified" });
    expect(names(oldest)).toEqual(["link", "src", ".git", "B.md", ".env", "a.txt"]);
    const newest = arrangeEntries(rows, { ...view, sort: "modified", descending: true });
    expect(names(newest)).toEqual([".git", "src", "link", ".env", "B.md", "a.txt"]);
  });
});
