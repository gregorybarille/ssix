import { useEffect, useState } from "react";
import { Button, BUTTON_ROW } from "../ui/button";
import { cn } from "@/lib/utils";
import { ErrorBanner } from "../ui/error-banner";
import { SectionHeading } from "../ui/field-help";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { errorMessage } from "@/lib/errors";
import { useSecretsStore } from "@/store/useSecretsStore";
import { forgetAllSecrets } from "@/services/secrets";
import type { SecretsStatus } from "@/types";

function where(status: SecretsStatus): string {
  if (status.unreadable) {
    return status.store === "keychain"
      ? "Encrypted, and they cannot be read here: their key is missing from the system keychain, or the file was changed. Restore a backup made under a master password or before encryption, or forget them."
      : "Encrypted, and they cannot be read: the file was changed or damaged. Restore a backup, or forget them.";
  }
  switch (status.store) {
    case "keychain":
      return "Encrypted, with the key in the system keychain.";
    case "password":
      return status.locked
        ? "Encrypted with your master password, and locked until you type it."
        : "Encrypted with your master password.";
    case "plain":
      return status.has_secrets
        ? "In an unencrypted file that any program running as you can read."
        : "No password or key is saved yet.";
  }
}

/** Where the passwords and keys of credentials are kept, and how to change it. */
export function SecuritySection() {
  const { status, error, fetchStatus, useKeychain, openDialog } = useSecretsStore();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" role="group" aria-labelledby="settings-security-heading">
      <SectionHeading
        id="settings-security-heading"
        title="Security"
        helpId="settings-security-desc"
        help="How the passwords, passphrases and private keys saved with your credentials are stored on this computer. Backups keep them encrypted the same way."
      />
      {error && <ErrorBanner message={error} />}
      {error && !status && (
        // A damaged or newer file: forgetting is still the way out.
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-w-28"
          disabled={busy}
          onClick={() => setForgetting(true)}
          aria-label="Forget saved passwords…"
          data-testid="secrets-forget"
        >
          Forget…
        </Button>
      )}
      {status && (
        <>
          <p className="text-sm" role="status" data-testid="secrets-store"
            data-store={status.store}
            data-unreadable={status.unreadable || undefined}
          >
            {where(status)}
          </p>
          {status.store === "password" && !status.locked && !status.unreadable && status.keychain_available && (
            <p className="text-xs text-muted-foreground-soft">
              The system keychain can keep the key instead, so no password is asked.
            </p>
          )}
          {/* Locked, four buttons without icons: past the room, the line scrolls (the padding keeps the focus ring in it). */}
          <div className={cn(BUTTON_ROW, "own-scrollbar -m-1 overflow-x-auto overflow-y-hidden p-1")}>
            {status.locked && (
              <Button
                type="button"
                size="sm"
                onClick={() => openDialog("unlock")}
                data-testid="secrets-unlock"
              >
                Unlock
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || status.locked || status.unreadable}
              onClick={() => openDialog("master-password")}
              title={status.store === "password" ? "Change the master password" : "Use a master password"}
              aria-label={status.store === "password" ? "Change master password…" : "Use a master password…"}
              data-testid="secrets-master-password"
            >
              Password…
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || status.locked || status.unreadable || status.store === "keychain" || !status.keychain_available}
              onClick={() => run(useKeychain)}
              title="Keep the key in the system keychain"
              aria-label="Use the system keychain"
              data-testid="secrets-use-keychain"
            >
              Keychain
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !status.has_secrets}
              onClick={() => setForgetting(true)}
              aria-label="Forget saved passwords…"
              data-testid="secrets-forget"
            >
              Forget…
            </Button>
          </div>
        </>
      )}
      {actionError && (
        <p role="alert" className="text-sm text-destructive break-words" data-testid="secrets-error">
          {actionError}
        </p>
      )}
      <ConfirmDialog
        open={forgetting}
        onOpenChange={setForgetting}
        title="Forget every saved password?"
        description="The passwords, passphrases and private keys saved with your credentials are deleted. The credentials and connections stay: type the passwords again when you connect. A backup is taken first, and older backups keep theirs. Use this when the master password is lost."
        confirmLabel="Forget"
        variant="destructive"
        onConfirm={() => run(forgetAllSecrets)}
        testId="secrets-forget-dialog"
      />
    </div>
  );
}
