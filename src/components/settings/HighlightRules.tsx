import { useState } from "react";
import { X } from "lucide-react";
import type { ITheme } from "@xterm/xterm";
import { highlightWordError } from "@/lib/settingsValidation";
import { terminalTheme } from "@/lib/terminalTheme";
import { HIGHLIGHT_COLORS, type HighlightColor, type HighlightRule } from "@/types";
import { FieldError, invalidAria } from "../ConnectionFormFields";
import { Button } from "../ui/button";
import { FieldLabel } from "../ui/field-help";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import type { SettingsSectionProps } from "./section";

const COLOR_LABELS: Record<HighlightColor, string> = {
  red: "Red",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  magenta: "Magenta",
  cyan: "Cyan",
};

function ColorSelect({
  value,
  onChange,
  label,
  swatches,
  testId,
}: {
  value: HighlightColor;
  onChange: (color: HighlightColor) => void;
  label: string;
  swatches: ITheme;
  testId: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as HighlightColor)}>
      <SelectTrigger className="w-32 shrink-0" aria-label={label} data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {HIGHLIGHT_COLORS.map((color) => (
          <SelectItem key={color} value={color}>
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="size-3 rounded-full"
                style={{ backgroundColor: swatches[color] }}
              />
              {COLOR_LABELS[color]}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Words coloured in terminal output (`highlight_rules`); see `docs/terminal-ux.md`. */
export function HighlightRules({ form, applySettings }: SettingsSectionProps) {
  const rules = form.highlight_rules;
  const [word, setWord] = useState("");
  const [color, setColor] = useState<HighlightColor>("red");
  const [error, setError] = useState<string>();
  // The colours of the app's default terminal theme; a connection's own scheme may differ.
  const swatches = terminalTheme(form.theme);
  const save = (next: HighlightRule[]) => applySettings({ highlight_rules: next });

  const add = () => {
    const problem = highlightWordError(word, rules);
    setError(problem);
    if (problem) return;
    save([...rules, { word: word.trim(), color }]);
    setWord("");
  };

  return (
    <div className="space-y-2" data-testid="settings-highlight">
      <FieldLabel
        htmlFor="highlight-word"
        helpId="highlight-word-description"
        help="Coloured wherever they appear in terminal output, as whole words and ignoring case. Only the screen changes: what is sent to the server and written to session logs stays as it was. When two words overlap, the one higher in the list wins."
      >
        Highlighted words
      </FieldLabel>
      {rules.length > 0 && (
        <ul className="space-y-1" aria-label="Highlighted words">
          {rules.map((rule, index) => (
            <li
              key={rule.word}
              className="flex items-center gap-2"
              data-testid="settings-highlight-rule"
              data-name={rule.word}
            >
              <span
                className="min-w-0 flex-1 truncate font-mono text-sm"
                style={{ color: swatches[rule.color] }}
              >
                {rule.word}
              </span>
              <ColorSelect
                value={rule.color}
                label={`Colour of ${rule.word}`}
                swatches={swatches}
                testId="settings-highlight-rule-color"
                onChange={(next) =>
                  save(rules.map((r, i) => (i === index ? { ...r, color: next } : r)))
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Stop highlighting ${rule.word}`}
                data-testid="settings-highlight-remove"
                onClick={() => {
                  setError(undefined);
                  save(rules.filter((_, i) => i !== index));
                }}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input
          id="highlight-word"
          value={word}
          placeholder="error"
          className="placeholder:text-placeholder"
          aria-describedby={error ? "highlight-word-error" : "highlight-word-description"}
          {...invalidAria(error, "highlight-word-error")}
          data-testid="settings-highlight-word"
          onChange={(e) => {
            setWord(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            // The Enter that picks an input method's candidate is not an add.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <ColorSelect
          value={color}
          label="Colour of the new word"
          swatches={swatches}
          testId="settings-highlight-color"
          onChange={setColor}
        />
        <Button type="button" variant="outline" className="min-w-28" onClick={add} data-testid="settings-highlight-add">
          Add
        </Button>
      </div>
      <FieldError id="highlight-word-error" message={error} testId="settings-highlight-error" />
    </div>
  );
}
