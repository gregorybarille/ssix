import { useState } from "react";
import type { HostKeyMismatch } from "@/types";
import { errorMessage } from "@/lib/errors";
import { invoke } from "@/lib/tauri";

/**
 * The "Trust new host key" action of a refused connection: record the key the
 * server showed in place of the ones on file, then `onTrusted` (connect again).
 * A refusal to record it is `trustError`, and `onTrusted` does not run.
 */
export function useTrustHostKey(mismatch: HostKeyMismatch | null, onTrusted: () => void) {
  const [trusting, setTrusting] = useState(false);
  const [trustError, setTrustError] = useState<string | null>(null);

  const trust = async () => {
    if (!mismatch) return;
    setTrusting(true);
    setTrustError(null);
    try {
      await invoke("ssh_trust_host_key", {
        host: mismatch.host,
        port: mismatch.port,
        fingerprint: mismatch.fingerprint,
      });
      onTrusted();
    } catch (err) {
      setTrustError(errorMessage(err));
    } finally {
      setTrusting(false);
    }
  };

  return { trusting, trustError, trust };
}
