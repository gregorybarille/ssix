import { parseKeepaliveSeconds, parseReconnectAttempts } from "@/lib/reconnect";
import { FieldError, invalidAria } from "@/components/connections/ConnectionFormFields";
import { CommitInput, NumberInput } from "../ui/number-input";
import { Switch } from "../ui/switch";
import type { SettingsSectionProps } from "./section";
import { FieldLabel, SectionHeading } from "../ui/field-help";

/**
 * Keepalive, auto-reconnect and session logs for shell sessions. A connection
 * can override all but the attempts and the folder in its form; see
 * `docs/session-resilience.md`.
 */
export function SessionSection({
  form,
  errors,
  applySettings,
  commitTextSettings,
}: SettingsSectionProps) {
  return (
    <>
      <div
        className="space-y-4"
        role="group"
        aria-labelledby="settings-session-heading"
        aria-describedby="settings-session-desc"
      >
        <SectionHeading
          id="settings-session-heading"
          title="Sessions"
          helpId="settings-session-desc"
          help="How shell sessions deal with a lost connection. Port forwards do not use these."
        />

        <div className="space-y-2">
          <FieldLabel
            htmlFor="keepalive-interval"
            helpId="keepalive-interval-description"
            help="A session counts as lost after three intervals without an answer from the server. 0 turns keepalives off."
          >
            Keepalive interval (seconds)
          </FieldLabel>
          <NumberInput
            id="keepalive-interval"
            min={0}
            max={3600}
            value={form.keepalive_interval}
            parse={parseKeepaliveSeconds}
            onCommit={(keepalive_interval) => commitTextSettings({ keepalive_interval })}
            aria-describedby="keepalive-interval-description"
            data-testid="settings-keepalive-interval"
          />
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <FieldLabel
              htmlFor="auto-reconnect"
              className="cursor-pointer"
              helpId="auto-reconnect-description"
              help="Retries with growing delays in the same tab. Never retries a failed login or a changed host key."
            >
              Reconnect dropped sessions automatically
            </FieldLabel>
          </div>
          <Switch
            id="auto-reconnect"
            checked={form.auto_reconnect}
            onCheckedChange={(v) => applySettings({ auto_reconnect: v })}
            aria-describedby="auto-reconnect-description"
            data-testid="settings-auto-reconnect"
          />
        </div>

        <div className="space-y-2">
          <FieldLabel
            htmlFor="reconnect-max-attempts"
            helpId="reconnect-max-attempts-description"
            help="Connections set to reconnect use this even with the switch above off."
          >
            Reconnect attempts
          </FieldLabel>
          <NumberInput
            id="reconnect-max-attempts"
            min={1}
            max={20}
            value={form.reconnect_max_attempts}
            parse={parseReconnectAttempts}
            onCommit={(reconnect_max_attempts) => commitTextSettings({ reconnect_max_attempts })}
            aria-describedby="reconnect-max-attempts-description"
            data-testid="settings-reconnect-max-attempts"
          />
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <FieldLabel
              htmlFor="share-logins"
              className="cursor-pointer"
              helpId="share-logins-description"
              help="A second terminal to the same connection opens at once, without logging in or asking for a code again, and so do a command run with Results and the Files view. Applies to terminals opened from now on. A connection that forwards your SSH agent always logs in for each."
            >
              Share one login per server
            </FieldLabel>
          </div>
          <Switch
            id="share-logins"
            checked={form.share_logins}
            onCheckedChange={(v) => applySettings({ share_logins: v })}
            aria-describedby="share-logins-description"
            data-testid="settings-share-logins"
          />
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <FieldLabel
              htmlFor="close-on-exit"
              className="cursor-pointer"
              helpId="close-on-exit-description"
              help="On: after exit, the pane closes by itself. A shell that was killed, or that failed before anything was typed, keeps its pane. Off: the pane always stays, and R opens a new shell in it."
            >
              Close a terminal when its shell exits
            </FieldLabel>
          </div>
          <Switch
            id="close-on-exit"
            checked={form.close_on_exit}
            onCheckedChange={(v) => applySettings({ close_on_exit: v })}
            aria-describedby="close-on-exit-description"
            data-testid="settings-close-on-exit"
          />
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <FieldLabel
              htmlFor="session-log-enabled"
              className="cursor-pointer"
              helpId="session-log-enabled-help"
              help="Applies to sessions opened from now on."
            >
              Log session output to a file
            </FieldLabel>
            {/* A warning, so in sight: the help behind the ? is only what it does. */}
            <p id="session-log-enabled-description" className="text-xs text-muted-foreground-soft">
              A log holds everything the remote prints, including any secret it echoes.
            </p>
          </div>
          <Switch
            id="session-log-enabled"
            checked={form.session_log_enabled}
            onCheckedChange={(v) => applySettings({ session_log_enabled: v })}
            aria-describedby="session-log-enabled-description session-log-enabled-help"
            data-testid="settings-session-log-enabled"
          />
        </div>

        <div className="space-y-2">
          <FieldLabel
            htmlFor="session-log-dir"
            helpId="session-log-dir-description"
            help="An absolute path. Leave empty for the default."
          >
            Session log folder
          </FieldLabel>
          <CommitInput
            id="session-log-dir"
            value={form.session_log_dir ?? ""}
            placeholder="session-logs in the SSIX data folder"
            onCommit={(text) => commitTextSettings({ session_log_dir: text.trim() || undefined })}
            {...invalidAria(errors.session_log_dir, "session-log-dir-error")}
            aria-describedby={
              errors.session_log_dir
                ? "session-log-dir-error session-log-dir-description"
                : "session-log-dir-description"
            }
            data-testid="settings-session-log-dir"
          />
          <FieldError id="session-log-dir-error" message={errors.session_log_dir} />
        </div>
      </div>
    </>
  );
}
