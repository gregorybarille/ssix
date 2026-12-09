import { useState, type ComponentProps } from "react";
import { useDraft } from "@/hooks/useDraft";
import { Input } from "./input";

interface NumberInputProps
  extends Omit<ComponentProps<typeof Input>, "type" | "value" | "onChange" | "onBlur"> {
  value: number;
  /** The number a text stands for, held to its range; `undefined` when it holds none. */
  parse: (text: string) => number | undefined;
  /** Called when the field is left with a different number. */
  onCommit: (value: number) => void;
}

/**
 * A number field whose text can be edited freely: emptied, or typed over digit
 * by digit. It becomes a number, held to its range, only when the field is
 * left, or taken off screen: a shortcut can change the view without a blur.
 * A text without a number gives way to `value` again.
 */
export function NumberInput({ value, parse, onCommit, ...props }: NumberInputProps) {
  const { draft, onChange, onBlur } = useDraft((text) => {
    const parsed = parse(text);
    if (parsed !== undefined && parsed !== value) onCommit(parsed);
  });
  return <Input {...props} type="number" value={draft ?? value} onChange={onChange} onBlur={onBlur} />;
}

interface CommitInputProps
  extends Omit<ComponentProps<typeof Input>, "value" | "onChange" | "onBlur"> {
  value: string;
  /** Called with the text when the field is left, or taken off screen, changed. */
  onCommit: (text: string) => void;
}

/** A text field that saves when it is done being edited, as NumberInput does. */
export function CommitInput({ value, onCommit, ...props }: CommitInputProps) {
  const { draft, onChange, onBlur } = useDraft((text) => {
    if (text !== value) onCommit(text);
  });
  return <Input {...props} value={draft ?? value} onChange={onChange} onBlur={onBlur} />;
}

interface OptionalNumberInputProps
  extends Omit<ComponentProps<typeof Input>, "type" | "value" | "onChange" | "onBlur"> {
  /** `undefined` leaves the field empty. */
  value: number | undefined;
  /** The number a text stands for, held to its range; `undefined` when it holds none. */
  parse: (text: string) => number | undefined;
  onChange: (value: number | undefined) => void;
  /**
   * What is wrong with a typed text, or `null`. Wrong text stays on screen,
   * marked `data-invalid-input` with its message under it, so the form can
   * refuse the save instead of storing the number `parse` held it to.
   */
  check?: (text: string) => string | null;
  /** Id of the message element; required with `check`. */
  errorId?: string;
}

/**
 * The same for a number a form may leave unset. The form holds the number from
 * the first digit, as Enter saves it without leaving the field; what was typed
 * stays on screen until the field is left, and only then shows its range.
 */
export function OptionalNumberInput({
  value,
  parse,
  onChange,
  check,
  errorId,
  ...props
}: OptionalNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  // Letters in a number field: the browser reports an empty value, which would clear the setting.
  const [unreadable, setUnreadable] = useState(false);
  const problem = unreadable
    ? "Enter a number, or leave it empty"
    : draft !== null && check
      ? check(draft)
      : null;
  const describedBy = [props["aria-describedby"], problem ? errorId : undefined]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <Input
        {...props}
        type="number"
        value={draft ?? value ?? ""}
        onChange={(e) => {
          const bad = e.target.validity?.badInput ?? false;
          setUnreadable(bad);
          setDraft(e.target.value);
          if (!bad) onChange(parse(e.target.value));
        }}
        onBlur={() => {
          if (!problem) setDraft(null);
        }}
        aria-describedby={describedBy || undefined}
        {...(problem ? { "aria-invalid": true, "data-invalid-input": "" } : {})}
      />
      {problem && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}
