import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSettingsStore } from "@/store/useSettingsStore";
import { ITEM_SIZES, type ItemSize } from "@/types";

/**
 * Beside the layout buttons: how big the rows and tiles are, in every list that
 * has them, and in Connections whether they show addresses.
 */
export function ViewOptionsMenu({
  onSizeChange,
  onShowAddressesChange,
}: {
  onSizeChange: (size: ItemSize) => void;
  onShowAddressesChange?: (show: boolean) => void;
}) {
  const size = useSettingsStore((s) => s.settings.item_size);
  const showAddresses = useSettingsStore((s) => s.settings.show_addresses);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="View options" title="View options" data-testid="view-options">
          <SlidersHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={size} onValueChange={(next) => onSizeChange(next as ItemSize)}>
          {ITEM_SIZES.map(({ value, label }) => (
            <DropdownMenuRadioItem key={value} value={value} data-testid={`item-size-${value}`}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {onShowAddressesChange && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={showAddresses}
              onCheckedChange={onShowAddressesChange}
              data-testid="show-addresses"
            >
              Show addresses
            </DropdownMenuCheckboxItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
