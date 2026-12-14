import React from "react";
import { Plus, Trash2 } from "lucide-react";
import { create } from "zustand";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { ErrorBanner } from "./ui/error-banner";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { TagInput } from "./ui/tag-input";
import { Textarea } from "./ui/textarea";
import { ChoiceSelect } from "./connection-form/ChoiceSelect";
import { FolderField } from "./connection-form/FolderField";
import { errorMessage } from "@/lib/errors";
import { parseFolderPath } from "@/lib/folders";
import { submitWithoutReset } from "@/lib/formSubmit";
import { parsePort } from "@/lib/port";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import type { ConnectionInput } from "@/types";

/** Whether the panel is open. */
export const useBulkCreateStore = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** One line of the table: what varies from one connection to the next. */
export interface BulkRow {
  name: string;
  host: string;
  port: string;
  /** Comma or space separated, added to the shared tags. */
  tags: string;
  /** Pasted with more cells than the columns shown: told, not dropped. */
  extra?: boolean;
}

const EMPTY_ROW: BulkRow = { name: "", host: "", port: "", tags: "" };
const ASK = "__ask__";

/** The columns that vary per connection, besides the name and host which always do. */
export interface VaryingColumns {
  port: boolean;
  tags: boolean;
}

/**
 * Rows pasted from a spreadsheet or typed one per line: name, host, then the
 * port and the tags when those vary, separated by tabs, commas or semicolons.
 * A line with only a host takes it as the name too. Blank lines are skipped.
 */
export function parseRows(text: string, varying: VaryingColumns): BulkRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  return lines
    .map((line) =>
      // Cells from a spreadsheet come with tabs, an empty first one included;
      // typed ones with commas or semicolons. A quoted cell loses its quotes.
      (line.includes("\t") ? line.split("\t") : line.split(/[;,]/)).map((cell) =>
        cell.trim().replace(/^"(.*)"$/, "$1"),
      ),
    )
    // A header row copied with the table names its columns.
    .filter((cells, index) => !(index === 0 && /^name$/i.test(cells[0] ?? "") && /^host/i.test(cells[1] ?? "")))
    .map((cells) => {
      const [first = "", second, ...rest] = cells;
      const row: BulkRow = { ...EMPTY_ROW, name: first, host: second ?? first };
      if (varying.port) row.port = rest.shift() ?? "";
      if (varying.tags) row.tags = rest.splice(0).join(" ");
      if (rest.some((cell) => cell !== "")) row.extra = true;
      return row;
    });
}

/** The tags of a cell: separated by commas or spaces. */
function tagsOf(cell: string): string[] {
  return cell.split(/[,\s]+/).map((tag) => tag.trim()).filter(Boolean);
}

/** Why a row cannot be created as typed, if it cannot. */
export function rowError(row: BulkRow, varying: VaryingColumns): string | null {
  if (row.extra) return "More cells than columns: tick Port varies or Tags varies, or remove them";
  if (!row.name.trim()) return "Name is required";
  if (!row.host.trim()) return "Host is required";
  if (varying.port && parsePort(row.port).value === null) {
    return parsePort(row.port).error ?? "Port is required";
  }
  return null;
}

/**
 * Create several direct connections at once: what they share is filled in
 * once (credential, port, tags, folder, login command); what varies is a table,
 * a row per connection: name and host always, port and tags when ticked. Rows
 * can be pasted from a spreadsheet. One save: if a row is refused, nothing is
 * created and the message names the row.
 */
