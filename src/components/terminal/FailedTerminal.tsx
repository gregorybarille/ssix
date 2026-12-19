import { useEffect, useId, useState } from "react";
import { AlertCircle, RefreshCw, Pencil, ShieldAlert, X } from "lucide-react";
import { FieldHelp } from "@/components/ui/field-help";
import { Button } from "@/components/ui/button";
import type { CommandError, Connection } from "@/types";
import { useTrustHostKey } from "@/hooks/useTrustHostKey";
import { hostKeyMismatchOf, isSecretsLocked } from "@/lib/errors";
import { UnlockSecretsButton } from "@/components/secrets/UnlockSecretsButton";
import { isDetachedWindow } from "@/lib/windowLabel";
import { secondsUntilRetry, type ReconnectState } from "@/lib/reconnect";

interface FailedTerminalProps {
  connectionName: string;
  error?: CommandError;
  connection?: Connection;
  isVisible: boolean;
  retrying?: boolean;
  /**
   * Set when a live shell lost its connection. The view then docks at the top
   * of the pane, over the mounted terminal, so the scrollback stays readable.
   */
  reconnect?: ReconnectState;
  /**
   * The shell ended by itself (`exit`, or the server closed it). Docked like a
   * lost connection, with Reconnect and Close: nothing is left to end, so
   * closing the pane asks nothing.
   */
  ended?: boolean;
  onCancelReconnect?: () => void;
  onRetry: (conn: Connection) => void;
  onEdit: (conn: Connection) => void;
  onClose: () => void;
}

/** Past this many characters an error shows in two lines, and whole behind the title's `?`. */
const LONG_MESSAGE = 100;

/**
 * By how many buttons the row has: the width (the row is its own container) under
 * which they show their icon alone, words kept for screen readers and the hint,
 * and above which each is 7rem wide, as many as that fills with their gaps, and
 * room for a longer busy word ("Reconnect", "Trusting…").
 * Written out whole, for Tailwind to find them.
 */
const ROW_FITS = [
  { button: "[&>button]:min-w-28", words: "" },
  { button: "@min-[15rem]:[&>button]:min-w-28", words: "@max-[15rem]:sr-only" },
  { button: "@min-[22.5rem]:[&>button]:min-w-28", words: "@max-[22.5rem]:sr-only" },
  { button: "@min-[30rem]:[&>button]:min-w-28", words: "@max-[30rem]:sr-only" },
];

/** Seconds left before `retryAt`, ticking while `retryAt` is set. */
function useRetryCountdown(retryAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (retryAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [retryAt]);
  return retryAt === undefined ? 0 : secondsUntilRetry(retryAt, now);
}

