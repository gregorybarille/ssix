/**
 * Errors as the backend reports them (`src-tauri/src/error.rs`), for tests:
 * what a session or a store keeps, and what `invoke` rejects with.
 */
import { BackendError, otherError } from "@/lib/errors";
import type { CommandError, ErrorCode } from "@/types";

export { otherError };

/** A refusal because `host:port` showed another host key, `fingerprint`. */
export function hostKeyMismatch(
  host: string,
  port: number,
  fingerprint: string,
  message = `The host key for ${host}:${port} has changed.`,
): CommandError {
  return { code: "host_key_mismatch", message, host_key: { host, port, fingerprint } };
}

/** What `invoke` throws for a failed command. */
export function rejection(error: CommandError | string, code: ErrorCode = "other"): BackendError {
  return new BackendError(typeof error === "string" ? { code, message: error } : error);
}
