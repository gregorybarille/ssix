import { useActionState, useEffect, useRef } from "react";
import { KeyRound } from "lucide-react";
import { Button, BUTTON_ROW } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthPromptRequest } from "@/lib/authPrompt";
import { errorMessage } from "@/lib/errors";
import { focusIsFreeFor, isPanelOpen } from "@/lib/focus";
import { submitWithoutReset } from "@/lib/formSubmit";

interface AuthPromptProps {
  request: AuthPromptRequest;
  isVisible: boolean;
  /** The server is asking because a dropped shell is logging in again. */
  reconnecting?: boolean;
  onAnswer: (answers: string[]) => Promise<void>;
  onCancel: () => void;
  /** The prompt went, and nothing else holds the keyboard. */
  onFocusReleased?: () => void;
}

/**
 * The questions a server asks during keyboard-interactive login (a password, a
 * one-time code), answered in the terminal pane that is connecting. Mount with
 * `key={request.prompt_id}`: each round starts from empty fields.
 *
 * A field the server marks hidden is a bare `type="password"` input, not
 * `<PasswordInput>`: the server said not to echo it, so there is no reveal
 * toggle. An empty answer is a valid one.
 *
 * The fields are uncontrolled on purpose. React mirrors a controlled input's
 * value into its `value` attribute, which would leave an answer in the DOM,
 * and the answers would sit in component state besides.
 *
 * A prompt arrives whenever the server gets round to asking, which may be while
 * the user is typing in another pane, possibly a password. So it only takes the
 * keyboard from its own pane or from nobody, and otherwise waits to be clicked
 * on. Arriving at its tab or view is the user coming to it, which always does,
 * unless a panel holds the keyboard.
 */
export function AuthPrompt({
  request,
  isVisible,
  reconnecting = false,
  onAnswer,
  onCancel,
  onFocusReleased,
}: AuthPromptProps) {
  const root = useRef<HTMLDivElement | null>(null);
  const fields = useRef<(HTMLInputElement | null)[]>([]);

  const [error, submit, isPending] = useActionState(async () => {
    const inputs = fields.current.slice(0, request.prompts.length);
    const answers = inputs.map((input) => input?.value ?? "");
    // Said before the fields are emptied, so nothing typed is lost to it.
    const blank = request.prompts.find((field, i) => field.required && !answers[i]?.trim());
    if (blank) return `Type a ${blank.text.toLowerCase()}`;
    for (const input of inputs) {
      if (input) input.value = "";
    }
    try {
      await onAnswer(answers);
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }, null);

  const onFocusReleasedRef = useRef(onFocusReleased);
  useEffect(() => {
    onFocusReleasedRef.current = onFocusReleased;
  }, [onFocusReleased]);

  const wasVisible = useRef<boolean | null>(null);
  useEffect(() => {
    const cameToIt = wasVisible.current === false;
    wasVisible.current = isVisible;
    const pane = root.current?.parentElement ?? null;
    if (!isVisible || isPanelOpen()) return;
    if (cameToIt || focusIsFreeFor(pane)) fields.current[0]?.focus();
  }, [isVisible]);

  useEffect(() => {
    const pane = root.current?.parentElement ?? null;
    return () => {
      if (focusIsFreeFor(pane)) onFocusReleasedRef.current?.();
    };
  }, []);

  return (
    <div
      ref={root}
      className="absolute inset-0 z-20 flex items-center justify-center bg-background"
      style={{ display: isVisible ? "flex" : "none" }}
      data-testid="auth-prompt"
    >
      <form
        onSubmit={submitWithoutReset(submit)}
        className="flex flex-col items-center gap-4 max-w-md w-full max-h-full overflow-y-auto p-6"
      >
        <KeyRound aria-hidden="true" className="h-10 w-10 shrink-0 text-muted-foreground" />
        <div role="status" aria-live="polite" aria-atomic="true" className="w-full text-center">
          <p className="text-sm font-semibold text-foreground break-all">
            {request.username ? `${request.username}@${request.host}` : request.host}
          </p>
          {reconnecting && (
            <p className="text-xs text-foreground mt-1" data-testid="auth-prompt-reconnecting">
              The connection was lost. Log in again to reconnect.
            </p>
          )}
          {request.refused && (
            <p className="text-xs text-foreground mt-1" data-testid="auth-prompt-refused">
              {request.refused}
            </p>
          )}
          {request.instructions && (
            <p
              className="text-xs text-muted-foreground whitespace-pre-wrap break-words mt-1"
              data-testid="auth-prompt-text"
            >
              {request.instructions}
            </p>
          )}
        </div>
        {request.prompts.map((field, index) => (
          <div key={index} className="w-full space-y-2">
            <Label htmlFor={`auth-prompt-${request.prompt_id}-${index}`} className="whitespace-pre-wrap">
              {field.text || `Answer ${index + 1}`}
            </Label>
            <Input
              id={`auth-prompt-${request.prompt_id}-${index}`}
              ref={(input) => {
                fields.current[index] = input;
              }}
              type={field.echo ? "text" : "password"}
              disabled={isPending}
              data-testid={`auth-prompt-input-${index}`}
            />
          </div>
        ))}
        {error && (
          <p
            role="alert"
            className="w-full text-xs text-destructive break-words text-center"
            data-testid="auth-prompt-error"
          >
            {error}
          </p>
        )}
        {/* As a dialog's footer: Cancel, then the main action on the right. */}
        <div className={cn(BUTTON_ROW, "justify-center")}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onCancel}
            data-testid="auth-prompt-cancel"
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={isPending} data-testid="auth-prompt-submit">
            Continue
          </Button>
        </div>
      </form>
    </div>
  );
}
