import { useEffect, useState } from "react";
import { AlertCircle, RefreshCw, Pencil, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CommandError, Connection } from "@/types";
import { useTrustHostKey } from "@/hooks/useTrustHostKey";
import { hostKeyMismatchOf, isSecretsLocked } from "@/lib/errors";
import { UnlockSecretsButton } from "@/components/secrets/UnlockSecretsButton";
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
  const mismatch = hostKeyMismatchOf(error);
  // The button below only shows with a connection to retry.
  const {
    trusting,
    trustError,
    trust: trustNewHostKey,
  } = useTrustHostKey(connection ? mismatch : null, () => connection && onRetry(connection));
  const waiting = reconnect?.phase === "waiting" ? reconnect : undefined;
  const secondsLeft = useRetryCountdown(waiting?.retryAt);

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
        className={`flex flex-col items-center items-center-safe max-w-md w-full mx-6 text-center ${docked ? "gap-2" : "gap-4"}`}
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
        >
          <p className="text-sm font-semibold text-foreground mb-1">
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
              <p className="text-xs text-muted-foreground break-words">{error.message}</p>
              <p className="text-xs text-muted-foreground-soft font-mono break-all mt-1">
                {mismatch.fingerprint}
              </p>
            </>
          )}
          {error && !mismatch && (
            <p className="text-xs text-muted-foreground font-mono break-all">{error.message}</p>
          )}
          {trustError && (
            <p className="text-xs text-destructive break-words mt-1">{trustError}</p>
          )}
        </div>
        {/* One width for every action, as in a dialog footer. */}
        <div className="flex gap-2 flex-wrap justify-center justify-center-safe [&>button]:min-w-32">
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
          {!waiting && connection && mismatch && (
            <Button
              size="sm"
              variant="destructive"
              disabled={retrying || trusting}
              onClick={trustNewHostKey}
              aria-label={trusting ? undefined : "Trust new host key"}
              data-testid="trust-host-key-button"
            >
              <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 mr-1.5" />
              {trusting ? "Trusting…" : "Trust"}
            </Button>
          )}
          {!waiting && isSecretsLocked(error) && (
            <UnlockSecretsButton testId="failed-terminal-unlock" />
          )}
          {!waiting && connection && (
            <>
              <Button
                size="sm"
                variant={mismatch ? "outline" : "default"}
                disabled={retrying}
                onClick={() => onRetry(connection)}
                data-testid="failed-terminal-retry"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 mr-1.5 ${retrying ? "animate-spin" : ""}`}
                />
                {retrying ? "Retrying…" : ended ? "Reconnect" : "Retry"}
              </Button>
              {/* A shell that ended had nothing wrong with its connection to edit. */}
              {!ended && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={retrying}
                  onClick={() => onEdit(connection)}
                  aria-label="Edit connection"
                  data-testid="failed-terminal-edit"
                >
                  <Pencil aria-hidden="true" className="h-3.5 w-3.5 mr-1.5" />
                  Edit
                </Button>
              )}
            </>
          )}
          {!waiting && (
            <Button
              size="sm"
              variant={retrying && !error ? "destructive" : "outline"}
              onClick={onClose}
              aria-label={docked ? "Close terminal" : undefined}
              data-testid="failed-terminal-dismiss"
            >
              {retrying && !error ? "Cancel" : docked ? "Close" : "Dismiss"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
