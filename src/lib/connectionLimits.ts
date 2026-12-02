// Same limits and words as `validate_look_and_args` in
// `src-tauri/src/commands/connections.rs`. The colour is a radio group of
// known names, so only the typed fields are checked here.

import { CONTROL } from "@/lib/settingsValidation";

function textError(label: string, value: string, max: number): string | undefined {
  return [...value].length > max || CONTROL.test(value)
    ? `${label} must be ${max} characters or fewer, with no control characters`
    : undefined;
}

/** Why the backend would refuse the extra arguments or the tags. */
export function connectionTextErrors(fields: {
  extra_args?: string;
  tags?: string[];
}): { extra_args?: string; tags?: string } {
  const errors: { extra_args?: string; tags?: string } = {};
  const args = textError("Additional SSH arguments", fields.extra_args ?? "", 1024);
  if (args) errors.extra_args = args;
  // Counted as stored: trimmed, without blanks or case-insensitive repeats.
  const seen = new Set<string>();
  const tags = (fields.tags ?? [])
    .map((tag) => tag.trim())
    .filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()));
  const tagError =
    tags.length > 64
      ? "A connection can have at most 64 tags"
      : tags.map((tag) => textError("A tag", tag, 64)).find(Boolean);
  if (tagError) errors.tags = tagError;
  return errors;
}
