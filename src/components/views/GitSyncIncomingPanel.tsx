import { useState } from "react";
import type { IncomingChange } from "@/types";
import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/error-banner";
import { CHANGE_LABELS, ChangedItem, LIST_LABELS, listOf } from "@/components/ui/item-changes";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useGitSyncStore } from "@/store/useGitSyncStore";

interface Answers {
  here: string;
  there: string;
}

/** What each answer does, for an item one side may have deleted. */
function answers({ change }: IncomingChange["item"], changed: Answers): Answers {
  if (change === "added") return { here: "Leave deleted", there: "Bring back" };
  if (change === "removed") return { here: "Keep", there: "Delete" };
  return changed;
}

/** Which side's version: of one item, or of all of them (`value` "" when they differ). */
function Choice({
  label,
  value,
  onPick,
  here,
  there,
  testId,
}: Answers & { label: string; value: string; onPick: (there: boolean) => void; testId: string }) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(side) => onPick(side === "there")}
      className="flex gap-2 pt-1"
    >
      {(["here", "there"] as const).map((side) => (
        <RadioGroupItem
          key={side}
          value={side}
          className="rounded-md border px-3 py-1 text-sm transition-colors data-[state=checked]:border-primary data-[state=checked]:bg-accent data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground"
          data-testid={`${testId}-${side}`}
        >
          {side === "here" ? here : there}
        </RadioGroupItem>
      ))}
    </RadioGroup>
  );
}

function Row({ change, children }: { change: IncomingChange; children?: React.ReactNode }) {
  return (
    <ChangedItem item={change.item} labels={CHANGE_LABELS} testId="git-sync-incoming-item">
      {change.notes.map((note) => (
        <p key={note} className="text-xs text-warning break-words" data-testid="git-sync-incoming-note">
          {note}
        </p>
      ))}
      {children}
    </ChangedItem>
  );
}

/**
 * What was pulled from the repository and is not in SSIX yet, or what undoing a
 * commit of the history, or going back to it, would change. Nothing changes
 * before Apply; what was changed on both sides stays as it is here unless the
 * other is picked.
 */
export function GitSyncIncomingPanel() {
  const incoming = useGitSyncStore((s) => s.incoming);
  const goBack = useGitSyncStore((s) => s.goBack);
  const error = useGitSyncStore((s) => s.incomingError);
  const applying = useGitSyncStore((s) => s.isLoading);
  const { applyIncoming, closeIncoming } = useGitSyncStore.getState();
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());

  const changes = incoming?.changes ?? [];
  const both = changes.filter((c) => c.both_changed);
  const rest = changes.filter((c) => !c.both_changed);
  const lists = [...new Set(rest.map((c) => listOf(c.item)))];
  const close = () => {
    closeIncoming();
    setTaken(new Set());
  };
  const of: Answers = goBack ? { here: "Keep", there: "Undo" } : { here: "Keep mine", there: "Take theirs" };
  const takenHere = both.filter((c) => taken.has(c.key)).length;
  const pick = (key: string, there: boolean) =>
    setTaken((before) => {
      const next = new Set(before);
      if (there) next.add(key);
      else next.delete(key);
      return next;
    });
  const apply = async () => {
    const take = both.map((c) => c.key).filter((key) => taken.has(key));
    if (await applyIncoming(take)) setTaken(new Set());
  };

  return (
    <Dialog open={incoming !== null} onOpenChange={(open) => !open && !applying && close()}>
      <DialogContent data-testid="git-sync-incoming">
        <DialogHeader>
          <DialogTitle className="break-words">
            {!goBack
              ? "Changes from Git"
              : goBack.action === "undo"
                ? `Undo "${goBack.commit.subject}"`
                : `Restore "${goBack.commit.subject}"`}
          </DialogTitle>
          <DialogDescription>
            {!goBack
              ? "Made on another computer and not in SSIX here yet. A backup is made before they come in."
              : goBack.action === "undo"
                ? "Takes back what this commit changed and keeps what came after it. This is what would change here; a backup is made first."
                : `Brings everything back as it was on ${new Date(goBack.commit.date).toLocaleString()}. This is what would change here; a backup is made first.`}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {error && <ErrorBanner message={error} />}
          {changes.length === 0 && (
            <p className="text-sm text-muted-foreground" data-testid="git-sync-incoming-empty">
              {goBack ? "Nothing would change: your data is already like that." : "Nothing is waiting."}
            </p>
          )}
          {both.length > 0 && (
            <section className="space-y-1">
              <h3 className="text-sm font-medium">{goBack ? "Changed again since" : "Changed on both computers"}</h3>
              {both.length > 1 && (
                <Choice
                  label="Which version of all of them"
                  value={takenHere === 0 ? "here" : takenHere === both.length ? "there" : ""}
                  onPick={(there) => setTaken(new Set(there ? both.map((c) => c.key) : []))}
                  here={`${of.here} for all`}
                  there={`${of.there} for all`}
                  testId="git-sync-incoming-all"
                />
              )}
              <ul className="divide-y divide-border">
                {both.map((change) => (
                  <Row key={change.key} change={change}>
                    <Choice
                      label={`Which version of ${change.item.name}`}
                      value={taken.has(change.key) ? "there" : "here"}
                      onPick={(there) => pick(change.key, there)}
                      {...answers(change.item, of)}
                      testId="git-sync-incoming"
                    />
                  </Row>
                ))}
              </ul>
            </section>
          )}
          {lists.map((list) => (
            <section key={list} className="space-y-1">
              <h3 className="text-sm font-medium">{LIST_LABELS[list] ?? list}</h3>
              <ul className="divide-y divide-border">
                {rest
                  .filter((c) => listOf(c.item) === list)
                  .map((change) => (
                    <Row key={change.key} change={change} />
                  ))}
              </ul>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={applying}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void apply()}
            disabled={applying || changes.length === 0}
            aria-busy={applying}
            data-testid="git-sync-incoming-apply"
          >
            {applying ? "Applying…" : "Apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
