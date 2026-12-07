/**
 * Pure helpers for the Files view, and the channel its transfers report on.
 */
import { parseHostKeyMismatch } from "./hostKey";
import { assertTauriRuntime } from "./runtime";
import type { FileEntry, FilesSort, TransferEvent } from "@/types";

/**
 * Starts an error that ended the remote pane's session. Mirrors
 * `SESSION_LOST` in `src-tauri/src/commands/sftp.rs`.
 */
const SESSION_LOST = "SFTP_SESSION_LOST";

export function isSessionLost(error: string): boolean {
  return error.startsWith(SESSION_LOST);
}

/** A backend error as a person should read it, without its machine marker. */
export function readableSftpError(error: string): string {
  const mismatch = parseHostKeyMismatch(error);
  if (mismatch) return mismatch.message;
  return isSessionLost(error) ? error.slice(SESSION_LOST.length).trimStart() : error;
}

export function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

// What `toLocaleString` shows, from one formatter: it costs a new one per call,
// and a long listing asks for thousands.
const modifiedFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

export function formatModified(seconds: number | null): string {
  // Past what a Date can hold (±8.64e15 ms), `format` throws.
  return seconds === null || Math.abs(seconds) > 8.64e12 ? "" : modifiedFormat.format(seconds * 1000);
}

/** A mode typed in octal (`644`, `0755`), or null if it is not one. */
export function parseMode(text: string): number | null {
  const trimmed = text.trim();
  return /^[0-7]{3,4}$/.test(trimmed) ? Number.parseInt(trimmed, 8) : null;
}

export function formatModeOctal(mode: number | null): string {
  return mode === null ? "" : mode.toString(8).padStart(3, "0");
}

/** `rwxr-x---`, with `s`/`t` for the special bits as `ls -l` shows them. */
export function formatModeSymbolic(mode: number | null): string {
  if (mode === null) return "";
  const triad = (shift: number, special: number, letter: string) => {
    const bits = (mode >> shift) & 7;
    const execute = (bits & 1) !== 0;
    const executeChar = execute ? "x" : "-";
    const specialChar = execute ? letter : letter.toUpperCase();
    const last = (mode & special) !== 0 ? specialChar : executeChar;
    return `${bits & 4 ? "r" : "-"}${bits & 2 ? "w" : "-"}${last}`;
  };
  return triad(6, 0o4000, "s") + triad(3, 0o2000, "s") + triad(0, 0o1000, "t");
}

/** Whether a row is known to be a folder, or a link to one. */
export function opensAsFolder(entry: FileEntry): boolean {
  return entry.kind === "dir" || entry.target_is_dir === true;
}

/** Whether opening a row tries it as a folder: also a link not looked up. */
export function mayOpenAsFolder(entry: FileEntry): boolean {
  return opensAsFolder(entry) || entry.target_is_dir === null;
}

/** How a pane shows its folder: what it leaves out, and in what order. */
export interface PaneView {
  sort: FilesSort;
  descending: boolean;
  showHidden: boolean;
  /** Shown are the names that contain it, in any case. */
  filter: string;
}

/**
 * The rows a pane shows. `entries` come from the backend folders first, then by
 * name, which is the order kept for name sorts and for ties. Folders stay first
 * in every sort, and a row with no size or date goes last either way.
 */
export function arrangeEntries(entries: FileEntry[], view: PaneView): FileEntry[] {
  const needle = view.filter.toLowerCase();
  const shown =
    view.showHidden && !needle
      ? entries
      : entries.filter(
          (e) =>
            (view.showHidden || !e.name.startsWith(".")) &&
            (!needle || e.name.toLowerCase().includes(needle)),
        );
  if (view.sort === "name" && !view.descending) return shown;
  const value = (e: FileEntry) =>
    view.sort === "size" ? (e.kind === "file" ? e.size : null) : view.sort === "modified" ? e.modified : null;
  const dir = view.descending ? -1 : 1;
  return shown
    .map((entry, index) => ({ entry, index, folder: opensAsFolder(entry), value: value(entry) }))
    .sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      if (a.value !== b.value) {
        if (a.value === null) return 1;
        if (b.value === null) return -1;
        return (a.value - b.value) * dir;
      }
      return (a.index - b.index) * (view.sort === "name" ? dir : 1);
    })
    .map((row) => row.entry);
}

/** The last component of a path from either side, for showing a name. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || path;
}

// Several transfers often start together; they share one load of the module.
let tauriCore: Promise<typeof import("@tauri-apps/api/core")> | null = null;

/** The channel `sftp_start_transfer` reports on. */
export async function createTransferChannel(
  onEvent: (event: TransferEvent) => void,
): Promise<unknown> {
  // `new Channel` reaches into the Tauri bridge, like `invoke`.
  assertTauriRuntime();
  tauriCore ??= import("@tauri-apps/api/core");
  const { Channel } = await tauriCore;
  return new Channel<TransferEvent>(onEvent);
}
