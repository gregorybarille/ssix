/**
 * Where saved secrets are kept (see docs/secrets.md).
 */
import type { SecretsStatus } from "@/types";

/** Mirrors `PASSWORD_MIN` in `src-tauri/src/storage/secret_store.rs`. */
export const MASTER_PASSWORD_MIN = 8;

/** `LOCKED`, `BACKUP_LOCKED` and `UNREADABLE` in `storage/secret_store.rs`, which start an error. */
const MARKER = /\b(?:BACKUP_)?SECRETS_(?:LOCKED|UNREADABLE): /;

/** The error as a person reads it: the machine marker taken out. */
export function withoutSecretsMarker(text: string): string {
  return text.replace(MARKER, "");
}

/** Why a new master password cannot be used, by field; empty when it can. */
export function masterPasswordErrors(
  password: string,
  confirm: string,
): Partial<Record<"password" | "confirm", string>> {
  if ([...password].length < MASTER_PASSWORD_MIN) {
    return { password: `Use at least ${MASTER_PASSWORD_MIN} characters.` };
  }
  return password === confirm ? {} : { confirm: "The two passwords differ." };
}

/**
 * Whether to offer a master password at launch: secrets sit in an unencrypted
 * file, and the keychain was not used for them (macOS, or no keychain here).
 */
export function shouldOfferProtection(status: SecretsStatus): boolean {
  return (
    status.store === "plain" &&
    status.has_secrets &&
    (status.default_store === "password" || !status.keychain_available)
  );
}
