import React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ColorSwatches } from "@/components/ui/color-swatches";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/error-banner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TagInput } from "@/components/ui/tag-input";
import { ChoiceSelect } from "./form/ChoiceSelect";
import { FolderField } from "./form/FolderField";
import { errorMessage } from "@/lib/errors";
import { parseFolderPath } from "@/lib/folders";
import { parsePort } from "@/lib/port";
import { submitWithoutReset } from "@/lib/formSubmit";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useBulkEditStore } from "@/store/useBulkEditStore";
import { groupActionLabel, groupMenuItems, type GroupAction } from "@/services/groupActions";
import { ContextMenu, useContextMenu } from "@/components/common/ContextMenu";
import type { ConnectionsPatch } from "@/types";

// Where it was first: the dialog and its callers share it.
export { useBulkEditStore };

type Field = "credential" | "port" | "addTags" | "removeTags" | "folder" | "color" | "login" | "path";

/** A field and the tick that says it changes; the field is greyed out until ticked. */
function Changed({
  field,
  label,
  on,
  onToggle,
  children,
}: {
  field: Field;
  label: string;
  on: boolean;
  onToggle: (field: Field, on: boolean) => void;
  children: React.ReactNode;
}) {
  const id = `bulk-change-${field}`;
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid={`bulk-field-${field}`}>
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={on} onCheckedChange={(v) => onToggle(field, v === true)} data-testid={id} />
        <Label htmlFor={id}>{label}</Label>
      </div>
      {/* Inert until ticked: what is not ticked is not sent. */}
      <div inert={!on} className={on ? undefined : "opacity-50"}>
        {children}
      </div>
    </div>
  );
}

/**
 * Edit several connections at once: tick each field to change, give its new
 * value, and Save writes it to all of them in one go. What is not ticked stays
 * as each connection has it. One connection refused saves nothing, and the
 * message names it.
 */
