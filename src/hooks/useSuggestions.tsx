import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useListboxNavigation } from "@/hooks/useListboxNavigation";
import { cn } from "@/lib/utils";

export interface Suggestion {
  key: string;
  /** What the field holds once it is picked, and what is shown. */
  text: string;
  /** Matched as well, and shown beside it. */
  note?: string;
}

interface SuggestionsOptions<T extends Suggestion> {
  options: readonly T[];
  value: string;
  /** The field was typed in. */
  onType: (value: string) => void;
  onPick: (option: T) => void;
  /** Names the list. */
  label: string;
  /** Each option's test id; its `data-name` is its text. */
  testId: string;
  /** Show no more than this many at once. */
  limit?: number;
  /** A click in the field opens the list too, not only typing and the arrows. */
  opensOnClick?: boolean;
}

/**
 * Suggestions under a text field (ARIA combobox with a list popup). The list
 * sits in the flow of the form rather than floating over it, so a side panel's
 * scroll area can never clip it.
 *
 * Enter takes the option the arrow keys reached; with none reached it stays the
 * field's own, so what merely resembles an option stays what was typed.
 */
export function useSuggestions<T extends Suggestion>({
  options,
  value,
  onType,
  onPick,
  label,
  testId,
  limit = Infinity,
  opensOnClick = false,
}: SuggestionsOptions<T>) {
  const listboxId = `${useId()}-suggestions`;
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [navigated, setNavigated] = useState(false);

  const matches = useMemo(() => {
    const typed = value.trim();
    const text = typed.toLowerCase();
    const matching = showAll
      ? options
      : options.filter((o) => o.text !== typed && `${o.text}\n${o.note ?? ""}`.toLowerCase().includes(text));
    return matching.slice(0, limit);
  }, [options, value, showAll, limit]);

  const close = () => {
    setOpen(false);
    setShowAll(false);
    setNavigated(false);
  };
  const choose = (index: number) => {
    onPick(matches[index]);
    close();
  };
  const nav = useListboxNavigation({ count: matches.length, onChoose: choose });
  const shown = open && matches.length > 0;

  // Radix hears Escape on the document while it is on its way down, so a
  // handler on the input would be too late to keep the panel open.
  useEffect(() => {
    if (!shown) return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [shown]);

  // A press elsewhere takes the focus away. The list closes once it is released:
  // what is under the list would otherwise move from under the pointer, and the
  // click be lost.
  const pressed = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    if (!shown) return;
    left.current = false;
    const onPress = () => {
      pressed.current = true;
    };
    const onRelease = () => {
      pressed.current = false;
      setTimeout(() => left.current && close());
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    return () => {
      pressed.current = false;
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
    };
  }, [shown]);

  const onKeyDown = (e: KeyboardEvent) => {
    // The arrows and Enter belong to an IME while it composes.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // With a modifier, they select text.
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) return;
      if (shown && navigated) {
        nav.onKeyDown(e);
      } else {
        e.preventDefault();
        // With nothing matching what is typed, the arrows offer them all.
        if (matches.length === 0) setShowAll(true);
        setOpen(true);
        setNavigated(true);
        const count = matches.length || Math.min(options.length, limit);
        nav.setActiveIndex(e.key === "ArrowDown" ? 0 : count - 1);
      }
    } else if (e.key === "Enter" && shown && navigated) {
      nav.onKeyDown(e);
    }
  };

  const active = shown && navigated ? nav.activeIndex : -1;

  return {
    /** Open the list on every option, or close it. */
    toggleAll: () => {
      if (shown && showAll) return close();
      setOpen(true);
      setShowAll(true);
    },
    /** Spread on the field. */
    fieldProps: {
      role: "combobox",
      "aria-autocomplete": "list" as const,
      "aria-expanded": shown,
      "aria-controls": listboxId,
      "aria-activedescendant": active >= 0 ? `${listboxId}-${active}` : undefined,
      value,
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        onType(e.target.value);
        setOpen(opensOnClick || e.target.value.trim() !== "");
        setShowAll(false);
        setNavigated(false);
        nav.setActiveIndex(0);
      },
      onClick: () => opensOnClick && setOpen(true),
      onBlur: () => {
        left.current = true;
        if (!pressed.current) close();
      },
      onKeyDown,
    },
    /** Goes under the field. */
    list: shown && (
      <div
        {...nav.listProps}
        id={listboxId}
        role="listbox"
        aria-label={label}
        // Keep the focus in the field.
        onMouseDown={(e) => e.preventDefault()}
        className="max-h-40 overflow-y-auto rounded-md border border-input bg-background py-1 text-sm"
      >
        {matches.map(({ key, text, note }, index) => (
          <div
            {...nav.rowProps(index)}
            key={key}
            id={`${listboxId}-${index}`}
            role="option"
            aria-selected={index === active}
            data-testid={testId}
            data-name={text}
            onClick={() => choose(index)}
            className={cn(
              "flex cursor-pointer gap-3 px-3 py-1.5 transition-colors",
              index === active ? "bg-accent" : "hover:bg-accent/60",
            )}
            title={text}
          >
            <span className="min-w-0 flex-1 truncate">{text}</span>
            {note && <span className="max-w-[40%] shrink-0 truncate text-muted-foreground">{note}</span>}
          </div>
        ))}
      </div>
    ),
  };
}
