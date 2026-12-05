import { FieldError, invalidAria } from "../ConnectionFormFields";
import { Label } from "../ui/label";
import { CommitInput } from "../ui/number-input";
import type { SettingsSectionProps } from "./section";
import { SectionHeading } from "../ui/field-help";

/** The git checkout and remote the Git Sync view exports to. */
export function GitSyncSection({
  form,
  errors,
  commitTextSettings,
}: SettingsSectionProps) {
  return (
    <div
      className="space-y-4"
      role="group"
      aria-labelledby="settings-git-sync-heading"
      aria-describedby="settings-git-sync-warning settings-git-sync-desc"
    >
      <SectionHeading
        id="settings-git-sync-heading"
        title="Git Sync"
        helpId="settings-git-sync-desc"
        help="Sync a sanitized copy of your SSIX config to a git checkout. Passwords and keys are left out."
      />
      {/* A warning, so in sight: these go to the remote unchanged. */}
      <p id="settings-git-sync-warning" className="text-xs text-muted-foreground">
        Proxy commands, login commands, extra arguments, scripts and snippets are exported as
        written.
      </p>

      <div className="space-y-2">
        <Label htmlFor="git-sync-repo-path">Repository path</Label>
        <CommitInput
          id="git-sync-repo-path"
          value={form.git_sync_repo_path ?? ""}
          onCommit={(text) => commitTextSettings({ git_sync_repo_path: text || undefined })}
          placeholder="/Users/me/config-repo"
          data-testid="settings-git-sync-repo-path"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="git-sync-remote">Remote name</Label>
        <CommitInput
          id="git-sync-remote"
          value={form.git_sync_remote}
          onCommit={(text) => commitTextSettings({ git_sync_remote: text || "origin" })}
          placeholder="origin"
          {...invalidAria(errors.git_sync_remote, "git-sync-remote-error")}
        />
        <FieldError id="git-sync-remote-error" message={errors.git_sync_remote} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="git-sync-branch">Branch override</Label>
        <CommitInput
          id="git-sync-branch"
          value={form.git_sync_branch ?? ""}
          onCommit={(text) => commitTextSettings({ git_sync_branch: text || undefined })}
          placeholder="main"
          {...invalidAria(errors.git_sync_branch, "git-sync-branch-error")}
        />
        <FieldError id="git-sync-branch-error" message={errors.git_sync_branch} />
      </div>
    </div>
  );
}
