import type { AppSettings } from "@/types";
import { detectPlatform } from "@/lib/platform";

// Same rules and words as `save_settings` (`commands/settings.rs`,
// `validate_git_remote` and `validate_git_branch` in `commands/git_sync.rs`).
// Checked before a save, so one bad value is never sent with every later
// setting and refused with it.

// Rust's `char::is_control`: the C0 and C1 control characters.
export const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Whether `path` is a full path on this system, as Rust's `Path::is_absolute` has it. */
export function absolute(path: string): boolean {
  return detectPlatform() === "windows" ? /^([A-Za-z]:[\\/]|[\\/]{2})/.test(path) : path.startsWith("/");
}

function remoteError(value: string): string | undefined {
  const v = value.trim();
  if (!v) return "Git remote is required.";
  if (v.startsWith("-")) return "Git remote must not start with '-'.";
  if (CONTROL.test(v)) return "Git remote must not contain control characters.";
  return undefined;
}

function branchError(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  if (!v) return undefined;
  if (v.startsWith("-")) return "Git branch must not start with '-'.";
  if (v.includes("..") || v.endsWith(".lock") || v.endsWith("/") || v.endsWith(".")) {
    return "Git branch is not a valid git ref name.";
  }
  if (CONTROL.test(v) || /[\s~^:?*[\\]/.test(v)) {
    return "Git branch contains characters git does not allow.";
  }
  return undefined;
}

function logDirError(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  return v && !absolute(v) ? "The session log folder must be an absolute path" : undefined;
}

/** Why the backend would refuse each key of `partial` that it checks. */
export function settingErrors(
  partial: Partial<AppSettings>,
): Partial<Record<keyof AppSettings, string>> {
  const errors: Partial<Record<keyof AppSettings, string>> = {};
  if ("git_sync_remote" in partial) {
    const error = remoteError(partial.git_sync_remote ?? "");
    if (error) errors.git_sync_remote = error;
  }
  if ("git_sync_branch" in partial) {
    const error = branchError(partial.git_sync_branch);
    if (error) errors.git_sync_branch = error;
  }
  if ("session_log_dir" in partial) {
    const error = logDirError(partial.session_log_dir);
    if (error) errors.session_log_dir = error;
  }
  return errors;
}
