import { useEffect, useMemo, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { useSuggestions } from "@/hooks/useSuggestions";
import { runnableId } from "@/services/run";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";

const SHOWN = 8;

interface CommandFieldProps extends Omit<ComponentProps<typeof Textarea>, "value" | "onChange"> {
  value: string;
  onChange: (value: string) => void;
  /** A snippet was picked: it is run as itself, since it can ask for values. */
  onPickSnippet: (id: string) => void;
}

/** The command to run, with the snippets and the commands run before that match it as it is typed. */
export function CommandField({ value, onChange, onPickSnippet, ...textareaProps }: CommandFieldProps) {
  const snippets = useSnippetsStore((s) => s.snippets);
  const runs = useRunHistoryStore((s) => s.runs);
  const fetchRuns = useRunHistoryStore((s) => s.fetchRuns);
  useEffect(() => void fetchRuns(), [fetchRuns]);

  const options = useMemo(() => {
    const saved = snippets.map((item) => ({
      key: runnableId({ kind: "snippet", item }),
      text: item.command,
      note: item.name,
    }));
    // A run of a snippet is the snippet's; one in several lines would not read here.
    const typed = runs.filter((r) => !r.snippet_id && !r.interpreter && !r.command.trim().includes("\n"));
    const commands = [...new Set(typed.map((r) => r.command.trim()))].filter(
      (command) => !snippets.some((s) => s.command === command),
    );
    return [...commands.map((command) => ({ key: `ran:${command}`, text: command })), ...saved];
  }, [snippets, runs]);

  const { fieldProps, list } = useSuggestions({
    options,
    value,
    onType: onChange,
    onPick: ({ key, text }) => (key.startsWith("ran:") ? onChange(text) : onPickSnippet(key)),
    label: "Snippets and commands run before",
    testId: "command-suggestion",
    limit: SHOWN,
  });
  return (
    <div className="space-y-1">
      <Textarea
        {...textareaProps}
        {...fieldProps}
        // The arrows are the text's own, unless the list is open or there is no text.
        onKeyDown={(e) => {
          if (list || value === "") fieldProps.onKeyDown(e);
        }}
      />
      {list}
    </div>
  );
}
