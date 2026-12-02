import { useEffect, useState, type ChangeEvent, type FocusEvent } from "react";
import { useLatestCallback } from "@/hooks/useLatestCallback";

/**
 * Text typed into a field, handed to `leave` when the field is left or taken
 * off screen: a shortcut can change the view without a blur. A blur hands
 * over what the field shows, which a change without an input event (WebDriver's
 * clearValue, say) still updates.
 */
export function useDraft(leave: (text: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = useLatestCallback(() => {
    if (draft !== null) leave(draft);
  });
  useEffect(() => commit, [commit]);
  return {
    draft,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    onBlur: (e: FocusEvent<HTMLInputElement>) => {
      leave(e.currentTarget.value);
      setDraft(null);
    },
  };
}
