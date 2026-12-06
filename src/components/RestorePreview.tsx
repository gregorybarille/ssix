import type { ChangeKind, ItemChange, RestoreDiff } from "@/types";
import { Button } from "./ui/button";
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

function isEmpty(diff: RestoreDiff): boolean {
  return (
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
  onRestore,
}: {
  open: boolean;
  /** The backup's date, as shown in the list. */
  when: string;
  /** Null while it loads. */
  diff: RestoreDiff | null;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onRestore: () => void;
}) {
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
          <Button
            type="button"
            onClick={onRestore}
            disabled={!diff && !error}
            data-testid="restore-preview-restore"
          >
            Restore…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