export function BulkCreateDialog() {
  const open = useBulkCreateStore((s) => s.open);
  const setOpen = useBulkCreateStore((s) => s.setOpen);
  const credentials = useCredentialsStore((s) => s.credentials);
  const [credentialId, setCredentialId] = React.useState(ASK);
  const [port, setPort] = React.useState("22");
  const [tags, setTags] = React.useState<string[]>([]);
  const [folder, setFolder] = React.useState("");
  const [login, setLogin] = React.useState("");
  const [varying, setVarying] = React.useState<VaryingColumns>({ port: false, tags: false });
  const [rows, setRows] = React.useState<BulkRow[]>([{ ...EMPTY_ROW }]);
  const [paste, setPaste] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Each opening starts from an empty table.
  const [openedAt, setOpenedAt] = React.useState(open);
  if (open !== openedAt) {
    setOpenedAt(open);
    if (open) {
      setCredentialId(ASK);
      setPort("22");
      setTags([]);
      setFolder("");
      setLogin("");
      setVarying({ port: false, tags: false });
      setRows([{ ...EMPTY_ROW }]);
      setPaste("");
      setError(null);
    }
  }

  const filled = rows.filter((row) => row.name.trim() || row.host.trim());
  const sharedPort = parsePort(port);
  const folderPath = parseFolderPath(folder);
  const firstBad = filled.findIndex((row) => rowError(row, varying));
  const problem =
    filled.length === 0
      ? "Fill in a row."
      : !varying.port && sharedPort.value === null
        ? (sharedPort.error ?? "Port is required")
        : folderPath.error
          ? folderPath.error
          : firstBad >= 0
            ? `Row ${rows.indexOf(filled[firstBad]) + 1}: ${rowError(filled[firstBad], varying)}`
            : null;

  // An edit makes a refused save's message out of date.
  const setRow = (index: number, patch: Partial<BulkRow>) => {
    setError(null);
    setRows((before) => before.map((row, i) => (i === index ? { ...row, ...patch, extra: false } : row)));
  };

  const create = async () => {
    if (problem || busy) return;
    const ask = credentialId === ASK;
    const inputs = filled.map(
      (row): ConnectionInput => ({
        type: "direct",
        name: row.name.trim(),
        host: row.host.trim(),
        port: (varying.port ? parsePort(row.port).value : sharedPort.value) ?? 22,
        credential_id: ask ? undefined : credentialId,
        ask_login: ask || undefined,
        verbosity: 0,
        tags: [...tags, ...(varying.tags ? tagsOf(row.tags) : [])],
        folder: folderPath.path ?? undefined,
        login_command: login.trim() || undefined,
      }),
    );
    setBusy(true);
    setError(null);
    try {
      await useConnectionsStore.getState().addConnections(inputs);
      setOpen(false);
    } catch (e) {
      // The backend counts the rows it got; blank ones were left out of them.
      setError(
        errorMessage(e).replace(/^Row (\d+):/, (whole, n: string) => {
          const row = filled[Number(n) - 1];
          return row ? `Row ${rows.indexOf(row) + 1}:` : whole;
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const shown = credentials.filter((c) => !c.is_private);
  const count = `${filled.length} connection${filled.length === 1 ? "" : "s"}`;
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogContent className="overflow-hidden" data-testid="bulk-create-dialog">
        <DialogHeader>
          <DialogTitle>Create several connections</DialogTitle>
          <DialogDescription>
            Direct connections that share a credential and settings, and differ in name and host,
            and in port or tags if ticked.
          </DialogDescription>
        </DialogHeader>
        <form
          id="bulk-create-form"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto"
          onSubmit={submitWithoutReset(() => void create())}
        >
          <section className="space-y-3" aria-labelledby="bulk-create-shared">
            <h3 id="bulk-create-shared" className="text-sm font-medium">
              Shared by all
            </h3>
            <ChoiceSelect
              id="bulk-create-credential"
              label="Credential"
              testId="bulk-create-credential"
              value={credentialId}
              choices={[
                { value: ASK, label: "Ask when connecting" },
                ...shown.map((c) => ({ value: c.id, label: `${c.name} (${c.username})` })),
              ]}
              onChange={setCredentialId}
            />
            {!varying.port && (
              <div className="space-y-2">
                <Label htmlFor="bulk-create-port">Port</Label>
                <Input
                  id="bulk-create-port"
                  inputMode="numeric"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  data-testid="bulk-create-port"
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="bulk-create-tags">Tags</Label>
              <TagInput id="bulk-create-tags" value={tags} onChange={setTags} placeholder="Type a tag, then Enter" />
            </div>
            <FolderField value={folder} onChange={setFolder} />
            <div className="space-y-2">
              <Label htmlFor="bulk-create-login">Login command</Label>
              <Input id="bulk-create-login" value={login} onChange={(e) => setLogin(e.target.value)} />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="bulk-create-rows">
            <h3 id="bulk-create-rows" className="text-sm font-medium">
              One row per connection
            </h3>
            <div className="flex flex-wrap gap-4">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="bulk-vary-port"
                  checked={varying.port}
                  onCheckedChange={(v) => setVarying((before) => ({ ...before, port: v === true }))}
                  data-testid="bulk-vary-port"
                />
                <Label htmlFor="bulk-vary-port" className="font-normal">
                  Port varies
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="bulk-vary-tags"
                  checked={varying.tags}
                  onCheckedChange={(v) => setVarying((before) => ({ ...before, tags: v === true }))}
                  data-testid="bulk-vary-tags"
                />
                <Label htmlFor="bulk-vary-tags" className="font-normal">
                  Tags vary
                </Label>
              </div>
            </div>
            <table className="w-full text-sm" data-testid="bulk-create-table">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="font-normal">Name</th>
                  <th className="font-normal">Host</th>
                  {varying.port && <th className="font-normal">Port</th>}
                  {varying.tags && <th className="font-normal">Tags</th>}
                  <th>
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index} data-testid="bulk-create-row">
                    <td className="pr-1 py-0.5">
                      <Input
                        aria-label={`Name of row ${index + 1}`}
                        value={row.name}
                        onChange={(e) => setRow(index, { name: e.target.value })}
                      />
                    </td>
                    <td className="pr-1 py-0.5">
                      <Input
                        aria-label={`Host of row ${index + 1}`}
                        value={row.host}
                        onChange={(e) => setRow(index, { host: e.target.value })}
                      />
                    </td>
                    {varying.port && (
                      <td className="pr-1 py-0.5 w-20">
                        <Input
                          aria-label={`Port of row ${index + 1}`}
                          inputMode="numeric"
                          value={row.port}
                          onChange={(e) => setRow(index, { port: e.target.value })}
                        />
                      </td>
                    )}
                    {varying.tags && (
                      <td className="pr-1 py-0.5">
                        <Input
                          aria-label={`Tags of row ${index + 1}`}
                          value={row.tags}
                          onChange={(e) => setRow(index, { tags: e.target.value })}
                        />
                      </td>
                    )}
                    <td className="py-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove row ${index + 1}`}
                        title="Remove row"
                        disabled={rows.length === 1}
                        onClick={() => setRows((before) => before.filter((_, i) => i !== index))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRows((before) => [...before, { ...EMPTY_ROW }])}
              data-testid="bulk-create-add-row"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Row
            </Button>
            <div className="space-y-2">
              <Label htmlFor="bulk-create-paste">Or paste rows</Label>
              <Textarea
                id="bulk-create-paste"
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder={`name, host${varying.port ? ", port" : ""}${varying.tags ? ", tags" : ""} — one per line, or cells from a spreadsheet`}
                spellCheck={false}
                className="h-20 font-mono text-xs"
                data-testid="bulk-create-paste"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!paste.trim()}
                onClick={() => {
                  // Pasted rows take the place of an empty table, or follow what is typed.
                  const pasted = parseRows(paste, varying);
                  setError(null);
                  setRows((before) => [...before.filter((row) => row.name.trim() || row.host.trim()), ...pasted]);
                  setPaste("");
                }}
                data-testid="bulk-create-paste-rows"
              >
                Add these rows
              </Button>
            </div>
          </section>
        </form>
        {problem && filled.length > 0 && (
          <p className="text-xs text-destructive" data-testid="bulk-create-problem">
            {problem}
          </p>
        )}
        {error && <ErrorBanner message={error} testId="bulk-create-error" />}
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="bulk-create-form"
            disabled={!!problem || busy}
            aria-busy={busy}
            data-testid="bulk-create-save"
          >
            Create {count}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
