import { useSettingsStore } from "@/store/useSettingsStore";
import type { TagColor } from "@/types";

const NONE: readonly TagColor[] = [];

/** The tag colours from Settings; the same list until they change, for memoized rows. */
export function useTagColors(): readonly TagColor[] {
  return useSettingsStore((s) => s.settings.tag_colors) ?? NONE;
}
