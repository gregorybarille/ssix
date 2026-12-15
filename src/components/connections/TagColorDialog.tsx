import React from "react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ColorSwatches } from "@/components/ui/color-swatches";
import { tagColorName, withTagColor } from "@/lib/colors";
import { useSettingsStore } from "@/store/useSettingsStore";

interface TagColorDialogProps {
  /** The tag whose colour is picked; null while closed. */
  tag: string | null;
  onClose: () => void;
}

/**
 * Picks a tag's colour, which its connections with no colour of their own
 * take. Saved in Settings (`tag_colors`) when confirmed.
 */
export function TagColorDialog({ tag, onClose }: TagColorDialogProps) {
  const stored = useSettingsStore((s) => (tag ? tagColorName(tag, s.settings.tag_colors) : undefined));
  const [color, setColor] = React.useState<string | undefined>(stored);
  // Starts from the stored colour each time it opens for a tag.
  // Kept while it closes, so the title and the pick do not change on the way out.
  const [openedFor, setOpenedFor] = React.useState(tag);
  if (tag !== null && tag !== openedFor) {
    setOpenedFor(tag);
    setColor(stored);
  }

  return (
    <ConfirmDialog
      open={tag !== null}
      onOpenChange={(open) => !open && onClose()}
      title={`Color of tag ${openedFor ?? ""}`}
      description="Connections with this tag and no color of their own show it, on their row and their terminal tabs. A connection with several colored tags takes its first one's."
      confirmLabel="Save"
      testId="tag-color-dialog"
      onConfirm={async () => {
        if (!tag) return;
        // The store's settings, not this render's: a change made since stays.
        const { settings, saveSettings } = useSettingsStore.getState();
        await saveSettings({ ...settings, tag_colors: withTagColor(settings.tag_colors, tag, color ?? null) });
      }}
    >
      <ColorSwatches value={color} onChange={setColor} aria-label={`Color of tag ${openedFor ?? ""}`} />
    </ConfirmDialog>
  );
}
