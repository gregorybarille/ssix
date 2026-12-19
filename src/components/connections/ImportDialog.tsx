import React from "react";
import { FileSearch, FolderOpen } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBanner } from "@/components/ui/error-banner";
import { FieldError, invalidAria } from "./ConnectionFormFields";
import { FieldLabel } from "@/components/ui/field-help";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { pickFile, pickPaths } from "@/lib/dialog";
import { errorMessage } from "@/lib/errors";
import { submitWithoutReset } from "@/lib/formSubmit";
import {
  IMPORT_SOURCE_ORDER,
  IMPORT_SOURCES,
  importPathError,
  type PickKind,
} from "@/lib/importSources";
import { KIND_LABELS } from "@/lib/sshTerms";
import { cn } from "@/lib/utils";
import { useImportStore, type ImportRequest } from "@/store/useImportStore";
import type {
  ImportCredentialPlan,
  ImportItem,
  ImportPreview,
  ImportResult,
  ImportSkip,
  ImportSkipCategory,
  ImportSource,
} from "@/types";

const DEFAULT_CONFIG_PATH = "~/.ssh/config";

const SKIP_LABELS: Record<ImportSkipCategory, string> = {
  pattern: "Pattern",
  already_imported: "Already imported",
  name_clash: "Name clash",
  duplicate: "Duplicate",
  unsupported: "Not supported",
  invalid: "Invalid",
};

/** Name clashes come first: they are the one skip that may need action. */
const SKIP_ORDER: ImportSkipCategory[] = [
  "name_clash",
  "invalid",
  "unsupported",
  "duplicate",
  "already_imported",
  "pattern",
];

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function resultMessage(result: ImportResult): string {
  const connections = pluralize(result.connections.length, "connection");
  const credentials = result.credentials.length;
  return credentials > 0
    ? `Imported ${connections} and ${pluralize(credentials, "credential")}.`
    : `Imported ${connections}.`;
}

function credentialLine(credential: ImportCredentialPlan): string {
  if (credential.password) {
    return `${credential.role}: ${credential.username}, with the password from the file, for this connection only`;
  }
  const auth = credential.private_key_path ?? "keys from the SSH agent";
  const origin = credential.exists ? "existing" : "new";
  return `${credential.role}: ${credential.name} (${origin}), ${auth}`;
}

// Memoized with a toggle shared by every row: a tick redraws only its own row.
const ImportItemRow = React.memo(function ImportItemRow({
  item,
  checked,
  onToggle,
}: {
  item: ImportItem;
  checked: boolean;
  onToggle: (item: ImportItem, checked: boolean) => void;
}) {
  const checkboxId = `import-item-${item.key}`;
  return (
    <li
      className="flex items-start gap-3 rounded-md border border-border p-3"
      data-testid="import-item"
      data-name={item.name}
    >
      <Checkbox
        id={checkboxId}
        checked={checked}
        onCheckedChange={(value) => onToggle(item, value === true)}
        className="mt-0.5"
        data-testid="import-item-checkbox"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={checkboxId} className="break-all font-medium">
            {item.name}
          </Label>
          <Badge variant="secondary">{KIND_LABELS[item.type]}</Badge>
        </div>
        <p className="break-words text-sm text-muted-foreground">{item.target}</p>
        {item.credentials.map((credential) => (
          <p key={credential.role} className="break-all text-xs text-muted-foreground">
            {credentialLine(credential)}
          </p>
        ))}
        {item.proxy_command && (
          <p className="break-all text-xs text-muted-foreground">
            Runs this local command on connect:{" "}
            <code className="font-mono text-foreground">{item.proxy_command}</code>
          </p>
        )}
        {item.login_command && (
          <p className="break-all text-xs text-muted-foreground">
            Runs this command on the host at each sign-in:{" "}
            <code className="whitespace-pre-wrap font-mono text-foreground">{item.login_command}</code>
          </p>
        )}
        {item.notes.map((note) => (
          <p key={note} className="text-xs text-muted-foreground">
            {note}
          </p>
        ))}
        <p className="text-xs text-muted-foreground-soft">{item.source}</p>
      </div>
    </li>
  );
});

