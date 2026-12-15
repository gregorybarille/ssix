import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useTrustHostKey } from "@/hooks/useTrustHostKey";
import { parseHostKeyMismatch, type HostKeyMismatch } from "@/lib/hostKey";
import { Button } from "@/components/ui/button";

/**
 * A refusal because the SSH server shows another host key than the one on
 * record: what the backend says about it, the new key's fingerprint, and the
 * way out a failed terminal offers. `onTrusted` runs once the key is trusted
 * (a forward connects again); without it the user runs the action again.
 */
export function HostKeyChanged({
  mismatch,
  testId,
  onTrusted,
}: {
  mismatch: HostKeyMismatch;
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
      <span className="block">{mismatch.message}</span>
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
          data-testid={testId}
        >
          <ShieldAlert className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {trusting ? "Trusting…" : "Trust new host key"}
        </Button>
      )}
    </>
  );
}

/** A connection error as the user should read it: a changed host key as above, anything else as its text. */
export function ConnectError({
  error,
  testId,
  onTrusted,
}: {
  error: string;
  testId: string;
  onTrusted?: () => void;
}) {
  const mismatch = parseHostKeyMismatch(error);
  return mismatch ? (
    // Keyed so a second changed key (the target's after the jump host's) offers
    // its own button instead of the first one's "trusted".
    <HostKeyChanged
      key={`${mismatch.host}:${mismatch.port}:${mismatch.fingerprint}`}
      mismatch={mismatch}
      testId={testId}
      onTrusted={onTrusted}
    />
  ) : (
    <>{error}</>
  );
}
