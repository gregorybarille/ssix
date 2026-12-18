import React, { useEffect } from "react";
import { History, RotateCcw, Trash2 } from "lucide-react";
import { BackupInfo, BackupReason, RestoreDiff } from "@/types";
import { useBackupsStore } from "@/store/useBackupsStore";
import { errorMessage } from "@/lib/errors";
import { formatSize } from "@/lib/sftp";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ContextMenu, isContextMenuKey, useContextMenu } from "@/components/common/ContextMenu";
import { ErrorBanner } from "@/components/ui/error-banner";
import { RestorePreview } from "./RestorePreview";

const REASON_LABELS: Record<BackupReason, string> = {
  manual: "Manual",
  automatic: "Automatic",
  before_restore: "Before restore",
  before_forget: "Before forget",
  before_import: "Before Git changes",
};

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString();
}

/**
 * The archives in `~/.ssix/backups`, newest first, with "Backup",
 * restore and delete. Restore shows what it would change first; restore and
 * delete always go through a confirm.
 */
export function BackupsList() {
  const { dir, backups, error, fetchBackups, createBackup, restoreBackup, deleteBackup, previewRestore } =
    useBackupsStore();
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  // With what the preview settled about the backup's secrets.
  const [restoring, setRestoring] = React.useState<
    (BackupInfo & { password?: string; keepSecrets: boolean }) | null
  >(null);
  // The backup's master password, once the preview accepted it.
  const [backupPassword, setBackupPassword] = React.useState<string | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<BackupInfo | null>(null);
  const [previewing, setPreviewing] = React.useState<BackupInfo | null>(null);
  const [diff, setDiff] = React.useState<RestoreDiff | null>(null);
  const [diffError, setDiffError] = React.useState<string | null>(null);
  // A row's menu: its two buttons, Restore… then Delete….
  const menu = useContextMenu();
  const [menuFor, setMenuFor] = React.useState<BackupInfo | null>(null);
  // The backup on screen now, for an answer that comes back after it was closed or replaced.
  const shown = React.useRef<BackupInfo | null>(null);

  useEffect(() => {
    shown.current = previewing;
    setDiff(null);
    setDiffError(null);
    setBackupPassword(undefined);
    if (!previewing) return;
    let current = true;
    previewRestore(previewing.name).then(
      (d) => current && setDiff(d),
      (err) => current && setDiffError(errorMessage(err)),
    );
    return () => {
      current = false;
    };
  }, [previewing, previewRestore]);

  useEffect(() => {
    void fetchBackups();
  }, [fetchBackups]);

  const backUpNow = async () => {
    setBusy(true);
    setNotice(null);
    setActionError(null);
    try {
      const created = await createBackup();
      setNotice(`Backed up as ${created.name}.`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmRestore = async () => {
    if (!restoring) return;
    const previous = await restoreBackup(restoring.name, {
      password: restoring.password,
      keepSecrets: restoring.keepSecrets,
    });
    setActionError(null);
    setNotice(
      previous
        ? `Restored the backup from ${formatDate(restoring.created_at)}. What it replaced is saved as ${previous.name}.`
        : `Restored the backup from ${formatDate(restoring.created_at)}.`,
    );
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    await deleteBackup(deleting.name);
    setNotice(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={backUpNow}
          disabled={busy}
          data-testid="backup-create"
        >
          <History aria-hidden="true" className="h-3.5 w-3.5" />
          {busy ? "Backing up…" : "Backup"}
        </Button>
        {notice && (
          <p role="status" className="text-xs text-muted-foreground" data-testid="backup-notice">
            {notice}
          </p>
        )}
      </div>
      {actionError && (
        <p role="alert" className="text-sm text-destructive" data-testid="backup-error">
          {actionError}
        </p>
      )}
      {error && <ErrorBanner message={error} onRetry={fetchBackups} />}
      {dir && (
        <p className="text-xs text-muted-foreground-soft break-all">
          Stored in <code>{dir}</code>
        </p>
      )}

      {backups.length === 0 ? (
        <p className="text-xs text-muted-foreground">No backups yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border" aria-label="Backups">
          {backups.map((backup) => (
            <li
              key={backup.name}
              className="flex items-center justify-between gap-3 px-3 py-2"
              data-testid="backup-row"
              data-name={backup.name}
              data-reason={backup.reason ?? ""}
              onContextMenu={(e) => {
                setMenuFor(backup);
                menu.open(e);
              }}
              // Shift+F10 on its buttons.
              onKeyDown={(e) => {
                if (isContextMenuKey(e)) setMenuFor(backup);
                menu.onKeyDown(e);
              }}
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm">{formatDate(backup.created_at)}</div>
                {backup.error ? (
                  <div className="text-xs text-destructive">{backup.error}</div>
                ) : (
                  <div className="text-xs text-muted-foreground-soft">
                    {backup.reason ? REASON_LABELS[backup.reason] : "Unknown"} ·{" "}
                    {formatSize(backup.size)}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!!backup.error}
                  onClick={() => setPreviewing(backup)}
                  data-testid="backup-restore"
                  aria-label={`Restore the backup from ${formatDate(backup.created_at)}…`}
                >
                  Restore…
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive hover:text-destructive"
                  onClick={() => setDeleting(backup)}
                  data-testid="backup-delete"
                  aria-label={`Delete the backup from ${formatDate(backup.created_at)}…`}
                  title="Delete…"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {menu.state && menuFor && (
        <ContextMenu
          position={menu.state}
          onClose={menu.close}
          ariaLabel={`Actions for the backup from ${formatDate(menuFor.created_at)}`}
          items={[
            {
              label: "Restore…",
              icon: <RotateCcw className="h-3.5 w-3.5" />,
              disabled: !!menuFor.error,
              onClick: () => setPreviewing(menuFor),
              testId: "backup-menu-restore",
            },
            { separator: true },
            {
              label: "Delete…",
              icon: <Trash2 className="h-3.5 w-3.5" />,
              destructive: true,
              onClick: () => setDeleting(menuFor),
              testId: "backup-menu-delete",
            },
          ]}
        />
      )}
      <RestorePreview
        open={!!previewing}
        when={previewing ? formatDate(previewing.created_at) : ""}
        diff={diff}
        error={diffError}
        onOpenChange={(open) => !open && setPreviewing(null)}
        onCheckPassword={async (password) => {
          if (!previewing) return;
          const asked = previewing;
          const checked = await previewRestore(asked.name, password);
          // Another backup's preview, or none: this password and its changes are not for it.
          if (shown.current !== asked) return;
          setBackupPassword(password);
          setDiff(checked);
        }}
        onRestore={() => {
          if (!previewing) return;
          setRestoring({
            ...previewing,
            password: backupPassword,
            keepSecrets: !!diff?.secrets_need_password,
          });
          setPreviewing(null);
        }}
      />
      <ConfirmDialog
        open={!!restoring}
        onOpenChange={(open) => !open && setRestoring(null)}
        title="Restore this backup?"
        description={
          restoring && (
            <>
              Your connections, credentials, settings and known hosts are replaced
              by the ones saved on {formatDate(restoring.created_at)}. What they
              replace is backed up first, so you can restore it from this list.
            </>
          )
        }
        confirmLabel="Restore"
        // It replaces everything you have now (backed up first, but still all of it).
        variant="destructive"
        onConfirm={confirmRestore}
        testId="backup-restore-dialog"
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this backup?"
        description={deleting && <>The backup from {formatDate(deleting.created_at)} is deleted for good.</>}
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={confirmDelete}
        testId="backup-delete-dialog"
      />
    </div>
  );
}
