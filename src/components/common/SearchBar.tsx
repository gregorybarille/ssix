import React from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** Its test ids start with it: `<testId>-input`, `<testId>-clear`. */
  testId?: string;
}

export function SearchBar({
  value,
  onChange,
  placeholder = "Search connections…",
  className,
  testId = "connection-search",
}: SearchBarProps) {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value);
  const handleClear = () => onChange("");

  return (
    <div className={cn("relative", className)}>
      <Search
        className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        // The browser's own cross would sit beside the button below.
        className="pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden"
        type="search"
        placeholder={placeholder}
        value={value}
        onChange={handleChange}
        aria-label={placeholder}
        data-testid={`${testId}-input`}
      />
      {value && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7"
          onClick={handleClear}
          title="Clear search"
          aria-label="Clear search"
          data-testid={`${testId}-clear`}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
