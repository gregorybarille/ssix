import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useTrustHostKey } from "@/hooks/useTrustHostKey";
import { hostKeyMismatchOf, isSecretsLocked } from "@/lib/errors";
import { UnlockSecretsButton } from "@/components/secrets/UnlockSecretsButton";
import type { CommandError, HostKeyMismatch } from "@/types";
import { Button } from "@/components/ui/button";

/**
 * A refusal because the SSH server shows another host key than the one on
 * record: what the backend says about it, the new key's fingerprint, and the
 * way out a failed terminal offers. `onTrusted` runs once the key is trusted
 * (a forward connects again); without it the user runs the action again.
 */
export function HostKeyChanged({
  mismatch,
  message,
  testId,
  onTrusted,
}: {
  mismatch: HostKeyMismatch;
  /** What the backend said about it. */
  message: string;
  testId: string;
  onTrusted?: () => void;
}) {
  const [trusted, setTrusted] = useState(false);
  const { trusting, trustError, trust } = useTrustHostKey(mismatch, () => {
    setTrusted(true);
    onTrusted?.();
  });
  return (
    <>
      <span className="block">{message}</span>
      <span className="block font-mono text-xs break-all">{mismatch.fingerprint}</span>
      {trustError && (
        <span className="block" role="alert">
          {trustError}
        </span>
      )}
      {trusted && !onTrusted ? (
        <span className="block mt-2 text-foreground" role="status" data-testid={`${testId}-done`}>
          The new host key is trusted. Try again.
        </span>
      ) : (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="mt-2"
          disabled={trusting}
          onClick={() => void trust()}
          aria-label={trusting ? undefined : "Trust new host key"}
          data-testid={testId}
        >
          <ShieldAlert className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {trusting ? "Trusting…" : "Trust"}
        </Button>
      )}
    </>
  );
}

/**
 * A connection error as the user should read it: a changed host key as above,
 * locked passwords with the way to unlock them, anything else as its text.
 */
export function ConnectError({
  error,
  testId,
  onTrusted,
}: {
  error: CommandError;
  testId: string;
  onTrusted?: () => void;
}) {
  const mismatch = hostKeyMismatchOf(error);
  return mismatch ? (
    // Keyed so a second changed key (the target's after the jump host's) offers
    // its own button instead of the first one's "trusted".
    <HostKeyChanged
      key={`${mismatch.host}:${mismatch.port}:${mismatch.fingerprint}`}
      mismatch={mismatch}
      message={error.message}
      testId={testId}
      onTrusted={onTrusted}
    />
  ) : (
    <>
      {error.message}
      {isSecretsLocked(error) && (
        <UnlockSecretsButton testId={`${testId}-unlock`} className="mt-2 flex" />
      )}
    </>
  );
}
