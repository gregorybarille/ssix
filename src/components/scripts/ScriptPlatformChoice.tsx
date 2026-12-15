import type { ScriptPlatform } from "@/types";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { PLATFORM_LABELS } from "@/lib/scripts";
import { cn } from "@/lib/utils";

interface ScriptPlatformChoiceProps {
  /** Prefix of the ids and test ids: `<prefix>-platform-heading`, `<prefix>-platform-<value>`. */
  prefix: string;
  value: ScriptPlatform;
  onChange: (platform: ScriptPlatform) => void;
}

/** "Runs on": the kind of host a script or a command is written for. */
export function ScriptPlatformChoice({ prefix, value, onChange }: ScriptPlatformChoiceProps) {
  const headingId = `${prefix}-platform-heading`;
  return (
    <div className="space-y-2">
      <Label id={headingId}>Runs on</Label>
      <RadioGroup
        aria-labelledby={headingId}
        value={value}
        onValueChange={(v) => onChange(v as ScriptPlatform)}
        className="flex flex-wrap gap-2"
      >
        {(Object.keys(PLATFORM_LABELS) as ScriptPlatform[]).map((platform) => (
          <RadioGroupItem
            key={platform}
            value={platform}
            className={cn(
              "px-3 py-1 text-sm rounded-md border transition-colors",
              "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
              "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
            )}
            data-testid={`${prefix}-platform-${platform}`}
          >
            {PLATFORM_LABELS[platform]}
          </RadioGroupItem>
        ))}
      </RadioGroup>
    </div>
  );
}