export function BulkEditDialog() {
  const ids = useBulkEditStore((s) => s.ids);
  const close = useBulkEditStore((s) => s.close);
  const connections = useConnectionsStore((s) => s.connections);
  const credentials = useCredentialsStore((s) => s.credentials);
  const [changed, setChanged] = React.useState<ReadonlySet<Field>>(new Set());
  const [credentialId, setCredentialId] = React.useState("");
  const [port, setPort] = React.useState("22");
  const [addTags, setAddTags] = React.useState<string[]>([]);
  const [removeTags, setRemoveTags] = React.useState<string[]>([]);
  const [folder, setFolder] = React.useState("");
  const [color, setColor] = React.useState<string | undefined>(undefined);
  const [login, setLogin] = React.useState("");
  const [path, setPath] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Each opening starts with nothing ticked.
  const [openedFor, setOpenedFor] = React.useState(ids);
  if (ids !== openedFor) {
    setOpenedFor(ids);
    if (ids) {
      setChanged(new Set());
      setCredentialId("");
      setPort("22");
      setAddTags([]);
      setRemoveTags([]);
      setFolder("");
      setColor(undefined);
      setLogin("");
      setPath("");
      setError(null);
    }
  }

  const editing = connections.filter((c) => ids?.includes(c.id));
  const toggle = (field: Field, on: boolean) =>
    setChanged((before) => {
      const next = new Set(before);
      if (on) next.add(field);
      else next.delete(field);
      return next;
    });

  const parsedPort = parsePort(port);
  const portValue = parsedPort.value ?? undefined;
  const folderPath = parseFolderPath(folder);
  const problem =
    changed.size === 0
      ? "Tick a field to change."
      : changed.has("addTags") && addTags.length === 0
        ? "Type a tag to add, or untick Add tags."
        : changed.has("removeTags") && removeTags.length === 0
          ? "Type a tag to remove, or untick Remove tags."
          : changed.has("credential") && !credentialId
        ? "Pick the credential."
        : changed.has("port") && portValue === undefined
          ? (parsedPort.error ?? "Type the port.")
          : changed.has("folder") && folderPath.error
            ? folderPath.error
            : null;

  const save = async () => {
    if (!ids || problem || busy) return;
    const patch: ConnectionsPatch = {};
    if (changed.has("credential")) patch.credential_id = credentialId;
    if (changed.has("port") && portValue !== undefined) patch.port = portValue;
    if (changed.has("addTags")) patch.add_tags = addTags;
    if (changed.has("removeTags")) patch.remove_tags = removeTags;
    if (changed.has("folder")) patch.folder = folderPath.path ?? "";
    if (changed.has("color")) patch.color = color ?? "";
    if (changed.has("login")) patch.login_command = login;
    if (changed.has("path")) patch.remote_path = path;
    setBusy(true);
    setError(null);
    try {
      await useConnectionsStore.getState().updateConnections(ids, patch);
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = credentials.filter((c) => !c.is_private);
  const count = `${editing.length} connection${editing.length === 1 ? "" : "s"}`;
  return (
    <Dialog open={ids !== null} onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="overflow-hidden" data-testid="bulk-edit-dialog">
        <DialogHeader>
          <DialogTitle>Edit {count}</DialogTitle>
          <DialogDescription>
            Tick what to change: it is set on all of them. Everything else stays as each one has it.
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground truncate" data-testid="bulk-edit-names">
          {editing.map((c) => c.name).join(", ")}
        </p>
        <form
          id="bulk-edit-form"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto"
          onSubmit={submitWithoutReset(() => void save())}
        >
          <Changed field="credential" label="Credential" on={changed.has("credential")} onToggle={toggle}>
            <ChoiceSelect
              id="bulk-credential"
              label="Signs in with"
              testId="bulk-credential"
              value={credentialId}
              choices={shown.map((c) => ({ value: c.id, label: `${c.name} (${c.username})` }))}
              onChange={setCredentialId}
              help="A direct connection's, and a jump host's target. A port forward keeps its own."
            />
          </Changed>
          <Changed field="port" label="Port" on={changed.has("port")} onToggle={toggle}>
            <Input
              aria-label="Port"
              inputMode="numeric"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              data-testid="bulk-port"
            />
            <p className="mt-1 text-xs text-muted-foreground">Direct connections only.</p>
          </Changed>
          <Changed field="addTags" label="Add tags" on={changed.has("addTags")} onToggle={toggle}>
            <TagInput value={addTags} onChange={setAddTags} placeholder="Type a tag, then Enter" />
          </Changed>
          <Changed field="removeTags" label="Remove tags" on={changed.has("removeTags")} onToggle={toggle}>
            <TagInput value={removeTags} onChange={setRemoveTags} placeholder="Type a tag, then Enter" />
          </Changed>
          <Changed field="folder" label="Folder" on={changed.has("folder")} onToggle={toggle}>
            <FolderField value={folder} onChange={setFolder} />
          </Changed>
          <Changed field="color" label="Color" on={changed.has("color")} onToggle={toggle}>
            <ColorSwatches value={color} onChange={setColor} aria-label="Color" />
          </Changed>
          <Changed field="login" label="Login command" on={changed.has("login")} onToggle={toggle}>
            <Input
              aria-label="Login command"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              placeholder="Empty: none"
            />
          </Changed>
          <Changed field="path" label="Remote folder" on={changed.has("path")} onToggle={toggle}>
            <Input
              aria-label="Remote folder"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="Empty: the login folder"
            />
          </Changed>
        </form>
        {/* Why Save is greyed out: a disabled button shows no hint. */}
        {problem && changed.size > 0 && (
          <p className="text-xs text-destructive" data-testid="bulk-edit-problem">
            {problem}
          </p>
        )}
        {error && <ErrorBanner message={error} testId="bulk-edit-error" />}
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="bulk-edit-form"
            disabled={!!problem || busy}
            aria-busy={busy}
            data-testid="bulk-edit-save"
          >
            Save {count}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** In the bar's ⋯ menu: the rest of the actions every group of connections has. */
const MORE_SELECTION_ACTIONS: readonly GroupAction[] = ["broadcast", "scp", "command", "script", "copy-ssh"];

/**
 * Above the list while rows are picked (Ctrl/Cmd-click, Shift-click, or a click
 * in Select mode): how many, and what can be done with all of them. The same
 * actions as a tag's or a folder's menu (`GROUP_ACTIONS`): the usual four as
 * buttons, the rest under ⋯.
 */
export function SelectionBar({
  onAction,
  tags = false,
}: {
  onAction: (action: GroupAction) => void;
  /** The Tag groups layout, where a click picks a tag's connections. */
  tags?: boolean;
}) {
  const selected = useConnectionSelectionStore((s) => s.selected);
  const clear = useConnectionSelectionStore((s) => s.clear);
  const selecting = useConnectionSelectionStore((s) => s.selecting);
  const setSelecting = useConnectionSelectionStore((s) => s.setSelecting);
  const connections = useConnectionsStore((s) => s.connections);
  const more = useContextMenu();
  // Only what is still saved: a deleted row lets go of its pick.
  const picked = connections.filter((c) => selected.has(c.id));
  if (picked.length === 0 && !selecting) return null;
  const none = picked.length === 0;
  const button = (action: GroupAction, testId: string, run = () => onAction(action)) => (
    <Button size="sm" variant="outline" onClick={run} disabled={none} data-testid={testId}>
      {action === "edit" ? "Edit…" : action === "delete" ? "Delete…" : groupActionLabel(action)}
    </Button>
  );
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-border bg-accent/40 px-6 py-2"
      role="toolbar"
      aria-label="Selected connections"
      data-testid="connection-selection-bar"
    >
      <span className="mr-auto text-sm" aria-live="polite">
        {none
          ? tags
            ? "Click tags to select their connections"
            : "Click connections to select them"
          : `${picked.length} selected`}
      </span>
      {button("connect", "selection-connect")}
      {button("disconnect", "selection-disconnect")}
      {button("edit", "selection-edit", () => useBulkEditStore.getState().open(picked.map((c) => c.id)))}
      {button("delete", "selection-delete")}
      <Button
        size="sm"
        variant="outline"
        disabled={none}
        onClick={(e) => more.openAt(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!more.state}
        data-testid="selection-more"
      >
        More…
      </Button>
      {!none && (
        <Button size="sm" variant="ghost" onClick={clear} data-testid="selection-clear">
          Clear
        </Button>
      )}
      {selecting && (
        <Button size="sm" variant="ghost" onClick={() => setSelecting(false)} data-testid="selection-done">
          Done
        </Button>
      )}
      {more.state && (
        <ContextMenu
          position={more.state}
          onClose={more.close}
          ariaLabel="More actions for the selected connections"
          items={groupMenuItems(picked, onAction, { testPrefix: "selection-menu", only: MORE_SELECTION_ACTIONS })}
        />
      )}
    </div>
  );
}
