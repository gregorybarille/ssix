import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { Input } from "../ui/input";
import { errorMessage } from "@/lib/errors";
import { requireFree, requireMode, requireName } from "@/lib/fileNames";
import { formatModeOctal, formatModeSymbolic, parseMode } from "@/lib/sftp";
import { useSftpStore, type PaneSide } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

/** Which value of a row is being changed in place. */
export type RowFieldKind = "rename" | "chmod";

/** The pane's list a field is in. */
const listOf = (field: HTMLElement | null) => field?.closest<HTMLElement>('[role="list"]') ?? null;

/** What a press or a click in the field must not do to the row around it: select, drag, open. */
const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * A row's name or mode, changed where it is shown. Enter applies, Escape puts
 * it back; leaving the field without a change also puts it back, and leaving it
 * with one keeps it open, so a stray click neither loses nor applies what was
 * typed. A refusal shows under the field, which stays open.
 */
export function RowField({
  kind,
  side,
  entry,
  focusRow,
}: {
  kind: RowFieldKind;
  side: PaneSide;
  entry: FileEntry;
  /** Gives the keyboard to the row of that name; false when the list has none. */
  focusRow: (name: string) => boolean;
}) {
  const initial = kind === "rename" ? entry.name : formatModeOctal(entry.mode);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const prefix = kind === "rename" ? "files-rename" : "files-chmod";

  useEffect(() => {
    // After the menu that asked for it has put focus back where it was.
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      if (kind === "rename") {
        // The name without its extension, as file managers do.
        const dot = entry.name.lastIndexOf(".");
        inputRef.current?.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
      } else {
        inputRef.current?.select();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [kind, entry.name]);

  /**
   * Back to the row, under its new name if it has one, for the keys to go on from there.
   * `list` is taken before a rename: the list it refreshes no longer holds this field.
   * Without `list` (a blur) the focus stays where the user put it.
   */
  const close = (name = entry.name, list: HTMLElement | null = null) => {
    const row = inputRef.current?.closest<HTMLElement>('[role="listitem"]');
    const { dialog, setDialog } = useSftpStore.getState();
    // Only this field: a slow change must not close what was opened meanwhile.
    if (dialog?.kind === kind && dialog.entry.path === entry.path) setDialog(null);
    if (!list) return;
    // Once the list has drawn the row again: a renamed one is a new element.
    setTimeout(() => {
      if (!focusRow(name)) (row?.isConnected ? row : list).focus();
    }, 0);
  };

  const apply = async () => {
    if (busy) return;
    const { rename, chmod } = useSftpStore.getState();
    const list = listOf(inputRef.current);
    try {
      setBusy(true);
      if (kind === "rename") {
        // Unchanged: nothing to do, and a rename onto itself could fail.
        if (value !== entry.name) {
          const name = requireFree(requireName(value, side), useSftpStore.getState()[side].entries);
          await rename(side, entry, name);
        }
      } else {
        await chmod(side, entry, requireMode(value));
      }
      close(kind === "rename" ? value : entry.name, list);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const errorId = `${prefix}-error`;
  const previewId = `${prefix}-preview`;
  return (
    <span
      className="flex min-w-0 flex-1 flex-col"
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    >
      {/* As high as the row with its padding, so the rows under it stay where they are. */}
      <span className="-my-1 flex min-w-0 items-center gap-2">
        <Input
          ref={inputRef}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(undefined);
          }}
          onKeyDown={(event) => {
            // The row's keys (Enter opens, Delete deletes, F2…) are not for a field being typed in.
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              void apply();
            } else if (event.key === "Escape") {
              event.preventDefault();
              // A change already sent cannot be taken back: its outcome still shows here.
              if (!busy) close(entry.name, listOf(inputRef.current));
            }
          }}
          onBlur={() => !busy && value === initial && close()}
          // Not `disabled`: a disabled field loses the focus, and could not take it back after a refusal.
          readOnly={busy}
          aria-busy={busy || undefined}
          // Neither a name nor a mode can be left empty.
          aria-required="true"
          aria-label={kind === "rename" ? `New name for ${entry.name}` : `Mode of ${entry.name}, in octal`}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error && errorId, kind === "chmod" && previewId].filter(Boolean).join(" ") || undefined}
          spellCheck={false}
          autoComplete="off"
          className={kind === "rename" ? "h-6 min-w-0 flex-1 px-1.5 text-xs" : "h-6 w-16 px-1.5 font-mono text-xs"}
          data-testid={`${prefix}-input`}
        />
        {kind === "chmod" && (
          <span id={previewId} className="font-mono text-muted-foreground" data-testid={previewId}>
            {formatModeSymbolic(parseMode(value))}
          </span>
        )}
      </span>
      {error && (
        <span id={errorId} role="alert" className="mt-0.5 whitespace-normal text-destructive" data-testid={errorId}>
          {error}
        </span>
      )}
    </span>
  );
}
