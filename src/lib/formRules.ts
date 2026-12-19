// Rules the backend applies when a form is saved, with its words, so the form
// can show each under its field before anything is sent. The backend keeps
// its own checks: these only spare the user a refused save.

import { trimLikeRust } from "@/lib/host";
import { detectPlatform } from "@/lib/platform";
import { defaultInterpreter } from "@/lib/scripts";
import { absolute, CONTROL } from "@/lib/settingsValidation";
import type { ScriptPlatform } from "@/types";

/** `MAX_NAME_CHARS` in `src-tauri/src/commands/mod.rs`. */
const MAX_NAME_CHARS = 128;

/**
 * Why a name that is not blank cannot be saved: too long, or one of `taken`
 * (the other saved items' names; a `Set` holds them already trimmed, for many
 * checks against one list). `check_name` and `check_item_name` in
 * `commands/mod.rs`; `check_connection` and the credential commands quote with `'`.
 */
export function nameError(
  kind: "Connection" | "Credential" | "Snippet",
  name: string,
  taken: readonly string[] | ReadonlySet<string>,
): string | undefined {
  const trimmed = trimLikeRust(name);
  if ([...trimmed].length > MAX_NAME_CHARS) {
    return `${kind} name must be ${MAX_NAME_CHARS} characters or fewer`;
  }
  if ("has" in taken ? taken.has(trimmed) : taken.some((other) => trimLikeRust(other) === trimmed)) {
    const quote = kind === "Connection" || kind === "Credential" ? "'" : '"';
    return `A ${kind.toLowerCase()} named ${quote}${trimmed}${quote} already exists`;
  }
  return undefined;
}

/** `check_script` in `commands/scripts.rs`, on the interpreter. Blank is the default one. */
export function interpreterError(platform: ScriptPlatform, interpreter: string): string | undefined {
  const value = trimLikeRust(interpreter) || defaultInterpreter(platform);
  if ([...value].length > 256) return "Interpreter must be 256 characters or fewer";
  if (CONTROL.test(value)) return "Interpreter must be a single line";
  if (platform === "windows" && !/^[A-Za-z0-9_.\-:\\/]*$/.test(value)) {
    return "PowerShell must be a program name or a path without spaces";
  }
  return undefined;
}

/** A snippet's command or code over its size limit, counted in UTF-8 bytes as saved. */
export function sizeError(label: string, text: string, maxKiB: number): string | undefined {
  return new TextEncoder().encode(text).length > maxKiB * 1024
    ? `${label} must be ${maxKiB} KiB or smaller`
    : undefined;
}

/** `proxy::validate`: `%h`, `%p`, `%r` and `%%` are the only tokens. Blank is no proxy command. */
export function proxyCommandError(command: string): string | undefined {
  const chars = [...trimLikeRust(command)];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "%") continue;
    const token = chars[++i];
    if (token === undefined) return "Proxy command ends with a lone %";
    if (!"hpr%".includes(token)) {
      return `Unknown token %${token} in proxy command (use %h, %p, %r or %%)`;
    }
  }
  return undefined;
}

/** `config_path` in `ssh_config/import.rs`. Blank is `~/.ssh/config`. */
export function configPathError(path: string): string | undefined {
  const p = trimLikeRust(path);
  return p === "" || p.startsWith("~/") || (!p.startsWith("~") && absolute(p))
    ? undefined
    : "Enter an absolute path, or one that starts with ~/";
}

/**
 * `full_local_path` in `commands/scp.rs`: a local path is `~`, `~/…` or a full
 * path with no `..`, so a copy cannot land in the folder the app runs in.
 */
export function localPathError(path: string): string | undefined {
  const full = path === "~" || path.startsWith("~/") ? `/${path.slice(2)}` : path;
  const home = full !== path;
  // A backslash separates folders on Windows only; elsewhere it is part of a name.
  const separator = detectPlatform() === "windows" ? /[\\/]/ : "/";
  return (home || absolute(full)) && !full.split(separator).includes("..")
    ? undefined
    : `${path} is not a full path`;
}
