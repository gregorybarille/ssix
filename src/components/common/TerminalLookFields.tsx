import { ChoiceSelect, type Choice } from "@/components/connections/form/ChoiceSelect";
import { TERMINAL_PALETTES } from "@/lib/terminalTheme";
import { FONT_FAMILIES, FONT_SIZES } from "@/types";

/** The choice that clears an override. */
const DEFAULT_CHOICE = "default";

export interface TerminalLookValue {
  font_family?: string | null;
  font_size?: number | null;
  color_scheme?: string | null;
}

/** A saved value the list does not offer stays visible, so the form never hides what is stored. */
function choicesFor(unset: string, offered: Choice[], value: string, savedLabel: string): Choice[] {
  const choices = [{ value: DEFAULT_CHOICE, label: unset }, ...offered];
  return choices.some((choice) => choice.value === value) ? choices : [...choices, { value, label: savedLabel }];
}

/** Font, size and colour scheme of a terminal: every terminal's in Settings, one connection's in its form. */
export function TerminalLookFields({
  look,
  unset,
  ids,
  testIds,
  schemeError,
  onChange,
}: {
  look: TerminalLookValue;
  /** What leaving a choice unset is called. */
  unset: { font: string; scheme: string };
  /** What the fields' ids and test ids start with. */
  ids: string;
  testIds: string;
  schemeError?: string;
  /** Only the key that changed; undefined clears it. */
  onChange: (partial: { font_family?: string; font_size?: number; color_scheme?: string }) => void;
}) {
  // Blank is stored as unset, but an older file can hold it, and no Select item may have it.
  const family = look.font_family?.trim() || DEFAULT_CHOICE;
  const size = look.font_size == null ? DEFAULT_CHOICE : String(look.font_size);
  const scheme = look.color_scheme?.trim() || DEFAULT_CHOICE;
  const picked = (choice: string) => (choice === DEFAULT_CHOICE ? undefined : choice);

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <ChoiceSelect
          id={`${ids}_font_family`}
          label="Font"
          testId={`${testIds}-font-family`}
          value={family}
          choices={choicesFor(unset.font, FONT_FAMILIES.map((name) => ({ value: name, label: name })), family, family)}
          onChange={(choice) => onChange({ font_family: picked(choice) })}
        />
        <ChoiceSelect
          id={`${ids}_font_size`}
          label="Font size"
          testId={`${testIds}-font-size`}
          value={size}
          choices={choicesFor(
            unset.font,
            FONT_SIZES.map((px) => ({ value: String(px), label: `${px}px` })),
            size,
            `${size}px`,
          )}
          onChange={(choice) => onChange({ font_size: choice === DEFAULT_CHOICE ? undefined : Number(choice) })}
        />
      </div>
      <ChoiceSelect
        id={`${ids}_color_scheme`}
        label="Color scheme"
        testId={`${testIds}-color-scheme`}
        value={scheme}
        choices={choicesFor(
          unset.scheme,
          TERMINAL_PALETTES.map(({ id, label }) => ({ value: id, label })),
          scheme,
          `${scheme} (no longer available)`,
        )}
        error={schemeError}
        onChange={(choice) => onChange({ color_scheme: picked(choice) })}
      />
    </>
  );
}
