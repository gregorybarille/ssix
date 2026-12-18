import React from "react";
import { ArrowDownUp, Clipboard, FileInput, FileOutput, FolderOpen, Import, Save } from "lucide-react";
import { Button, HEADER_BUTTON_WHEN_ROOM } from "@/components/ui/button";
import { useTransferPanelStore } from "@/store/useTransferPanelStore";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorBanner } from "@/components/ui/error-banner";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ChoiceSelect } from "./form/ChoiceSelect";
import { ImportDialog } from "./ImportDialog";
import { pickFile, pickSavePath } from "@/lib/dialog";
import { errorMessage } from "@/lib/errors";
import { submitWithoutReset } from "@/lib/formSubmit";
import { KIND_LABELS } from "@/lib/sshTerms";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import {
  applyConnectionsImport,
  exportConnections,
  exportConnectionsToFile,
  previewConnectionsImport,
  readConnectionsExport,
} from "@/store/connectionTransfer";
import type {
  ConnectionImportAction,
  ConnectionsImportPreview,
  ConnectionsImportResult,
  ImportedConnection,
} from "@/types";

const JSON_FILTERS = [{ name: "SSIX connections", extensions: ["json"] }];

/** A tick with its label, as the dialogs here use them. */
function Tick({
  id,
  checked,
  onChange,
  children,
  testId,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} data-testid={testId} />
      <Label htmlFor={id} className="font-normal">
        {children}
      </Label>
    </div>
  );
}

/**
 * Export: tick the connections, choose whether their tags and folders go with
 * them, then copy the JSON or save it as a file. No credential and no secret is
 * in it, whatever is ticked.
 */
