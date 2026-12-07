import { useActionState, useEffect, useState } from "react";
import type { ChangeKind, ItemChange, RestoreDiff } from "@/types";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { PasswordInput } from "./ui/password-input";
import { errorMessage } from "@/lib/errors";
import { submitWithoutReset } from "@/lib/formSubmit";
import { Badge } from "./ui/badge";
import { ErrorBanner } from "./ui/error-banner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const LIST_LABELS: Record<string, string> = {
  connections: "Connections",
  credentials: "Credentials",
  scripts: "Scripts",
  snippets: "Snippets",
  settings: "Settings",
};

const CHANGE_LABELS: Record<ChangeKind, string> = {
  added: "Comes back",
  removed: "Removed",
  changed: "Changed",
};

function groupByList(items: ItemChange[]): [string, ItemChange[]][] {
  const groups = new Map<string, ItemChange[]>();
  for (const item of items) groups.set(item.list, [...(groups.get(item.list) ?? []), item]);
  return [...groups];
}

function Item({ item }: { item: ItemChange }) {
  return (
    <li className="space-y-1 py-1.5" data-testid="restore-preview-item"
      data-name={item.name}
      data-change={item.change}>
      <div className="flex items-center gap-2 text-sm">
        <Badge variant={item.change === "removed" ? "destructive" : "secondary"}>
          {CHANGE_LABELS[item.change]}
        </Badge>
        <span className="truncate">{item.name}</span>
      </div>
      {item.fields.length > 0 && (
        <dl className="ml-2 space-y-0.5 text-xs">
          {item.fields.map((f) => (
            <div key={f.field} className="flex flex-wrap gap-x-1.5">
              <dt className="font-mono text-muted-foreground">{f.field}</dt>
              <dd className="break-all">
                {f.secret ? (
                  <span className="text-muted-foreground">changed</span>
                ) : (
                  <>
                    <span className="text-muted-foreground-soft line-through">{f.now ?? "not set"}</span>
                    {" → "}
                    <span>{f.restored ?? "not set"}</span>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** The master password a backup's secrets were saved under, checked by a new preview. */
function BackupPassword({
  password,
  setPassword,
  onCheck,
}: {
  password: string;
  setPassword: (password: string) => void;
  onCheck: (password: string) => Promise<void>;
}) {
  const [error, check, checking] = useActionState<string | null>(async () => {
    if (password === "") return "Type the backup's master password.";
    try {
      await onCheck(password);
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }, null);
  return (
    <form onSubmit={submitWithoutReset(check)} className="space-y-2">
      <p className="text-sm" data-testid="restore-preview-secrets-locked">
        This backup's passwords and keys were saved under another master password. Type it to
        restore them; without it the restore keeps the ones saved now.
      </p>
      <Label htmlFor="restore-backup-password">Backup's master password</Label>
      <div className="flex gap-2">
        <div className="flex-1">
          <PasswordInput
            id="restore-backup-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-required="true"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "restore-backup-password-error" : undefined}
            disabled={checking}
            data-testid="restore-backup-password"
          />
        </div>
        <Button type="submit" variant="outline" disabled={checking} data-testid="restore-backup-password-check">
          Check
        </Button>
      </div>
      {error && (
        <p
          id="restore-backup-password-error"
          role="alert"
          className="text-sm text-destructive break-words"
          data-testid="restore-backup-password-error"
        >
          {error}
        </p>
      )}
    </form>
  );
}

function isEmpty(diff: RestoreDiff): boolean {
  return (
    !diff.secrets_need_password &&
    !diff.secrets_unreadable &&
    diff.items.length === 0 &&
    diff.secrets_changed.length === 0 &&
    diff.known_hosts_added.length === 0 &&
    diff.known_hosts_removed.length === 0
  );
}

/**
 * What restoring a backup would change, before the confirm. Secrets are only
 * named by their credential: the backend never sends their values.
 */
export function RestorePreview({
  open,
  when,
  diff,
  error,
  onOpenChange,
  onCheckPassword,
  onRestore,
}: {
  open: boolean;
  /** The backup's date, as shown in the list. */
  when: string;
  /** Null while it loads. */
  diff: RestoreDiff | null;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  /** Preview again with the backup's master password; throws when it is wrong. */
  onCheckPassword: (password: string) => Promise<void>;
  onRestore: () => void;
}) {
  // The backup's master password as typed: a restore waits for its check,
  // or for the field to be cleared (restore without the backup's secrets).
  const [typed, setTyped] = useState("");
  useEffect(() => setTyped(""), [open]);
  const unchecked = !!diff?.secrets_need_password && typed !== "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="restore-preview">
        <DialogHeader>
          <DialogTitle>Restore the backup from {when}?</DialogTitle>
          <DialogDescription>What the restore would change in your data now.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto" aria-busy={!diff && !error}>
          {error && <ErrorBanner message={error} />}
          {!diff && !error && <p className="text-sm text-muted-foreground">Comparing…</p>}
          {diff && isEmpty(diff) && (
            <p className="text-sm text-muted-foreground" data-testid="restore-preview-empty">
              Nothing would change: the backup holds the same data as now.
            </p>
          )}
          {diff &&
            groupByList(diff.items).map(([list, items]) => (
              <Section key={list} title={LIST_LABELS[list] ?? list}>
                <ul className="divide-y divide-border">
                  {/* Names can repeat, and the list never reorders: the position is the key. */}
                  {items.map((item, i) => (
                    <Item key={i} item={item} />
                  ))}
                </ul>
              </Section>
            ))}
          {diff && diff.secrets_changed.length > 0 && (
            <Section title="Passwords and keys">
              <p className="text-sm" data-testid="restore-preview-secrets">
                Would change for {diff.secrets_changed.join(", ")}.
              </p>
            </Section>
          )}
          {diff && (diff.secrets_need_password || diff.secrets_unreadable) && (
            <Section title="Passwords and keys">
              {diff.secrets_need_password ? (
                <BackupPassword password={typed} setPassword={setTyped} onCheck={onCheckPassword} />
              ) : (
                <p className="text-sm" data-testid="restore-preview-secrets-unreadable">
                  This backup's passwords and keys cannot be decrypted here: their key is in another
                  computer's keychain, or the keychain cannot be reached. The restore keeps the ones
                  saved now.
                </p>
              )}
            </Section>
          )}
          {diff && diff.known_hosts_added.length + diff.known_hosts_removed.length > 0 && (
            <Section title="Known hosts">
              <ul className="space-y-0.5 font-mono text-xs" data-testid="restore-preview-hosts">
                {diff.known_hosts_added.map((h, i) => (
                  <li key={`+${i}`}>+ {h}</li>
                ))}
                {diff.known_hosts_removed.map((h, i) => (
                  <li key={`-${i}`}>− {h}</li>
                ))}
              </ul>
            </Section>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {unchecked && (
            <p className="mr-auto self-center text-xs text-muted-foreground" data-testid="restore-preview-unchecked">
              Check the password, or clear it to restore without the backup's passwords.
            </p>
          )}
          <Button
            type="button"
            onClick={onRestore}
            disabled={(!diff && !error) || unchecked}
            data-testid="restore-preview-restore"
          >
            Restore…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
