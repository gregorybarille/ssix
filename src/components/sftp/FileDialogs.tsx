import { useShallow } from "zustand/react/shallow";
import { ConfirmDialog } from "../ConfirmDialog";
import { SingleFieldDialog } from "../ui/single-field-dialog";
import { detectPlatform } from "@/lib/platform";
import { formatModeOctal, formatModeSymbolic, parseMode } from "@/lib/sftp";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSftpStore, type PaneSide } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

function whereLabel(side: PaneSide): string {
  return side === "local" ? "this computer" : "the server";
}

function deleteTitle(entries: FileEntry[]): string {
  return entries.length === 1 ? `Delete ${entries[0].name}?` : `Delete ${entries.length} items?`;
}

/**
 * The name typed into a dialog, as typed: spaces at its ends are part of it.
 * The same checks as the backend's `validate_name`, plus no blank name, and
 * on this computer under Windows `is_safe_windows_name` (`commands/sftp.rs`).
 */
function requireName(name: string, side: PaneSide): string {
  if (!name.trim()) throw new Error("Name is required");
  if (name === "." || name === "..") throw new Error(`"${name}" is not a valid name`);
  if (new TextEncoder().encode(name).length > 255) {
    throw new Error("A name must be 255 bytes or shorter");
  }
  // Rust's `char::is_control`: U+0000-001F and U+007F-009F.
  const control = (n: number) => n < 0x20 || (n >= 0x7f && n <= 0x9f);
  if ([...name].some((c) => c === "/" || control(c.codePointAt(0) ?? 0))) {
    throw new Error("A name cannot contain / or control characters");
  }
  if (side === "local" && detectPlatform() === "windows" && !safeWindowsName(name)) {
    throw new Error(`"${name}" is not a valid name on this system`);
  }
  return name;
}

/** `is_safe_windows_name`: what Windows cannot store or would read as a device or a stream. */
function safeWindowsName(name: string): boolean {
  const stem = name.split(".")[0];
  return (
    !/[\\:*?"<>|]/.test(name) &&
    !/[. ]$/.test(name) &&
    !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)
  );
}

function requireMode(text: string): number {
  const mode = parseMode(text);
  if (mode === null) throw new Error("Enter 3 or 4 octal digits, like 644 or 0755");
  return mode;
}

/** The dialogs the panes open, and the question a conflicting transfer asks. */
export function FileDialogs() {
  const { dialog, setDialog, mkdir, rename, chmod, remove, resolveConflict } = useSftpStore(
    useShallow((s) => ({
      dialog: s.dialog,
      setDialog: s.setDialog,
      mkdir: s.mkdir,
      rename: s.rename,
      chmod: s.chmod,
      remove: s.remove,
      resolveConflict: s.resolveConflict,
    })),
  );
  // One question at a time: answering this one brings up the next.
  const conflicted = useSftpStore((s) => s.transfers.find((t) => t.status === "conflict"));
  const connections = useConnectionsStore((s) => s.connections);
  const close = () => setDialog(null);
  // Where what would be replaced is: the transfer's own server, not the one shown now.
  const conflictPlace =
    conflicted?.input.direction === "download"
      ? "this computer"
      : (connections.find((c) => c.id === conflicted?.input.connection_id)?.name ?? "the server");

  return (
    <>
      {dialog?.kind === "mkdir" && (
        <SingleFieldDialog
          idPrefix="files-name"
          title="New folder"
          description={`Create a folder in ${dialog.dir} on ${whereLabel(dialog.side)}.`}
          label="Name"
          submitLabel="Create"
          onSubmit={(text) => mkdir(dialog.side, dialog.dir, requireName(text, dialog.side))}
          onClose={close}
        />
      )}
      {dialog?.kind === "rename" && (
        <SingleFieldDialog
          key={dialog.entry.path}
          idPrefix="files-name"
          title="Rename"
          description={`Choose a new name for ${dialog.entry.name}.`}
          label="Name"
          submitLabel="Rename"
          initial={dialog.entry.name}
          onSubmit={async (text) => {
            // Unchanged: nothing to do, and a rename onto itself could fail.
            if (text !== dialog.entry.name) {
              await rename(dialog.side, dialog.entry, requireName(text, dialog.side));
            }
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === "chmod" && (
        <SingleFieldDialog
          key={dialog.entry.path}
          idPrefix="files-chmod"
          title="Permissions"
          description={`Set who can read, write and run ${dialog.entry.name}.`}
          label="Mode"
          submitLabel="Apply"
          initial={formatModeOctal(dialog.entry.mode)}
          inputClassName="font-mono"
          preview={(text) => formatModeSymbolic(parseMode(text))}
          onSubmit={(text) => chmod(dialog.side, dialog.entry, requireMode(text))}
          onClose={close}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && close()}
          title={deleteTitle(dialog.entries)}
          description={`This permanently deletes it from ${whereLabel(dialog.side)}, with everything inside any folder. Symbolic links are removed, not what they point to.`}
          confirmLabel="Delete"
          variant="destructive"
          onConfirm={() => remove(dialog.side, dialog.entries)}
          testId="files-delete-confirm"
        />
      )}
      {/* Never over another dialog: a click meant for it could land on Replace. */}
      {conflicted?.conflict && !dialog && (
        <ConfirmDialog
          key={conflicted.id}
          open
          onOpenChange={(open) => {
            if (!open) void resolveConflict(conflicted.id, false);
          }}
          title={`Replace ${conflicted.name}?`}
          description={
            conflicted.conflict.targetIsDir
              ? `The folder ${conflicted.conflict.target} already exists on ${conflictPlace}. Files with the same name are replaced; the others stay.`
              : `${conflicted.conflict.target} already exists on ${conflictPlace} and is replaced by this copy.`
          }
          confirmLabel="Replace"
          variant="destructive"
          onConfirm={() => resolveConflict(conflicted.id, true)}
          testId="files-overwrite-confirm"
        />
      )}
    </>
  );
}
