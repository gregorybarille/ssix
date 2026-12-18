import { useState } from "react";
import { X } from "lucide-react";
import type { ITheme } from "@xterm/xterm";
import { DEFAULT_HIGHLIGHT_RULES, HIGHLIGHT_RULES_MAX, highlightWordError } from "@/lib/settingsValidation";
import { terminalTheme } from "@/lib/terminalTheme";
import { HIGHLIGHT_COLORS, type HighlightColor, type HighlightRule } from "@/types";
import { ContextMenu, isContextMenuKey, useContextMenu } from "@/components/common/ContextMenu";
import { FieldError, invalidAria } from "@/components/connections/ConnectionFormFields";
import { Button } from "../ui/button";
import { FieldLabel } from "../ui/field-help";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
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
  // As most terminals show them; a connection's own scheme may differ.
  const swatches = terminalTheme(form.theme, form.terminal_color_scheme);
  const save = (next: HighlightRule[]) => applySettings({ highlight_rules: next });
  const remove = (word: string) => {
    setError(undefined);
    save(rules.filter((rule) => rule.word !== word));
  };
  // A row's menu: the same Remove as its ✕.
  const menu = useContextMenu();
  const [menuFor, setMenuFor] = useState<string | null>(null);

  const add = () => {
    const problem = highlightWordError(word, rules);
    setError(problem);
    if (problem) return;
    save([...rules, { word: word.trim(), color }]);
    setWord("");
  };

  const has = (word: string) => rules.some((rule) => rule.word.toLowerCase() === word.toLowerCase());
  const missingDefaults = DEFAULT_HIGHLIGHT_RULES.filter((rule) => !has(rule.word));
  const addDefaults = () => {
    setError(undefined);
    save([...rules, ...missingDefaults].slice(0, HIGHLIGHT_RULES_MAX));
  };

  return (
    <div className="space-y-2" data-testid="settings-highlight">
      <FieldLabel
        htmlFor="highlight-word"
        helpId="highlight-word-description"
        help="Coloured wherever they appear in terminal output, as whole words and ignoring case. Only the screen changes: what is sent to the server and written to session logs stays as it was. When two words overlap, the one higher in the list wins. The list starts with log levels and failure words."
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
              onContextMenu={(e) => {
                // Not from its open colour list, which React counts as inside.
                if (!e.currentTarget.contains(e.target as Node)) return;
                setMenuFor(rule.word);
                menu.open(e);
              }}
              // Shift+F10 on its colour or its ✕.
              onKeyDown={(e) => {
                if (!e.currentTarget.contains(e.target as Node)) return;
                if (isContextMenuKey(e)) setMenuFor(rule.word);
                menu.onKeyDown(e);
              }}
            >
              <span className="flex min-w-0 flex-1">
                <span
                  className="truncate rounded px-1 font-mono text-sm"
                  // On the terminal's own background: a dark scheme's colours are too pale on a light app.
                  style={{ color: swatches[rule.color], backgroundColor: swatches.background }}
                >
                  {rule.word}
                </span>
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
                title="Remove"
                data-testid="settings-highlight-remove"
                onClick={() => remove(rule.word)}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {menu.state && menuFor && (
        <ContextMenu
          position={menu.state}
          onClose={menu.close}
          ariaLabel={`Actions for ${menuFor}`}
          items={[
            {
              label: "Remove",
              icon: <X className="h-3.5 w-3.5" />,
              onClick: () => remove(menuFor),
              testId: "settings-highlight-menu-remove",
            },
          ]}
        />
      )}
      <div className="flex items-center gap-2">
        <Input
          id="highlight-word"
          value={word}
          placeholder="timeout"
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
        <Button type="button" variant="outline" className="min-w-28" disabled={!word.trim()} onClick={add} data-testid="settings-highlight-add">
          Add
        </Button>
      </div>
      <FieldError id="highlight-word-error" message={error} testId="settings-highlight-error" />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={missingDefaults.length === 0 || rules.length >= HIGHLIGHT_RULES_MAX}
        onClick={addDefaults}
        title="Add the default words"
        aria-label="Add the default words"
        data-testid="settings-highlight-defaults"
      >
        Defaults
      </Button>
      <div className="flex items-start justify-between gap-4 pt-2">
        <FieldLabel
          htmlFor="highlight-timestamps"
          className="cursor-pointer"
          helpId="highlight-timestamps-description"
          help="Colours dates and times in terminal output, in blue: 2026-12-07T10:15:00Z, 2026-12-07 10:15:00, Dec  7 10:15:00 and 10:15:00."
        >
          Colour timestamps
        </FieldLabel>
        <Switch
          id="highlight-timestamps"
          checked={form.highlight_timestamps}
          onCheckedChange={(v) => applySettings({ highlight_timestamps: v })}
          aria-describedby="highlight-timestamps-description"
          data-testid="settings-highlight-timestamps"
        />
      </div>
    </div>
  );
}
