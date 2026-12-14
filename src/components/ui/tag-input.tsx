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
  /**
   * Space adds the tag too, for one-word tags typed in a row ("web prod eu").
   * Off by default: a snippet's tags can be several words ("needs review").
   */
  commitOnSpace?: boolean;
}

/**
 * Chip-style tag editor.
 *
 * Commit keys: Enter or Comma, and Space with `commitOnSpace`. Space is
 * not a commit key by default (P2-A9): multi-word tags like "needs review"
 * are valid where they are wanted. A key pressed while an input method is
 * composing (Japanese, Chinese) belongs to the composition, never commits.
 * Backspace on an empty buffer removes the last chip. Duplicates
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
  commitOnSpace = false,
}: TagInputProps) {
  const [draft, setDraft] = useState("");

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (value.some((t) => t.toLowerCase() === lower)) {
      setDraft("");
      return;
    }
    onChange([...value, trimmed]);
    setDraft("");
  };

  const removeAt = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === "," || (commitOnSpace && e.key === " ")) {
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
