import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { useSuggestions } from "@/hooks/useSuggestions";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { SingleFieldInputProps } from "@/components/ui/single-field-dialog";

interface FolderPickerProps extends SingleFieldInputProps {
  /** Existing folders to choose from. */
  folders: string[];
}

/**
 * A folder path: type a new one, or pick an existing one from the list that
 * opens under the field.
 */
export function FolderPicker({ folders, value, onChange, className, ...inputProps }: FolderPickerProps) {
  const { fieldProps, list, toggleAll } = useSuggestions({
    options: useMemo(() => folders.map((path) => ({ key: path, text: path })), [folders]),
    value,
    onType: onChange,
    onPick: ({ text }) => onChange(text),
    label: "Existing folders",
    testId: "folder-picker-option",
    opensOnClick: true,
  });
  return (
    <div className="space-y-1">
      <div className="relative">
        <Input {...inputProps} {...fieldProps} className={cn("pr-9", className)} />
        {folders.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tabIndex={-1}
            className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
            aria-label="Show existing folders"
            data-testid="folder-picker-toggle"
            // Keep focus in the field, or its blur would close the list again.
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleAll}
          >
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </Button>
        )}
      </div>
      {list}
    </div>
  );
}
