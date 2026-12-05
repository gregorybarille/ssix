import { BackupsList } from "../BackupsList";
import { Label } from "../ui/label";
import { NumberInput } from "../ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import type { SettingsSectionProps } from "./section";
import { FieldLabel, SectionHeading } from "../ui/field-help";

/** How often automatic backups can run, in hours. */
const BACKUP_INTERVALS = [
  { hours: 1, label: "Every hour" },
  { hours: 6, label: "Every 6 hours" },
  { hours: 12, label: "Every 12 hours" },
  { hours: 24, label: "Every day" },
  { hours: 168, label: "Every week" },
];

/** The number typed in the "keep" field, held to what the backend accepts. */
function parseBackupKeep(text: string, fallback: number): number {
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : fallback;
}

/** Automatic backup schedule and the list of backups on this computer. */
export function BackupsSection({
  form,
  applySettings,
  commitTextSettings,
}: SettingsSectionProps) {
  return (
    <div
      className="space-y-4"
      role="group"
      aria-labelledby="settings-backups-heading"
      aria-describedby="settings-backups-desc"
    >
      <SectionHeading
        id="settings-backups-heading"
        title="Backups"
        helpId="settings-backups-desc"
        help="ZIP copies of your connections, credentials (with their passwords and keys), settings and known hosts. They stay on this computer, readable only by you."
      />

      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <FieldLabel
            htmlFor="backup-enabled"
            className="cursor-pointer"
            helpId="backup-enabled-description"
            help="Skipped when nothing changed since the last backup."
          >
            Back up automatically
          </FieldLabel>
        </div>
        <Switch
          id="backup-enabled"
          checked={form.backup_enabled}
          onCheckedChange={(v) => applySettings({ backup_enabled: v })}
          aria-describedby="backup-enabled-description"
          data-testid="settings-backup-enabled"
        />
      </div>

      {/* Stacked: two separate settings, not two parts of one value. */}
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="backup-interval">Frequency</Label>
          <Select
            value={String(form.backup_interval_hours)}
            onValueChange={(v) => applySettings({ backup_interval_hours: Number(v) })}
            disabled={!form.backup_enabled}
          >
            <SelectTrigger id="backup-interval" data-testid="settings-backup-interval">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BACKUP_INTERVALS.map((i) => (
                <SelectItem key={i.hours} value={String(i.hours)} data-name={i.label}>
                  {i.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="backup-keep">Automatic backups kept</Label>
          <NumberInput
            id="backup-keep"
            min={1}
            max={100}
            value={form.backup_keep}
            disabled={!form.backup_enabled}
            parse={(text) => parseBackupKeep(text, form.backup_keep)}
            onCommit={(backup_keep) => commitTextSettings({ backup_keep })}
            data-testid="settings-backup-keep"
          />
        </div>
      </div>

      <BackupsList />
    </div>
  );
}
