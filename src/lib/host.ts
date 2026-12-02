/**
 * The check the backend makes on every host a connection saves (`check_host`
 * in `src-tauri/src/commands/connections.rs`): OpenSSH's host name rules
 * (`ssh_config::valid_host`) and no leading `#`, which known_hosts reads as a
 * comment. A leading `-` would read as an option to a proxy command.
 */

// Rust's `char::is_whitespace`, which its `trim` also uses.
const SPACE = "\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const TRIM = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");
// Spaces, Rust's `char::is_control`, and the characters `valid_host` refuses.
const REFUSED = new RegExp(`[${SPACE}\\u0000-\\u001f\\u007f-\\u009f'\`"$\\\\;&<>|(){},]`, "u");

/** `value` trimmed as Rust's `str::trim` does, which differs from JS `trim`. */
export function trimLikeRust(value: string): string {
  return value.replace(TRIM, "");
}

/** Why `host` cannot be saved, or `null`. `label` starts the message. */
export function hostError(label: string, host: string): string | null {
  const value = trimLikeRust(host);
  if (!value) return `${label} is required`;
  if ([...value].length > 255 || /^[-#]/.test(value) || REFUSED.test(value)) {
    return `${label} must be at most 255 characters, without spaces, commas, quotes or shell characters, and not start with - or #`;
  }
  return null;
}