function SkipRow({ skip }: { skip: ImportSkip }) {
  return (
    <li
      className="space-y-1 rounded-md border border-border p-3"
      data-testid="import-skip"
      data-name={skip.name}
      data-category={skip.category}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all text-sm font-medium">{skip.name}</span>
        <Badge variant={skip.category === "name_clash" ? "destructive" : "outline"}>
          {SKIP_LABELS[skip.category]}
        </Badge>
      </div>
      <p className="break-words text-xs text-muted-foreground">{skip.reason}</p>
      <p className="text-xs text-muted-foreground-soft">{skip.source}</p>
    </li>
  );
}

function PreviewSections({
  preview,
  isPicked,
  onToggle,
  onToggleAll,
}: {
  preview: ImportPreview;
  isPicked: (item: ImportItem) => boolean;
  onToggle: (item: ImportItem, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
}) {
  const pickedCount = preview.items.filter(isPicked).length;
  const allState =
    pickedCount === preview.items.length ? true : pickedCount === 0 ? false : "indeterminate";
  const skipped = SKIP_ORDER.flatMap((category) =>
    preview.skipped.filter((skip) => skip.category === category),
  );
  return (
    <>
      <p className="break-all text-xs text-muted-foreground-soft" data-testid="import-files">
        Read: {preview.files.join(", ")}
      </p>
      <section className="space-y-2" aria-labelledby="import-items-heading">
        <div className="flex items-center gap-2">
          {preview.items.length > 0 && (
            <Checkbox
              checked={allState}
              onCheckedChange={(value) => onToggleAll(value === true)}
              aria-label="Select every host"
              data-testid="import-select-all"
            />
          )}
          <h3 id="import-items-heading" className="text-sm font-semibold">
            Can be created ({preview.items.length})
          </h3>
          {/* How many the Import button will create: the button itself keeps one short word. */}
          {preview.items.length > 0 && (
            <span id="import-picked" className="ml-auto text-xs text-muted-foreground" data-testid="import-picked">
              {pickedCount} of {preview.items.length} ticked
            </span>
          )}
        </div>
        {preview.items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="import-nothing">
            Nothing new to import from this file.
          </p>
        ) : (
          <ul className="space-y-2">
            {preview.items.map((item) => (
              <ImportItemRow
                key={item.key}
                item={item}
                checked={isPicked(item)}
                onToggle={onToggle}
              />
            ))}
          </ul>
        )}
      </section>
      {skipped.length > 0 && (
        <section className="space-y-2" aria-labelledby="import-skipped-heading">
          <h3 id="import-skipped-heading" className="text-sm font-semibold">
            Skipped ({skipped.length})
          </h3>
          <ul className="space-y-2">
            {/* Two skips can be alike (Tabby profiles of one name); the list never reorders. */}
            {skipped.map((skip, index) => (
              <SkipRow key={index} skip={skip} />
            ))}
          </ul>
        </section>
      )}
      {preview.notices.length > 0 && (
        <section className="space-y-2" aria-labelledby="import-notices-heading">
          <h3 id="import-notices-heading" className="text-sm font-semibold">
            Passed over ({preview.notices.length})
          </h3>
          <ul className="space-y-1">
            {preview.notices.map((notice, index) => (
              <li
                key={index}
                className="break-words text-xs text-muted-foreground"
                data-testid="import-notice"
              >
                <span className="text-muted-foreground-soft">{notice.source}</span>{" "}
                {notice.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** What a Browse button says it picks. */
function browseLabel(source: ImportSource, kind: PickKind): string {
  if (source === "ssh_config") return "Browse for an SSH config file";
  return `Browse for a ${IMPORT_SOURCES[source].label} ${kind}`;
}

/** The source choice, as chips: one program at a time. */
function SourceChoice({
  value,
  disabled,
  onChange,
}: {
  value: ImportSource;
  disabled: boolean;
  onChange: (source: ImportSource) => void;
}) {
  return (
    <div className="space-y-2">
      <Label id="import-source-label">Import from</Label>
      <RadioGroup
        aria-labelledby="import-source-label"
        value={value}
        onValueChange={(next) => onChange(next as ImportSource)}
        className="flex flex-wrap gap-2"
        disabled={disabled}
        data-testid="import-source"
      >
        {IMPORT_SOURCE_ORDER.map((source) => (
          <RadioGroupItem
            key={source}
            value={source}
            className={cn(
              "rounded-md border px-3 py-1 text-sm transition-colors",
              "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
              "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
            )}
            data-testid={`import-source-${source}`}
          >
            {IMPORT_SOURCES[source].label}
          </RadioGroupItem>
        ))}
      </RadioGroup>
    </div>
  );
}

/**
 * Preview of an import from an OpenSSH config or another program's saved
 * sessions, in the side panel: what would be created, what was skipped and
 * why. Reading the file writes nothing; only the Import button stores
 * anything, and only the rows left ticked.
 */
export function ImportDialog({ open, onOpenChange }: ImportDialogProps) {
  const { preview, isLoading, isApplying, error, loadPreview, applyImport, usualPath, reset } =
    useImportStore(
      useShallow((s) => ({
        preview: s.preview,
        isLoading: s.isLoading,
        isApplying: s.isApplying,
        error: s.error,
        loadPreview: s.loadPreview,
        applyImport: s.applyImport,
        usualPath: s.usualPath,
        reset: s.reset,
      })),
    );
  const [source, setSource] = React.useState<ImportSource>("ssh_config");
  const [path, setPath] = React.useState(DEFAULT_CONFIG_PATH);
  const [pathError, setPathError] = React.useState<string>();
  const [importPasswords, setImportPasswords] = React.useState(false);
  // Only what the user changed: every other row keeps the backend's default,
  // and a preview loaded again keeps these.
  const [ticks, setTicks] = React.useState<ReadonlyMap<string, boolean>>(new Map());
  const [applyError, setApplyError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<ImportResult | null>(null);
  // Moves on when the panel closes, or another source is chosen: an answer
  // still running then has nothing to say to whatever is on screen when it ends.
  const session = React.useRef(0);
  // Typed or picked since the source was chosen: the usual path, found later, leaves it alone.
  const pathChosen = React.useRef(false);
  const info = IMPORT_SOURCES[source];

  React.useEffect(() => {
    if (!open) return;
    setSource("ssh_config");
    setPath(DEFAULT_CONFIG_PATH);
    setPathError(undefined);
    setImportPasswords(false);
    setTicks(new Map());
    setApplyError(null);
    setResult(null);
    void loadPreview({ path: DEFAULT_CONFIG_PATH, source: "ssh_config", importPasswords: false });
    return () => {
      session.current += 1;
      reset();
    };
  }, [open, loadPreview, reset]);

  const load = (request: Partial<ImportRequest> = {}) => {
    setApplyError(null);
    setResult(null);
    void loadPreview({ path, source, importPasswords, ...request });
  };

  const chooseSource = async (next: ImportSource) => {
    const asked = ++session.current;
    pathChosen.current = false;
    setSource(next);
    setPathError(undefined);
    setImportPasswords(false);
    setTicks(new Map());
    setApplyError(null);
    setResult(null);
    reset();
    const usual = next === "ssh_config" ? DEFAULT_CONFIG_PATH : await usualPath(next);
    if (asked !== session.current || pathChosen.current) return;
    setPath(usual ?? "");
    if (usual) void loadPreview({ path: usual, source: next, importPasswords: false });
  };

  const browse = async (kind: PickKind) => {
    const asked = session.current;
    const title = browseLabel(source, kind).replace("Browse for", "Select");
    const chosen =
      kind === "folder"
        ? ((await pickPaths({ title, directory: true }))[0] ?? null)
        : await pickFile({ title });
    // Another source chosen meanwhile: this pick was for the one before.
    if (chosen && asked === session.current) {
      pathChosen.current = true;
      setPath(chosen);
      setPathError(undefined);
      load({ path: chosen });
    }
  };

  const isPicked = (item: ImportItem) => ticks.get(item.key) ?? item.preselected;
  const picked = preview?.items.filter(isPicked) ?? [];

  const setChecked = (items: ImportItem[], checked: boolean) => {
    setTicks((current) => {
      const next = new Map(current);
      for (const item of items) next.set(item.key, checked);
      return next;
    });
  };

  const toggleItem = useLatestCallback((item: ImportItem, checked: boolean) =>
    setChecked([item], checked),
  );

  const confirm = async () => {
    if (!preview) return;
    const started = session.current;
    setApplyError(null);
    setResult(null);
    // The file on screen, even if the path box has been edited since.
    const shown: ImportRequest = { path: preview.path, source, importPasswords };
    try {
      const imported = await applyImport(
        shown,
        picked.map((item) => item.key),
      );
      if (started !== session.current) return;
      setResult(imported);
    } catch (err) {
      if (started !== session.current) return;
      setApplyError(errorMessage(err));
    }
    // Either way the preview is out of date: what was imported now shows as
    // already imported, and a refused import shows what changed.
    await loadPreview(shown);
  };

  const pathLabel =
    source === "ssh_config" ? "Config file" : info.pick.length > 1 ? "File or folder" : "File";
  const where = info.registryKey ? `${info.where} ${info.registryKey}` : info.where;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // An import under way cannot be stopped, so nothing may suggest it can.
        if (next || !isApplying) onOpenChange(next);
      }}
    >
      <DialogContent className="overflow-hidden" data-testid="import-dialog">
        <DialogHeader>
          <DialogTitle>Import connections</DialogTitle>
          <DialogDescription>
            Hosts of an OpenSSH config, or sessions saved by another program, become connections.
            Nothing is saved until you choose Import, and existing connections are never changed.
          </DialogDescription>
        </DialogHeader>
        <SourceChoice
          value={source}
          disabled={isApplying}
          onChange={(next) => void chooseSource(next)}
        />
        <form
          className="space-y-2"
          onSubmit={submitWithoutReset(() => {
            const problem = importPathError(path, source);
            setPathError(problem);
            if (!problem) load();
          })}
        >
          <FieldLabel htmlFor="import-path" help={where} helpId="import-path-help">
            {pathLabel}
          </FieldLabel>
          <div className="flex gap-2">
            <Input
              id="import-path"
              value={path}
              onChange={(event) => {
                pathChosen.current = true;
                setPath(event.target.value);
                setPathError(undefined);
              }}
              placeholder={source === "ssh_config" ? DEFAULT_CONFIG_PATH : info.registryKey}
              className="placeholder:text-placeholder"
              spellCheck={false}
              data-testid="import-path"
              {...invalidAria(pathError, "import-path-error")}
            />
            {info.pick.map((kind) => (
              <Button
                key={kind}
                type="button"
                variant="outline"
                size="icon"
                aria-label={browseLabel(source, kind)}
                title={browseLabel(source, kind)}
                disabled={isApplying}
                onClick={() => void browse(kind)}
                data-testid={`import-browse-${kind}`}
              >
                {kind === "folder" ? (
                  <FolderOpen className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <FileSearch className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            ))}
            <Button
              type="submit"
              variant="outline"
              disabled={isLoading || isApplying}
              data-testid="import-load"
            >
              Read
            </Button>
          </div>
          <FieldError id="import-path-error" message={pathError} testId="import-path-error" />
        </form>
        {(preview?.password_import || importPasswords) && (
          <div className="flex items-center gap-2">
            <Checkbox
              id="import-passwords"
              checked={importPasswords}
              disabled={isLoading || isApplying}
              onCheckedChange={(value) => {
                const next = value === true;
                setImportPasswords(next);
                load({ path: preview?.path ?? path, importPasswords: next });
              }}
              data-testid="import-passwords"
            />
            <FieldLabel
              htmlFor="import-passwords"
              help="Each password is saved encrypted, like any password in SSIX, in a credential of its connection's own."
              helpId="import-passwords-help"
            >
              Import passwords
            </FieldLabel>
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto" data-testid="import-preview">
          {error && (
            <ErrorBanner
              message={`Could not read it: ${error}`}
              onRetry={() => load()}
              testId="import-load-error"
            />
          )}
          {applyError && <ErrorBanner message={applyError} testId="import-apply-error" />}
          {result && (
            <p
              role="status"
              aria-live="polite"
              className="rounded-md bg-success/10 px-3 py-2 text-sm text-success"
              data-testid="import-result"
            >
              {resultMessage(result)}
            </p>
          )}
          {isLoading && !preview && (
            <p role="status" className="text-sm text-muted-foreground">
              Reading…
            </p>
          )}
          {preview && (
            <PreviewSections
              preview={preview}
              isPicked={isPicked}
              onToggle={toggleItem}
              onToggleAll={(checked) => setChecked(preview.items, checked)}
            />
          )}
        </div>

        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={isApplying}
            onClick={() => onOpenChange(false)}
            data-testid="import-close"
          >
            {result ? "Done" : "Cancel"}
          </Button>
          <Button
            type="button"
            disabled={isLoading || isApplying || picked.length === 0}
            aria-busy={isLoading || isApplying}
            // The count it imports, which its one word no longer says.
            aria-describedby="import-picked"
            onClick={() => void confirm()}
            data-testid="import-confirm"
          >
            {isApplying ? "Importing…" : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
