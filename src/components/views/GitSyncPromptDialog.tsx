import { useEffect, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { PasswordInput } from "@/components/ui/password-input";
import { SingleFieldDialog } from "@/components/ui/single-field-dialog";
import { gitAnswerError, listenForGitPrompts, useGitPromptStore } from "@/store/useGitPromptStore";
import type { GitPrompt } from "@/types";

/** One of git's questions: one field, and Remember for a password or token. */
function PromptDialog({ prompt }: { prompt: GitPrompt }) {
  const [remember, setRemember] = useState(false);
  const answer = useGitPromptStore((s) => s.answer);
  const cancel = useGitPromptStore((s) => s.cancel);
  const unavailable = prompt.remember_unavailable;
  return (
    <SingleFieldDialog
      idPrefix="git-sync-prompt"
      title="Git asks"
      description={`${prompt.command} waits for your answer. Cancel stops it.`}
      label={prompt.prompt.trim()}
      submitLabel="Send"
      required={false}
      renderInput={
        prompt.secret
          ? ({ onChange, ...props }) => (
              <PasswordInput {...props} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
            )
          : undefined
      }
      onSubmit={async (value) => {
        const error = gitAnswerError(value);
        if (error) throw new Error(error);
        await answer(prompt.id, value, remember && !unavailable);
      }}
      onClose={() => cancel(prompt.id)}
    >
      {prompt.can_remember && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={remember && !unavailable}
              disabled={!!unavailable}
              onCheckedChange={(value) => setRemember(value === true)}
              aria-describedby={unavailable ? "git-sync-prompt-remember-reason" : undefined}
              data-testid="git-sync-prompt-remember"
            />
            Remember
          </label>
          {unavailable && (
            <p
              id="git-sync-prompt-remember-reason"
              className="text-xs text-muted-foreground"
              data-testid="git-sync-prompt-remember-reason"
            >
              {unavailable}
            </p>
          )}
        </div>
      )}
    </SingleFieldDialog>
  );
}

/** Git's questions during a Sync or Pull the user started, one at a time. Mounted once, in App. */
export function GitSyncPromptDialog() {
  const prompt = useGitPromptStore((s) => s.prompts[0]);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let ended = false;
    listenForGitPrompts().then(
      (off) => (ended ? off() : (stop = off)),
      () => {
        // Not in the desktop app: git never runs.
      },
    );
    return () => {
      ended = true;
      stop?.();
    };
  }, []);
  return prompt ? <PromptDialog key={prompt.id} prompt={prompt} /> : null;
}
