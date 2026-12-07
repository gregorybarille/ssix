import { Separator } from "../ui/separator";
import { Switch } from "../ui/switch";
import type { SettingsSectionProps } from "./section";
import { FieldLabel, SectionHeading } from "../ui/field-help";

/** How the Files view lists a folder; see `docs/sftp.md`. */
export function FilesSection({ form, applySettings }: SettingsSectionProps) {
  return (
    <>
      <Separator />
      <div
        className="space-y-4"
        role="group"
        aria-labelledby="settings-files-heading"
        aria-describedby="settings-files-desc"
      >
        <SectionHeading
          id="settings-files-heading"
          title="Files"
          helpId="settings-files-desc"
          help="How the Files view lists a folder."
        />
        <div className="flex items-start justify-between gap-4">
          <FieldLabel
            htmlFor="files-show-size"
            className="cursor-pointer"
            helpId="files-show-size-description"
            help="A folder's size is not listed: choose Calculate size in its menu to add up what it holds."
          >
            Show the Size column
          </FieldLabel>
          <Switch
            id="files-show-size"
            checked={form.files_show_size}
            onCheckedChange={(v) => applySettings({ files_show_size: v })}
            aria-describedby="files-show-size-description"
            data-testid="settings-files-show-size"
          />
        </div>
      </div>
    </>
  );
}
