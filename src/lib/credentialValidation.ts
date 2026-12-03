/**
 * Required-field checks for a credential, shared by the credential form and
 * the inline Password / SSH Key authentication in the connection form, so
 * both reject the same drafts with the same messages.
 */

import type { CredentialType } from "@/types";
import { nameError } from "./formRules";
import { trimLikeRust } from "./host";

export type CredentialFieldKey =
  | "name"
  | "username"
  | "password"
  | "key_path"
  | "key_inline"
  | "agent_key";

/**
 * OpenSSH's `SHA256:<base64>` fingerprint of a key: 32 bytes, unpadded, so
 * the last character carries two zero bits. The backend's rule
 * (`known_hosts::is_sha256_fingerprint`).
 */
const SHA256_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;

export type CredentialFieldErrors = Partial<Record<CredentialFieldKey, string>>;

export interface CredentialDraft {
  /** `null` for an unnamed (private) credential, which needs no name. */
  name: string | null;
  username: string;
  type: CredentialType;
  password?: string;
  /** Where an SSH key comes from; the inline connection form only takes a path. */
  keySource?: "path" | "inline";
  privateKeyPath?: string;
  privateKey?: string;
  /** The one agent key to offer, by fingerprint; empty for any key. */
  agentKey?: string;
}

export interface CredentialRules {
  /**
   * Reject an empty password. A saved credential may have none, but the
   * connection form's inline password tab exists to collect one.
   */
  requirePassword?: boolean;
  /** The stored secrets are kept, so empty key contents are fine. */
  keepSecrets?: boolean;
  /** Names of the saved credentials; a named draft must not reuse one. */
  takenNames?: readonly string[];
}

export function credentialFieldErrors(
  draft: CredentialDraft,
  rules: CredentialRules = {},
): CredentialFieldErrors {
  const errors: CredentialFieldErrors = {};
  if (draft.name !== null) {
    const problem = trimLikeRust(draft.name)
      ? nameError("Credential", draft.name, rules.takenNames ?? [])
      : "Credential name is required";
    if (problem) errors.name = problem;
  }
  // `validate_credential_fields`, on the username the commands trimmed.
  const username = trimLikeRust(draft.username);
  if (!username) errors.username = "Username is required";
  // A proxy command would take it for an option.
  else if (username.startsWith("-")) errors.username = "Username cannot start with -";
  else if ([...username].length > 256) errors.username = "Username must be 256 characters or fewer";
  if (draft.type === "password") {
    if (rules.requirePassword && !draft.password) errors.password = "Password is required";
  } else if (draft.type === "agent") {
    if (draft.agentKey && !SHA256_FINGERPRINT.test(draft.agentKey)) {
      errors.agent_key =
        "The agent key must be given by its SHA256 fingerprint, as ssh-add -l prints it";
    }
  } else if ((draft.keySource ?? "path") === "path") {
    if (!draft.privateKeyPath?.trim()) errors.key_path = "Private key path is required";
  } else if (!draft.privateKey?.trim() && !rules.keepSecrets) {
    errors.key_inline = "Private key contents are required";
  }
  return errors;
}
