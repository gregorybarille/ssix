import { useState, KeyboardEvent } from "react";
import { Badge } from "./badge";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

interface TagInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  id?: string;
  className?: string;
  /**
   * Forwarded to the inner <input> so callers can wire an error
   * (`invalidAria`) — same contract as the shared <Input> primitive.
   */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/**
 * Chip-style tag editor.
 *
 * Commit keys: Enter, Comma or Space, the same in every tag field, so
 * `web prod eu` typed in one go gives three tags. A tag is one word: text
 * pasted or left on blur is split on spaces and commas too. (This replaces
 * P2-A9, which kept Space for multi-word tags; tags saved before with a
 * space are kept and shown as they are.) A key pressed while an input
 * method is composing (Japanese, Chinese) belongs to the composition,
 * never commits. Backspace on an empty buffer removes the last chip. Duplicates
 * are deduped case-insensitively. The chip strip is exposed as a
 * `role="list"` so AT announces "list, 3 items" rather than a
 * shapeless run of badges.
 */
export function TagInput({
  value,
  onChange,
  placeholder,
  id,
  className,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: TagInputProps) {
  const [draft, setDraft] = useState("");

  const commit = (raw: string) => {
    const next = [...value];
    for (const word of raw.split(/[\s,]+/)) {
      if (!word) continue;
      const lower = word.toLowerCase();
      if (!next.some((t) => t.toLowerCase() === lower)) next.push(word);
    }
    setDraft("");
    if (next.length !== value.length) onChange(next);
  };

  const removeAt = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // WebKit ends the composition before the keydown of the key that confirms
    // it, which then only shows as keyCode 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === "," || e.key === " ") {
      e.preventDefault();
      commit(draft);
    } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div
      className={cn(
        // The same box as `<Input>`: fill, padding, shadow and focus ring.
        "flex flex-wrap gap-1.5 items-center rounded-md border border-input bg-transparent px-3 py-1 min-h-9 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30",
        // As `<Input>` marks a refused value.
        ariaInvalid && "border-destructive ring-destructive/20 dark:ring-destructive/40",
        className,
      )}
    >
      {value.length > 0 && (
        <ul role="list" aria-label="Tags" className="contents">
          {value.map((tag, i) => (
            <li role="listitem" key={`${tag}-${i}`} className="contents">
              <Badge variant="secondary" className="gap-1 pr-1">
                {tag}
                <button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  onClick={() => removeAt(i)}
                  className="rounded-sm hover:bg-destructive/20 hover:text-destructive p-0.5"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <input
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => commit(draft)}
        placeholder={value.length === 0 ? placeholder : ""}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        spellCheck={false}
        className="flex-1 min-w-[80px] bg-transparent outline-none text-base md:text-sm placeholder:text-placeholder"
      />
    </div>
  );
}
