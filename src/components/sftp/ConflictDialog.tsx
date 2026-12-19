import { useState } from "react";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import type { ConflictAnswer, Transfer } from "@/store/useSftpStore";

interface ConflictDialogProps {
  transfer: Transfer & { conflict: NonNullable<Transfer["conflict"]> };
  /** Where the target is, as the user knows it: "this computer" or the connection's name. */
  place: string;
  /** Other transfers are running or waiting, so an answer for them means something. */
  othersPending: boolean;
  onAnswer: (answer: ConflictAnswer, forOthers: boolean) => void;
}

/**
 * A transfer's target name is taken: skip it, keep both, replace, or for a
 * folder add what is missing or replace what changed. Skip has the focus and is what Escape does, so a
 * careless key never replaces anything.
 */
export function ConflictDialog({
  transfer,
  place,
  othersPending,
  onAnswer,
}: ConflictDialogProps) {
  const [forOthers, setForOthers] = useState(false);
  const { target, targetIsDir } = transfer.conflict;
  // The second click of a double-click would land on the next question, in the same place.
  const answer = (choice: ConflictAnswer) => (event: React.MouseEvent) => {
    if (event.detail > 1) return;
    onAnswer(choice, othersPending && forOthers);
  };
  return (
    // Escape skips this one only: a stray key must not drop the others too.
    <Dialog modal open onOpenChange={(open) => !open && onAnswer("skip", false)}>
      {/* Wide enough for a folder's five answers on one line. */}
      <DialogContent kind="confirm" className={targetIsDir ? "sm:max-w-2xl" : undefined} data-testid="files-conflict">
        <DialogHeader>
          <DialogTitle>{transfer.name} already exists</DialogTitle>
          <DialogDescription>
            {targetIsDir
              ? `The folder ${target} is already on ${place}. Keep both copies this one under a new name. Add missing copies only what is not there yet; Replace changed also writes over files whose size or date differs, and Replace over every file of the same name.`
              : `${target} is already on ${place}. Keep both saves this copy under a new name.`}
          </DialogDescription>
        </DialogHeader>
        {othersPending && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={forOthers}
              onCheckedChange={(value) => setForOthers(value === true)}
              data-testid="files-conflict-for-others"
            />
            Do the same for the others
          </label>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            autoFocus
            onClick={answer("skip")}
            data-testid="files-conflict-skip"
          >
            Skip
          </Button>
          <Button
            variant="outline"
            onClick={answer("keep_both")}
            data-testid="files-conflict-keep-both"
          >
            Keep both
          </Button>
          {targetIsDir && (
            <Button
              variant="outline"
              onClick={answer("add_missing")}
              data-testid="files-conflict-add-missing"
            >
              Add missing
            </Button>
          )}
          {targetIsDir && (
            <Button
              variant="destructive"
              onClick={answer("replace_changed")}
              data-testid="files-conflict-replace-changed"
            >
              Replace changed
            </Button>
          )}
          <Button
            variant="destructive"
            onClick={answer("replace")}
            data-testid="files-conflict-replace"
          >
            Replace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
