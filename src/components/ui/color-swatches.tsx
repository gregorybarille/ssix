import { RadioGroup, RadioGroupItem } from "./radio-group";
import { colorCss, OPEN_COLORS } from "@/lib/colors";
import { cn } from "@/lib/utils";

const NONE = "__none__";

interface ColorSwatchesProps {
  /** An Open Color name, or none. */
  value: string | undefined;
  onChange: (color: string | undefined) => void;
  "aria-labelledby"?: string;
  "aria-label"?: string;
  /** What the first choice says: no colour, or what no colour falls back to. `null`: there is always a colour. */
  noneLabel?: string | null;
}

/**
 * "None" and a round swatch per Open Color, as radios: a connection's colour,
 * a tag's colour. A flex row that wraps, so it leaves out `orientation` and
 * every arrow key moves (see `AppearanceSection`).
 */
export function ColorSwatches({
  value,
  onChange,
  "aria-labelledby": labelledBy,
  "aria-label": label,
  noneLabel = "None",
}: ColorSwatchesProps) {
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      aria-label={label}
      value={value ?? NONE}
      onValueChange={(v) => onChange(v === NONE ? undefined : v)}
      className="flex flex-wrap gap-2"
    >
      {noneLabel !== null && <RadioGroupItem
        value={NONE}
        // What None falls back to is said too, not only shown.
        aria-label={noneLabel === "None" ? "No color" : `No color (${noneLabel})`}
        className={cn(
          "px-2 py-1 text-xs rounded-md border transition-colors",
          "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
          "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
        )}
      >
        {noneLabel}
      </RadioGroupItem>}
      {OPEN_COLORS.map((c) => (
        <RadioGroupItem
          key={c}
          value={c}
          aria-label={c}
          className={cn(
            "h-7 w-7 rounded-full border transition-all",
            "data-[state=checked]:ring-2 data-[state=checked]:ring-primary data-[state=checked]:ring-offset-2 data-[state=checked]:ring-offset-background",
            "data-[state=unchecked]:border-transparent data-[state=unchecked]:hover:scale-110",
          )}
          style={{ backgroundColor: colorCss(c) }}
        />
      ))}
    </RadioGroup>
  );
}
