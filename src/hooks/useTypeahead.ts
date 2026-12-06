import { useCallback, useRef } from "react";
import type { KeyboardEvent } from "react";
import { typeaheadMatch } from "@/lib/folders";

/** How long a pause starts a new word. */
const TYPEAHEAD_RESET_MS = 500;

/**
 * Type-ahead for a list: letters typed in quick succession jump to the first
 * row, after the current one, whose label starts with them.
 *
 * The returned function takes every key a row hears. For a key that types, it
 * claims the event and returns the row to move to (-1 for none); for any other
 * key it returns null and leaves the event alone.
 */
export function useTypeahead() {
  const word = useRef({ text: "", at: 0 });
  return useCallback((e: KeyboardEvent, labels: () => string[], from: number): number | null => {
    const running = word.current.text !== "" && e.timeStamp - word.current.at <= TYPEAHEAD_RESET_MS;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    // Space activates a row, so it starts no word, but a name can have one in it.
    if (printable && (e.key !== " " || running)) {
      e.preventDefault();
      const text = (running ? word.current.text : "") + e.key;
      word.current = { text, at: e.timeStamp };
      return typeaheadMatch(labels(), from, text);
    }
    // Any other key ends the word, but for a Shift on its way to a capital.
    if (e.key !== "Shift") word.current = { text: "", at: 0 };
    return null;
  }, []);
}
