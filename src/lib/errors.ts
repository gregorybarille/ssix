import type { CommandError, ErrorCode, HostKeyMismatch } from "@/types";

/**
 * A failed backend command, as `invoke` throws it (`src/lib/tauri.ts`): an
 * `Error` whose `code` and `host_key` say what the page can do about it.
 * Its text is its message, so `String(err)` and `${err}` read as they did
 * when commands rejected with plain strings.
 */
export class BackendError extends Error implements CommandError {
  readonly code: ErrorCode;
  readonly host_key?: HostKeyMismatch;

  constructor(error: CommandError) {
    super(error.message);
    this.name = "BackendError";
    this.code = error.code;
    if (error.host_key) this.host_key = error.host_key;
  }

  override toString(): string {
    return this.message;
  }
}

/** Every `ErrorCode` (`src-tauri/src/error.rs`); the record makes a missing one a type error. */
const ERROR_CODES: Record<ErrorCode, true> = {
  other: true,
  host_key_mismatch: true,
  secrets_locked: true,
  backup_secrets_locked: true,
  secrets_unreadable: true,
  sftp_session_lost: true,
};

/** Only the backend's own codes: another library's error with a `code` is not one of ours. */
function isCommandError(value: unknown): value is CommandError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as CommandError).message === "string" &&
    typeof (value as CommandError).code === "string" &&
    Object.hasOwn(ERROR_CODES, (value as CommandError).code)
  );
}

/** What the backend rejected with, as a `BackendError`; anything else as it was. */
export function fromRejection(reason: unknown): unknown {
  return isCommandError(reason) && !(reason instanceof BackendError) ? new BackendError(reason) : reason;
}

/** An error made here, not by the backend. */
export function otherError(message: string): CommandError {
  return { code: "other", message };
}

/**
 * A caught value as a `CommandError`, to keep or to act on: what the backend
 * said, or an `Error` or text from the page itself as `other`.
 */
export function toCommandError(err: unknown): CommandError {
  if (isCommandError(err)) {
    return err.host_key
      ? { code: err.code, message: err.message, host_key: err.host_key }
      : { code: err.code, message: err.message };
  }
  // An object with a message of its own (an `Error`, another library's error) says it.
  const said = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return otherError(typeof said === "string" ? said : String(err));
}

/**
 * Human-readable text for a caught value. Frontend code throws `Error`s;
 * `String(new Error("x"))` would show "Error: x", so the message is unwrapped.
 */
export function errorMessage(err: unknown): string {
  return toCommandError(err).message;
}

/** The changed host key a refused connection reports, if that is why it failed. */
export function hostKeyMismatchOf(err: unknown): HostKeyMismatch | null {
  const error = toCommandError(err);
  return error.code === "host_key_mismatch" && error.host_key ? error.host_key : null;
}

/** The saved passwords are locked behind the master password: unlocking is the way on. */
export function isSecretsLocked(err: unknown): boolean {
  return toCommandError(err).code === "secrets_locked";
}
