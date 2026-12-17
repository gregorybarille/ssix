import { useEffect, useMemo, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { useSuggestions } from "@/hooks/useSuggestions";
import { fillVariables, snippetVariables } from "@/services/snippets";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import type { ScriptPlatform } from "@/types";

const SHOWN = 8;
/** The history's list cuts a command at 200 characters: one that long may not be whole. */
const CUT_AT = 200;

interface CommandFieldProps extends Omit<ComponentProps<typeof Textarea>, "value" | "onChange"> {
  value: string;
  onChange: (value: string) => void;
  /** A command run before was picked; a snippet does not say what reads it. */
  onPick: (command: string, platform?: ScriptPlatform) => void;
}

/** The command to run, with the snippets and the commands run before that match it as it is typed. */
export function CommandField({ value, onChange, onPick, ...textareaProps }: CommandFieldProps) {
  const snippets = useSnippetsStore((s) => s.snippets);
  const runs = useRunHistoryStore((s) => s.runs);
  const fetchRuns = useRunHistoryStore((s) => s.fetchRuns);
  useEffect(() => void fetchRuns(), [fetchRuns]);

  const options = useMemo(() => {
    const found = new Map<string, { note?: string; platform?: ScriptPlatform }>();
    for (const { snippet_id, interpreter, command, platform } of runs) {
      // A run of a snippet is the snippet's; one in several lines would not read here.
      if (snippet_id || interpreter || [...command].length >= CUT_AT || command.trim().includes("\n")) continue;
      if (!found.has(command.trim())) found.set(command.trim(), { platform });
    }
    for (const { name, command } of snippets) {
      // One with variables asks for their values: it is picked above, as a snippet.
      if (snippetVariables(command).length > 0) continue;
      const text = fillVariables(command, new Map());
      found.set(text, { ...found.get(text), note: name });
    }
    return [...found].map(([text, rest]) => ({ key: text, text, ...rest }));
  }, [snippets, runs]);

  const { fieldProps, list } = useSuggestions({
    options,
    value,
    onType: onChange,
    onPick: ({ text, platform }) => onPick(text, platform),
    label: "Snippets and commands run before",
    testId: "command-suggestion",
    limit: SHOWN,
  });
  return (
    <div className="space-y-1">
      <Textarea
        {...textareaProps}
        {...fieldProps}
        // A field of several lines cannot be a combobox.
        role={undefined}
        aria-expanded={undefined}
        // The arrows are the text's own, unless the list is open or there is no text.
        onKeyDown={(e) => {
          if (list || value === "") fieldProps.onKeyDown(e);
        }}
      />
      {list}
    </div>
  );
}