export function FailedTerminal({
  connectionName,
  error,
  connection,
  isVisible,
  retrying = false,
  reconnect,
  ended = false,
  onCancelReconnect,
  onRetry,
  onEdit,
  onClose,
}: FailedTerminalProps) {
  const docked = !!reconnect || ended;
  const helpId = useId();
  const mismatch = hostKeyMismatchOf(error);
  // The button below only shows with a connection to retry.
  const {
    trusting,
    trustError,
    trust: trustNewHostKey,
  } = useTrustHostKey(connection ? mismatch : null, () => connection && onRetry(connection));
  const waiting = reconnect?.phase === "waiting" ? reconnect : undefined;
  const secondsLeft = useRetryCountdown(waiting?.retryAt);

  // The buttons shown, in their order on the row: what leaves first, the main action last.
  const closeLabel = retrying && !error ? "Cancel" : docked ? "Close" : "Dismiss";
  const offerTrust = !waiting && !!connection && !!mismatch;
  // A detached window has no panel to unlock in: its button draws nothing there.
  const offerUnlock = !waiting && isSecretsLocked(error) && !isDetachedWindow();
  // A changed host key is settled by trusting it or leaving: retrying meets the same key again.
  const offerRetry = !waiting && !!connection && !mismatch;
  const offerEdit = offerRetry && !ended;
  const count = waiting ? 1 : 1 + +offerTrust + +offerUnlock + +offerRetry + +offerEdit;
  const row = ROW_FITS[count - 1];
  // A long reason shows in two lines; the `?` beside the title holds it whole.
  const longMessage = !!error && !mismatch && error.message.length > LONG_MESSAGE;
  // The backend's first sentence says how the key differs; the rest is the explanation behind the `?`.
  const refusal = /^.*?\.(?=\s|$)/s.exec(error?.message ?? "")?.[0] ?? "";

  // The safe forms start an overflowing view at the edge scrolling reaches; the plain ones,
  // before them in the CSS Tailwind writes, are what a WebKit without `safe` (before Safari 17.6) keeps.
  return (
    <div
      className={
        docked
          ? "absolute inset-x-0 top-0 z-10 flex justify-center justify-center-safe border-b border-border bg-card py-3 shadow-sm"
          : "absolute inset-0 flex items-center items-center-safe justify-center justify-center-safe bg-background"
      }
      style={{ display: isVisible ? "flex" : "none" }}
      data-testid="failed-terminal"
      data-error={error?.message ?? ""}
      data-error-code={error?.code}
      data-host-key={
        mismatch ? `host=${mismatch.host} port=${mismatch.port} fingerprint=${mismatch.fingerprint}` : undefined
      }
      data-ended={ended || undefined}
      data-reconnect-phase={reconnect?.phase}
      data-reconnect-attempt={waiting?.attempt}
    >
      <div
        className={`flex flex-col items-center items-center-safe max-w-lg w-full min-w-0 mx-6 text-center ${docked ? "gap-2" : "gap-4"}`}
      >
        <AlertCircle
          aria-hidden="true"
          className={`${docked ? "h-5 w-5" : "h-10 w-10"} shrink-0 ${error || waiting ? "text-destructive" : "text-muted-foreground"}`}
        />
        {/*
          Connection failures are announced to screen readers: the status
          block lives in role=alert + aria-live=assertive when there is an
          error, and role=status + polite while connecting.
        */}
        <div
          role={error ? "alert" : "status"}
          aria-live={error ? "assertive" : "polite"}
          aria-atomic="true"
          className="w-full min-w-0"
        >
          <p className="flex items-center justify-center gap-1.5 text-sm font-semibold text-foreground mb-1">
            <span className="min-w-0">
              {error
                ? mismatch
                  ? `Host key for ${mismatch.host}:${mismatch.port} has changed`
                  : reconnect
                    ? `Connection to ${connectionName} lost`
                    : `Could not connect to ${connectionName}`
                : waiting
                  ? `Connection to ${connectionName} lost`
                  : ended
                    ? `Connection to ${connectionName} closed`
                    : `Connecting to ${connectionName}…`}
            </span>
            {error && (mismatch || longMessage) && (
              <FieldHelp id={`${helpId}-help`} label={mismatch ? "the changed host key" : "the error"}>
                {error.message}
              </FieldHelp>
            )}
          </p>
          {waiting && (
            <>
              <p className="text-xs text-foreground">
                {`Reconnecting: attempt ${waiting.attempt} of ${waiting.maxAttempts}`}
                {/* Ticks every second, so it stays out of the live region's announcements. */}
                <span aria-hidden="true" data-testid="reconnect-countdown">
                  {secondsLeft > 0 ? ` in ${secondsLeft} s` : "…"}
                </span>
              </p>
              <p className="text-xs text-muted-foreground font-mono break-all mt-1">
                {waiting.message}
              </p>
            </>
          )}
          {ended && connection && (
            <p className="text-xs text-muted-foreground" data-testid="ended-terminal-hint">
              Press R in the terminal to reconnect.
            </p>
          )}
          {error && mismatch && (
            <>
              <p className="text-xs text-muted-foreground">
                The server was reinstalled, or someone may be intercepting the connection.
              </p>
              {/* How this refusal differs from a plain change (a key swapped again, a new key type): the backend's first sentence. */}
              {refusal !== `The host key for ${mismatch.host}:${mismatch.port} has changed.` && (
                <p className="text-xs text-foreground mt-1">{refusal}</p>
              )}
              {/* What one compares: whole when copied, cut short only on screen. */}
              <p
                className="text-xs text-muted-foreground-soft font-mono truncate mt-1"
                title={mismatch.fingerprint}
              >
                {mismatch.fingerprint}
              </p>
            </>
          )}
          {error && !mismatch && (
            <p
              className={`text-xs text-muted-foreground font-mono break-all ${longMessage ? "line-clamp-2" : ""}`}
              aria-hidden={longMessage || undefined}
            >
              {error.message}
            </p>
          )}
          {trustError && (
            <p className="text-xs text-destructive break-words mt-1">{trustError}</p>
          )}
        </div>
        {/* One row, one width: the secondary actions, then the main one on the right; narrow, icons alone. */}
        <div className={`@container flex w-full justify-center justify-center-safe gap-2 ${row.button}`}>
          {waiting && (
            <Button
              size="sm"
              variant="outline"
              onClick={onCancelReconnect}
              data-testid="reconnect-cancel-button"
            >
              Cancel
            </Button>
          )}
          {!waiting && (
            <Button
              size="sm"
              variant={retrying && !error ? "destructive" : "outline"}
              onClick={onClose}
              title={closeLabel}
              aria-label={docked ? "Close terminal" : closeLabel}
              data-testid="failed-terminal-dismiss"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
              <span className={row.words}>{closeLabel}</span>
            </Button>
          )}
          {offerEdit && connection && (
            <Button
              size="sm"
              variant="outline"
              disabled={retrying}
              onClick={() => onEdit(connection)}
              title="Edit…"
              aria-label="Edit connection…"
              data-testid="failed-terminal-edit"
            >
              <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
              <span className={row.words}>Edit…</span>
            </Button>
          )}
          {offerUnlock && <UnlockSecretsButton testId="failed-terminal-unlock" wordsClassName={row.words} />}
          {offerRetry && connection && (
            <Button
              size="sm"
              variant="default"
              disabled={retrying}
              onClick={() => onRetry(connection)}
              title={ended ? "Reconnect" : "Retry"}
              data-main-action=""
              data-testid="failed-terminal-retry"
            >
              <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
              <span className={row.words}>{retrying ? "Retrying…" : ended ? "Reconnect" : "Retry"}</span>
            </Button>
          )}
          {offerTrust && (
            <Button
              size="sm"
              variant="warning"
              disabled={retrying || trusting}
              onClick={trustNewHostKey}
              title="Trust: replace the keys recorded for this host with the new one, and reconnect"
              aria-label={trusting ? undefined : "Trust new host key"}
              data-main-action=""
              data-testid="trust-host-key-button"
            >
              <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
              <span className={row.words}>{trusting ? "Trusting…" : "Trust"}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
