import type { EnvVar } from "@/types";
import { CONTROL } from "@/lib/settingsValidation";

/** Mirrors `validate` in `src-tauri/src/ssh/env.rs`. */
export const ENV_MAX = 32;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** In bytes as typed, where a quote or a backslash takes four. */
const VALUE_MAX = 900;
const TOTAL_MAX = 1200;
export const OF_THE_SHELL = `
  ARGC BASHOPTS BASH_VERSINFO EGID EUID GID HISTCMD LINENO PPID SHELLOPTS TTYIDLE UID
  ZSH_EVAL_CONTEXT ZSH_SUBSHELL aliases argv builtins cdpath commands dis_aliases
  dis_builtins dis_functions dis_functions_source dis_galiases dis_patchars dis_reswords
  dis_saliases fignore fpath funcfiletrace funcsourcetrace funcstack functions
  functions_source functrace galiases history historywords jobdirs jobstates jobtexts
  keymaps mailpath manpath module_path modules nameddirs options parameters patchars path
  pipestatus psvar reswords saliases signals status termcap terminfo userdirs usergroups
  widgets zsh_eval_context zsh_scheduled_events`
  .trim()
  .split(/\s+/);

/** The variables as they are saved: names trimmed, rows left blank dropped. */
export function envPayload(vars: EnvVar[] | undefined): EnvVar[] | undefined {
  const kept = (vars ?? [])
    .map(({ name, value }) => ({ name: name.trim(), value }))
    .filter(({ name, value }) => name || value);
  return kept.length > 0 ? kept : undefined;
}

/** Why each row cannot be saved, by its position. Empty when all can. */
export function envErrors(vars: EnvVar[] | undefined): Record<number, string> {
  const errors: Record<number, string> = {};
  const seen = new Set<string>();
  let total = 0;
  (vars ?? []).forEach(({ name: typed, value }, index) => {
    const name = typed.trim();
    if (!name && !value) return;
    if (!name) errors[index] = "A name is required";
    else if (!NAME.test(name)) {
      errors[index] = "A name has letters, digits and _, does not start with a digit, and is at most 64 long";
    } else if (seen.has(name)) errors[index] = `${name} is already in the list`;
    else if (OF_THE_SHELL.includes(name)) errors[index] = `${name} belongs to the shell and cannot be set`;
    const size = new TextEncoder().encode(value.replace(/['\\]/g, "four")).length;
    // As typed: A='x' and a space.
    total += name.length + size + 4;
    if (errors[index]) {
      // One reason is enough.
    } else if (CONTROL.test(value) || size > VALUE_MAX) {
      errors[index] = `A value must be ${VALUE_MAX} characters or fewer, with no control characters`;
    } else if (total > TOTAL_MAX) {
      errors[index] = `The variables must be ${TOTAL_MAX} characters or fewer in all`;
    }
    seen.add(name);
  });
  return errors;
}
