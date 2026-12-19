import React from "react";
import { ChevronDown } from "lucide-react";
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
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { connectionTextErrors } from "@/lib/connectionLimits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TagInput } from "@/components/ui/tag-input";
import { ChoiceSelect } from "./form/ChoiceSelect";
import { FolderField } from "./form/FolderField";
import { FieldError, invalidAria } from "./ConnectionFormFields";
import { errorMessage } from "@/lib/errors";
import { parseFolderPath } from "@/lib/folders";
import { parsePort } from "@/lib/port";
import { submitWithoutReset } from "@/lib/formSubmit";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { useBulkEditStore } from "@/store/useBulkEditStore";
import { groupMenuItems, runSelectionAction } from "@/services/groupActions";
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
  // Save pressed with nothing ticked: say why nothing happens.
  const [triedEmpty, setTriedEmpty] = React.useState(false);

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
      setTriedEmpty(false);
    }
  }

  const editing = connections.filter((c) => ids?.includes(c.id));
  const toggle = (field: Field, on: boolean) => {
    setTriedEmpty(false);
    setChanged((before) => {
      const next = new Set(before);
      if (on) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  // The tags each connection would have, as `update_connections` makes them
  // and `validate_look_and_args` checks them: the error names the first refused.
  const tagsError = (() => {
    if (!changed.has("addTags") || addTags.length === 0) return null;
    const added = connectionTextErrors({ tags: addTags }).tags;
    if (added) return added;
    const removed = new Set(changed.has("removeTags") ? removeTags.map((t) => t.trim().toLowerCase()) : []);
    for (const c of editing) {
      const kept = (c.tags ?? []).filter((t) => !removed.has(t.trim().toLowerCase()));
      const error = connectionTextErrors({ tags: [...kept, ...addTags] }).tags;
      if (error) return `${c.name}: ${error}`;
    }
    return null;
  })();
  const parsedPort = parsePort(port);
  const portValue = parsedPort.value ?? undefined;
  const folderPath = parseFolderPath(folder);
  // What is wrong with each field ticked, shown under it; Save stays enabled and refuses.
  const fieldErrors: Partial<Record<Field, string>> = {
    credential: changed.has("credential") && !credentialId ? "Pick the credential." : undefined,
    port: changed.has("port") && portValue === undefined ? (parsedPort.error ?? "Type the port.") : undefined,
    addTags: !changed.has("addTags")
      ? undefined
      : addTags.length === 0
        ? "Type a tag to add, or untick Add tags."
        : (tagsError ?? undefined),
    removeTags:
      changed.has("removeTags") && removeTags.length === 0 ? "Type a tag to remove, or untick Remove tags." : undefined,
    folder: changed.has("folder") ? (folderPath.error ?? undefined) : undefined,
  };
  const invalid = Object.values(fieldErrors).some(Boolean);

  const save = async () => {
    if (!ids || busy) return;
    if (changed.size === 0) return setTriedEmpty(true);
    if (invalid) return;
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

  // Anything ticked is a change to lose.
  const guard = useUnsavedChangesGuard(ids !== null && changed.size > 0);
  const { requestClose } = guard;
  const requestCloseDialog = () => requestClose(close);
  useLeaveViewGuard(ids !== null, requestClose, close);

  const shown = credentials.filter((c) => !c.is_private);
  const count = `${editing.length} connection${editing.length === 1 ? "" : "s"}`;
  return (
    <>
      <Dialog open={ids !== null} onOpenChange={(open) => !open && !busy && requestCloseDialog()}>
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
                error={fieldErrors.credential}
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
                {...invalidAria(fieldErrors.port, "bulk-port-error")}
              />
              <FieldError id="bulk-port-error" message={fieldErrors.port} testId="bulk-port-error" />
              <p className="mt-1 text-xs text-muted-foreground">Direct connections only.</p>
            </Changed>
            <Changed field="addTags" label="Add tags" on={changed.has("addTags")} onToggle={toggle}>
              <TagInput
                value={addTags}
                onChange={setAddTags}
                placeholder="Type a tag, then Enter"
                {...invalidAria(fieldErrors.addTags, "bulk-tags-error")}
              />
              <FieldError id="bulk-tags-error" message={fieldErrors.addTags} testId="bulk-tags-error" />
            </Changed>
            <Changed field="removeTags" label="Remove tags" on={changed.has("removeTags")} onToggle={toggle}>
              <TagInput
                value={removeTags}
                onChange={setRemoveTags}
                placeholder="Type a tag, then Enter"
                {...invalidAria(fieldErrors.removeTags, "bulk-remove-tags-error")}
              />
              <FieldError
                id="bulk-remove-tags-error"
                message={fieldErrors.removeTags}
                testId="bulk-remove-tags-error"
              />
            </Changed>
            <Changed field="folder" label="Folder" on={changed.has("folder")} onToggle={toggle}>
              <FolderField value={folder} onChange={setFolder} error={fieldErrors.folder} />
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
          {triedEmpty && changed.size === 0 && (
            <p className="text-xs text-destructive" data-testid="bulk-edit-problem">
              Tick a field to change.
            </p>
          )}
          {error && <ErrorBanner message={error} testId="bulk-edit-error" />}
          <DialogFooter className="shrink-0">
            <Button type="button" variant="outline" disabled={busy} onClick={requestCloseDialog}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="bulk-edit-form"
              disabled={busy}
              aria-busy={busy}
              data-testid="bulk-edit-save"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={guard.confirmOpen}
        onOpenChange={(o) => {
          if (!o) guard.cancelDiscard();
        }}
        title="Discard unsaved changes?"
        description={`You have unsaved changes to ${count}. Discard them and close the form?`}
        confirmLabel="Discard"
        variant="destructive"
        onConfirm={guard.confirmDiscard}
        testId="bulk-edit-discard"
      />
    </>
  );
}

/**
 * Beside the search box while connections are ticked: how many, and one menu
 * of what can be done with all of them, the same as a tag's or a folder's
 * (`GROUP_ACTIONS`). In that row it moves nothing: a bar of its own would push
 * the list down under the pointer at the first tick.
 */
export function SelectionBar() {
  const selected = useConnectionSelectionStore((s) => s.selected);
  const clear = useConnectionSelectionStore((s) => s.clear);
  const connections = useConnectionsStore((s) => s.connections);
  const menu = useContextMenu();
  // Only what is still saved: a deleted row lets go of its pick.
  const picked = connections.filter((c) => selected.has(c.id));
  // One alone has its row's own buttons and menu.
  if (picked.length < 2) return null;
  return (
    <div
      className="flex items-center gap-2 [&>button]:min-w-28"
      role="toolbar"
      aria-label="Selected connections"
      data-testid="connection-selection-bar"
    >
      <span className="text-sm whitespace-nowrap" aria-live="polite">
        {picked.length} selected
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={(e) => menu.openAt(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!menu.state}
        data-testid="selection-actions"
      >
        Actions
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </Button>
      <Button size="sm" variant="outline" onClick={clear} data-testid="selection-clear">
        Clear
      </Button>
      {menu.state && (
        <ContextMenu
          position={menu.state}
          onClose={menu.close}
          ariaLabel="Actions for the selected connections"
          items={groupMenuItems(picked, runSelectionAction, { testPrefix: "selection-menu" })}
          grayUnavailable
        />
      )}
    </div>
  );
}