export function ExportConnectionsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const connections = useConnectionsStore((s) => s.connections);
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
  const [tags, setTags] = React.useState(true);
  const [folders, setFolders] = React.useState(true);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Every connection ticked each time it opens.
  React.useEffect(() => {
    if (!open) return;
    setTicked(new Set(useConnectionsStore.getState().connections.map((c) => c.id)));
    setMessage(null);
    setError(null);
  }, [open]);

  // In the list's order, and only what is still saved.
  const ids = connections.filter((c) => ticked.has(c.id)).map((c) => c.id);
  const input = { ids, tags, folders };
  const counted = `${ids.length} connection${ids.length === 1 ? "" : "s"}`;

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await action());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string, on: boolean) =>
    setTicked((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="overflow-hidden" data-testid="export-connections-dialog">
        <DialogHeader>
          <DialogTitle>Export connections</DialogTitle>
          <DialogDescription>
            As JSON to import on another computer or keep. No credential, password or key is in
            it: imported connections pick a credential there, or ask for their login.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Tick id="export-tags" checked={tags} onChange={setTags} testId="export-tags">
            Include tags
          </Tick>
          <Tick id="export-folders" checked={folders} onChange={setFolders} testId="export-folders">
            Include folders
          </Tick>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">{counted}</p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={ids.length === connections.length ? "Untick all" : "Tick all"}
            onClick={() =>
              setTicked(
                ids.length === connections.length ? new Set() : new Set(connections.map((c) => c.id)),
              )
            }
          >
            {ids.length === connections.length ? "None" : "All"}
          </Button>
        </div>
        <ul
          className="min-h-0 flex-1 space-y-1.5 overflow-y-auto rounded-md border p-2"
          aria-label="Connections to export"
          data-testid="export-connections-list"
        >
          {connections.map((conn) => {
            const id = `export-${conn.id}`;
            return (
              <li key={conn.id} className="flex items-center gap-2" data-name={conn.name}>
                <Checkbox id={id} checked={ticked.has(conn.id)} onCheckedChange={(v) => toggle(conn.id, v === true)} />
                <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm">
                  {conn.name}
                  <span className="ml-2 text-xs text-muted-foreground">{KIND_LABELS[conn.type]}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {error && <ErrorBanner message={error} testId="export-error" />}
        <p role="status" aria-live="polite" className="text-sm text-success" data-testid="export-result">
          {message}
        </p>
        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={busy || ids.length === 0}
            onClick={() =>
              void run(async () => {
                await copyExport(exportConnections(input));
                return `Copied ${counted} as JSON.`;
              })
            }
            data-testid="export-copy"
          >
            <Clipboard className="h-4 w-4" aria-hidden="true" />
            Copy
          </Button>
          <Button
            type="button"
            disabled={busy || ids.length === 0}
            onClick={() =>
              void run(async () => {
                const path = await pickSavePath({
                  title: "Save the connections",
                  defaultPath: "ssix-connections.json",
                  filters: JSON_FILTERS,
                });
                if (!path) return null;
                await exportConnectionsToFile(input, path);
                return `Saved ${counted} to ${path}.`;
              })
            }
            data-testid="export-save"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const ACTION_CHOICES: { value: ConnectionImportAction; label: string }[] = [
  { value: "add", label: "Import" },
  { value: "copy", label: "Keep both" },
  { value: "replace", label: "Replace" },
  { value: "skip", label: "Skip" },
];

/**
 * A connection already here is skipped unless asked otherwise, and so is one
 * with a warning: it runs a command here, listens for the network, lends the SSH
 * agent or moves a credential; any other is imported.
 */
function defaultAction(item: ImportedConnection): ConnectionImportAction {
  return item.matches || item.warnings.length > 0 ? "skip" : "add";
}

/**
 * Put the export on the clipboard. WebKit lets a page write it only during the
 * click, so where it can the write starts at once with the text still to come.
 */
async function copyExport(text: Promise<string>): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof clipboard?.write === "function" && typeof ClipboardItem !== "undefined") {
    const blob = text.then((json) => new Blob([json], { type: "text/plain" }));
    await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  await clipboard.writeText(await text);
}

const NO_CREDENTIAL = "__ask__";

function resultMessage(result: ConnectionsImportResult): string {
  const parts = [`${result.added} imported`, `${result.replaced} replaced`];
  if (result.skipped.length > 0) parts.push(`${result.skipped.length} not imported`);
  if (result.tag_colors > 0) {
    parts.push(`${result.tag_colors} tag color${result.tag_colors === 1 ? "" : "s"} added`);
  }
  return `${parts.join(", ")}.`;
}

/**
 * Import: paste the JSON or open a file, see each connection with what it
 * matches here, pick per connection Import, Keep both, Replace or Skip (a match
 * starts on Skip), choose the credential they sign in with, then import.
 */
export function ImportConnectionsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const credentials = useCredentialsStore((s) => s.credentials);
  const [text, setText] = React.useState("");
  // The text the preview was read from: Import sends that, never an edit made since.
  const [readText, setReadText] = React.useState("");
  const [preview, setPreview] = React.useState<ConnectionsImportPreview | null>(null);
  const [actions, setActions] = React.useState<ReadonlyMap<number, ConnectionImportAction>>(new Map());
  const [tags, setTags] = React.useState(true);
  const [folders, setFolders] = React.useState(true);
  const [credentialId, setCredentialId] = React.useState(NO_CREDENTIAL);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<ConnectionsImportResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setText("");
    setPreview(null);
    setActions(new Map());
    setCredentialId(NO_CREDENTIAL);
    setError(null);
    setResult(null);
  }, [open]);

  const read = async (json: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setPreview(await previewConnectionsImport(json));
      setReadText(json);
      setActions(new Map());
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const actionOf = (item: ImportedConnection) => actions.get(item.index) ?? defaultAction(item);
  const chosen = preview?.connections.filter((item) => actionOf(item) !== "skip") ?? [];
  const picked = credentialId === NO_CREDENTIAL ? undefined : credentialId;
  // Added through a jump host or SSH server, a connection needs the credential
  // picked here; a replaced one keeps its own.
  const needsPick = (item: ImportedConnection) =>
    item.needs_credential && !picked && (actionOf(item) === "add" || actionOf(item) === "copy");
  const blocked = chosen.filter(needsPick);
  const stale = preview !== null && text !== readText;

  const confirm = async () => {
    // Enter in the form gets here as the greyed-out button would not.
    if (!preview || busy || stale || chosen.length === 0 || blocked.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const imported = await applyConnectionsImport({
        text: readText,
        choices: preview.connections.map((item) => ({ index: item.index, action: actionOf(item) })),
        tags,
        folders,
        credential_id: picked,
      });
      setResult(imported);
      // What was imported now shows as already here.
      setPreview(await previewConnectionsImport(readText));
      setActions(new Map());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = credentials.filter((c) => !c.is_private);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="overflow-hidden" data-testid="import-connections-dialog">
        <DialogHeader>
          <DialogTitle>Import connections</DialogTitle>
          <DialogDescription>
            From an SSIX export. Nothing is saved until you choose Import.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="import-connections-text">Exported JSON</Label>
          <Textarea
            id="import-connections-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='{"format": "ssix-connections", …}'
            spellCheck={false}
            className="h-24 font-mono text-xs"
            data-testid="import-connections-text"
          />
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                const path = await pickFile({ title: "Open an SSIX export", filters: JSON_FILTERS });
                if (!path) return;
                try {
                  const json = await readConnectionsExport(path);
                  setText(json);
                  await read(json);
                } catch (e) {
                  setError(errorMessage(e));
                }
              }}
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              Open…
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !text.trim()}
              onClick={() => void read(text)}
              data-testid="import-connections-read"
            >
              Read
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {error && <ErrorBanner message={error} testId="import-connections-error" />}
          {result && (
            <div role="status" aria-live="polite" className="space-y-1 text-sm" data-testid="import-connections-result">
              <p className="text-success">{resultMessage(result)}</p>
              {result.skipped.map((skip, i) => (
                <p key={i} className="text-xs text-muted-foreground">
                  {skip.name}: {skip.reason}
                </p>
              ))}
            </div>
          )}
          {preview && (
            // A form, so Enter in it imports, as the button does.
            <form
              id="import-connections-form"
              className="space-y-3"
              onSubmit={submitWithoutReset(() => void confirm())}
            >
              <div className="space-y-3">
                <Tick id="import-tags" checked={tags} onChange={setTags} testId="import-connections-tags">
                  Import tags
                </Tick>
                <Tick id="import-folders" checked={folders} onChange={setFolders} testId="import-connections-folders">
                  Import folders
                </Tick>
                <ChoiceSelect
                  id="import-credential"
                  label="Credential"
                  testId="import-connections-credential"
                  value={credentialId}
                  choices={[
                    { value: NO_CREDENTIAL, label: "None: a direct connection asks for its login" },
                    ...shown.map((c) => ({ value: c.id, label: `${c.name} (${c.username})` })),
                  ]}
                  onChange={setCredentialId}
                />
                <p className="text-xs text-muted-foreground">
                  The imported and copied connections sign in with it, through a jump host as well. A
                  replaced connection keeps its own credentials.
                </p>
                {stale && (
                  <p className="text-xs text-destructive" data-testid="import-connections-stale">
                    The JSON changed since it was read: Read it again to import it.
                  </p>
                )}
              </div>
              <p className="text-sm font-medium" id="import-connections-count" data-testid="import-connections-count">
                {chosen.length} of {preview.connections.length} to import
              </p>
              <ul className="space-y-2" aria-label="Connections in the export" data-testid="import-connections-list">
                {preview.connections.map((item) => (
                  <li
                    key={item.index}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-2"
                    data-name={item.name}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{item.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {KIND_LABELS[item.type as keyof typeof KIND_LABELS] ?? item.type} · {item.address}
                        {item.matches &&
                          ` · ${item.matches.by === "name" ? "same name as" : "same place as"} ${item.matches.name}`}
                      </p>
                      {item.warnings.map((warning) => (
                        <p key={warning} className="text-xs text-destructive break-all" data-testid="import-connections-warning">
                          {warning}
                        </p>
                      ))}
                      {needsPick(item) && (
                        <p className="text-xs text-destructive">Needs a credential picked above.</p>
                      )}
                    </div>
                    <Select
                      value={actionOf(item)}
                      onValueChange={(value) =>
                        setActions((before) => new Map(before).set(item.index, value as ConnectionImportAction))
                      }
                    >
                      <SelectTrigger
                        className="w-36"
                        aria-label={`What to do with ${item.name}`}
                        data-testid={`import-connections-action-${item.index}`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACTION_CHOICES.filter((choice) => choice.value !== "replace" || item.matches).map(
                          (choice) => (
                            <SelectItem key={choice.value} value={choice.value} data-name={choice.label}>
                              {choice.label}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </li>
                ))}
              </ul>
            </form>
          )}
        </div>

        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {result ? "Done" : "Cancel"}
          </Button>
          <Button
            type="submit"
            form="import-connections-form"
            disabled={busy || !preview || stale || chosen.length === 0 || blocked.length > 0}
            aria-busy={busy}
            aria-describedby={preview ? "import-connections-count" : undefined}
            data-testid="import-connections-confirm"
          >
            {busy ? "Importing…" : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Connections header's import and export menu: from an SSH config, from an
 * SSIX export, and export. Each opens its panel.
 */
export function ImportExportMenu() {
  const open = useTransferPanelStore((state) => state.open);
  const setOpen = useTransferPanelStore((state) => state.setOpen);
  // The panels close with the view: back in Connections none opens by itself.
  React.useEffect(() => () => useTransferPanelStore.getState().setOpen(null), []);
  const close = (next: boolean) => !next && setOpen(null);
  const none = useConnectionsStore((s) => s.connections.length === 0);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            className={HEADER_BUTTON_WHEN_ROOM}
            title="Import or export connections"
            aria-label="Import or export connections"
            data-testid="import-config-button"
          >
            <ArrowDownUp className="h-4 w-4" aria-hidden="true" />
            <span className="@max-[33rem]:sr-only">Import</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setOpen("config")} data-testid="import-menu-ssh-config">
            <Import className="h-3.5 w-3.5" aria-hidden="true" />
            From an SSH config or another program…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen("json")} data-testid="import-menu-json">
            <FileInput className="h-3.5 w-3.5" aria-hidden="true" />
            From an SSIX export…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={none} onSelect={() => setOpen("export")} data-testid="import-menu-export">
            <FileOutput className="h-3.5 w-3.5" aria-hidden="true" />
            Export connections…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ImportDialog open={open === "config"} onOpenChange={close} />
      <ImportConnectionsDialog open={open === "json"} onOpenChange={close} />
      <ExportConnectionsDialog open={open === "export"} onOpenChange={close} />
    </>
  );
}
