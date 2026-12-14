import type { AppSettings } from "@/types";

/**
 * What `SettingsPanel` gives each section file in this directory. A section
 * passes only the keys it changes; the panel merges them into the form and
 * owns the debounce, the save queue and the "Saving…" and "Settings saved" status, and Revert.
 */
export interface SettingsSectionProps {
  form: AppSettings;
  /** Why a typed value was not saved, by key; shown under its field. */
  errors: Partial<Record<keyof AppSettings, string>>;
  /**
   * Preview and save (debounced). For controls that change in one step:
   * switches, selects, swatches.
   */
  applySettings: (partial: Partial<AppSettings>) => void;
  /**
   * Save (debounced) without a preview, when a text field is done being edited
   * (`CommitInput`, `NumberInput`). A value the backend would refuse is kept on
   * screen with its reason in `errors`, and not sent.
   */
  commitTextSettings: (partial: Partial<AppSettings>) => void;
}
