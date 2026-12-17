import type { EnvVar } from "@/types";

/** Mirrors `validate` in `src-tauri/src/ssh/env.rs`. */
export const ENV_MAX = 32;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** In bytes as typed, where a quote or a backslash takes four. */
const VALUE_MAX = 900;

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
  (vars ?? []).forEach(({ name: typed, value }, index) => {
    const name = typed.trim();
    if (!name && !value) return;
    if (!name) errors[index] = "A name is required";
    else if (!NAME.test(name)) {
      errors[index] = "A name has letters, digits and _, does not start with a digit, and is at most 64 long";
    } else if (seen.has(name)) errors[index] = `${name} is already in the list`;
    else if (CONTROL.test(value) || new TextEncoder().encode(value.replace(/['\\]/g, "four")).length > VALUE_MAX) {
      errors[index] = `A value must be ${VALUE_MAX} characters or fewer, with no control characters`;
    }
    seen.add(name);
  });
  return errors;
}
