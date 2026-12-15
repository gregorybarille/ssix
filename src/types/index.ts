export type CredentialKind =
  | { type: "password"; password: string }
  | {
      type: "ssh_key";
      private_key_path?: string;
      private_key?: string;
      passphrase?: string;
    }
  /** Keys held by the SSH agent: every one, or only the one pinned by fingerprint. */
  | { type: "agent"; key_fingerprint?: string; key_comment?: string };

export type CredentialType = CredentialKind["type"];

/** A key the SSH agent holds, as `list_agent_keys` reports it. */
export interface AgentKey {
  /** `SHA256:<base64>`, as `ssh-add -l` prints it. */
  fingerprint: string;
  key_type: string;
  comment: string;
}

export interface Credential {
  id: string;
  name: string;
  username: string;
  type: CredentialType;
  password?: string;
  /** Filesystem path to the private key. Mutually exclusive with `private_key`. */
  private_key_path?: string;
  /** Inline private key contents (OpenSSH PEM). Mutually exclusive with `private_key_path`. */
  private_key?: string;
  passphrase?: string;
  /** Agent only: the one key to offer, by its SHA256 fingerprint. Absent: any key. */
  key_fingerprint?: string;
  /** Agent only: the pinned key's comment, to name it while the agent lacks it. */
  key_comment?: string;
  /** When true: auto-created for inline auth, not shown in the credentials list. */
  is_private?: boolean;
}

/**
 * Payload of `update_credential`. `keep_secrets` tells the backend to keep
 * the stored password / inline key / passphrase and ignore those fields
 * here; the edit form sets it whenever the user did not change them, so
 * unchanged secrets never travel back over IPC.
 */
export type UpdateCredentialPayload = Credential & { keep_secrets?: boolean };

/**
 * Secret material for one credential, fetched on demand with
 * `get_credential_secrets` when the edit form opens. List responses
 * (`get_credentials`, `add_credential`, `update_credential`) are redacted:
 * `password` is `""`, `private_key` / `passphrase` are absent, and only
 * `private_key_path` (not a secret) is kept.
 */
export interface CredentialSecrets {
  password?: string;
  passphrase?: string;
  private_key?: string;
}

export type ConnectionKind =
  | { type: "direct" }
  | {
      type: "port_forward";
      gateway_host: string;
      gateway_port: number;
      gateway_credential_id: string;
      local_port: number;
      destination_host: string;
      destination_port: number;
    }
  | {
      type: "jump_shell";
      gateway_host: string;
      gateway_port: number;
      gateway_credential_id: string;
      destination_host: string;
      destination_port: number;
    }
  | {
      type: "remote_forward";
      gateway_host: string;
      gateway_port: number;
      gateway_credential_id: string;
      remote_port: number;
      destination_host: string;
      destination_port: number;
    }
  | {
      type: "dynamic_forward";
      gateway_host: string;
      gateway_port: number;
      gateway_credential_id: string;
      local_port: number;
    };

export type ConnectionType = ConnectionKind["type"];

/**
 * The kinds that only authenticate to their SSH server and open no shell:
 * `ssh -L`, `-R` and `-D`.
 */
export const FORWARD_TYPES = ["port_forward", "remote_forward", "dynamic_forward"] as const;
export type ForwardType = (typeof FORWARD_TYPES)[number];

/**
 * Shared fields on every connection regardless of
 * variant. Mirrors the top-level fields of Rust's `Connection` struct
 * (with `ConnectionKind` flattened into it via serde).
 */
interface ConnectionBase {
  id: string;
  name: string;
  host: string;
  port: number;
  /**
   * For `direct` and `jump_shell` this is the destination credential.
   * For `port_forward` this is unused (the gateway credential lives on the kind fields).
   */
  credential_id?: string;
  /** SSH verbosity, like `ssh -v`: 0 = quiet, 1-3 = `-v` to `-vvv` debug lines in the Logs view. */
  verbosity?: number;
  /** Additional SSH flags, e.g. "-C" for compression. */
  extra_args?: string;
  /**
   * Local command that carries the connection to the first hop, like
   * OpenSSH's `ProxyCommand` (`%h`, `%p`, `%r`, `%%`).
   */
  proxy_command?: string;
  /** Command to run after login, e.g. `sudo su - deploy`. */
  login_command?: string;
  /** Preferred starting directory on the remote host. */
  remote_path?: string;
  /** Free-form tags used for filtering/search. Empty when omitted. */
  tags?: string[];
  /** Optional Open Color name used as the terminal-tab accent. */
  color?: string;
  /** Forward the local SSH agent to the remote host (`ssh -A`). Stored only (roadmap: auth). */
  agent_forwarding?: boolean;
  /** Seconds between keepalives, 0 for none; absent means `AppSettings.keepalive_interval`. */
  keepalive_interval?: number;
  /** Reconnect a dropped session; absent means `AppSettings.auto_reconnect`. */
  auto_reconnect?: boolean;
  /** Log the session to disk; absent means `AppSettings.session_log_enabled`. */
  log_session?: boolean;
  /** Terminal font family override; absent means the setting (roadmap: terminal-ux). */
  font_family?: string;
  /** Terminal font size override; absent means the setting. */
  font_size?: number;
  /** Terminal colour scheme override; absent means the setting. */
  color_scheme?: string;
  /** `/`-separated folder path (`prod/eu`); absent means the root (roadmap: folders). */
  folder?: string;
  /**
   * The name the connection's SSH server is recorded under in known_hosts, in
   * place of its host and port, like OpenSSH's `HostKeyAlias`.
   */
  host_key_alias?: string;
  /** A direct connection saved with no credential on purpose: it asks for its login in the pane. */
  ask_login?: boolean;
}

/**
 * The per-connection options the roadmap streams add inputs for, as one
 * object the connection form carries through load, dirty-tracking and
 * submit (see `src/components/connections/form/`). Mirrors
 * `ConnectionAdvanced` in `src-tauri/src/commands/connections.rs`; the
 * fields are flattened into the connection payload.
 */
export type ConnectionAdvanced = Pick<
  ConnectionBase,
  | "agent_forwarding"
  | "keepalive_interval"
  | "auto_reconnect"
  | "log_session"
  | "font_family"
  | "font_size"
  | "color_scheme"
  | "folder"
  | "host_key_alias"
>;

export interface DirectConnection extends ConnectionBase {
  type: "direct";
}

export interface PortForwardConnection extends ConnectionBase {
  type: "port_forward";
  gateway_host: string;
  gateway_port: number;
  gateway_credential_id: string;
  /** The local IP to listen on. Absent means 127.0.0.1. */
  bind_address?: string;
  local_port: number;
  destination_host: string;
  destination_port: number;
}

export interface JumpShellConnection extends ConnectionBase {
  type: "jump_shell";
  gateway_host: string;
  gateway_port: number;
  gateway_credential_id: string;
  destination_host: string;
  destination_port: number;
}

/** `ssh -R`: the SSH server listens on `remote_port` and forwards to `destination_*`. */
export interface RemoteForwardConnection extends ConnectionBase {
  type: "remote_forward";
  gateway_host: string;
  gateway_port: number;
  gateway_credential_id: string;
  remote_port: number;
  destination_host: string;
  destination_port: number;
}

/** `ssh -D`: a local SOCKS proxy on `local_port`, dialled through the SSH server. */
export interface DynamicForwardConnection extends ConnectionBase {
  type: "dynamic_forward";
  gateway_host: string;
  gateway_port: number;
  gateway_credential_id: string;
  /** The local IP to listen on. Absent means 127.0.0.1. */
  bind_address?: string;
  local_port: number;
}

/**
 * Discriminated union — narrowing on `conn.type` gives you exactly the
 * fields that variant has, with no `!` non-null assertions or
 * `?? defaults` papering over missing data. Mirrors Rust's `Connection`
 * + `ConnectionKind` (which uses `#[serde(flatten)]`).
 *
 * Migration note: prior to Phase 4b, Connection was a flat interface
 * with every kind-specific field marked optional. That worked because
 * the runtime data is identical, but it forced consumers to either
 * assert non-null or guard at every access. Renaming `type` → `kind`
 * was considered and rejected to keep the wire format stable.
 */
export type Connection =
  | DirectConnection
  | PortForwardConnection
  | JumpShellConnection
  | RemoteForwardConnection
  | DynamicForwardConnection;

/** A connection of one of the `FORWARD_TYPES`. */
export type ForwardConnection = Extract<Connection, { type: ForwardType }>;

/**
 * Distributive Omit. The built-in `Omit<U, K>` over a union `U` collapses
 * the union into a single intersected shape, which destroys the
 * discriminated-union narrowing. This variant maps over each member.
 *
 * Used for `ConnectionInput = DistributiveOmit<Connection, "id">` so that
 * `if (input.type === "port_forward")` still narrows.
 */
export type DistributiveOmit<T, K extends keyof T> = T extends unknown
  ? Omit<T, K>
  : never;

export type ConnectionInput = DistributiveOmit<Connection, "id">;

/**
 * Form-only "every-field-optional" view of a
 * Connection. The form is a builder UI that lets the user fill in any
 * combination of fields and only commits to a specific variant on
 * submit (where it's narrowed back to a `Connection`). We deliberately
 * keep this flat shape OUT of the public Connection type so consumers
 * (lists, command builders, terminal, etc.) get the union's safety;
 * only ConnectionForm and a couple of helpers reach for ConnectionDraft.
 */
export type ConnectionDraft = {
  id?: string;
  name: string;
  host: string;
  port: number;
  credential_id?: string;
  type: ConnectionType;
  verbosity?: number;
  extra_args?: string;
  proxy_command?: string;
  login_command?: string;
  remote_path?: string;
  tags?: string[];
  color?: string;
  gateway_host?: string;
  gateway_port?: number;
  gateway_credential_id?: string;
  bind_address?: string;
  local_port?: number;
  remote_port?: number;
  destination_host?: string;
  destination_port?: number;
};

/**
 * Display mode for the connection / credential / port forward lists.
 *
 * - `"list"`: a vertical stack of full-width rows.
 * - `"tile"`: a CSS grid of fixed-width cards, one per item.
 * - `"tags"`: a connections-focused grouped view with one tile per
 *   distinct tag, plus bulk Connect-all and SCP-all actions for every
 *   member of the group. Untagged connections fall under a synthetic
 *   "Untagged" group. The LayoutToggle hides the tags button outside
 *   the connections view.
 */
export type LayoutMode = "list" | "tile" | "tags";
/**
 * What the connection list can show: every {@link LayoutMode}, plus
 * `"folders"`, a tree grouped by each connection's `folder` path. Credentials
 * and port forwards have no folders, so their settings stay a `LayoutMode` and
 * `save_settings` refuses this value for them.
 */
export type ConnectionLayout = LayoutMode | "folders";
export type OpenMode = "tab" | "split_right" | "split_down";

export interface AppSettings {
  font_size: number;
  font_family: string;
  color_scheme: string;
  theme: string;
  connection_layout: ConnectionLayout;
  credential_layout: LayoutMode;
  tunnel_layout: LayoutMode;
  default_open_mode: OpenMode;
  /**
   * When true, selecting text in a terminal pane immediately copies it to the
   * system clipboard (xterm-style auto-copy). Defaults to `false` so that
   * highlighting text never silently overwrites the user's existing clipboard
   * — a privacy-relevant footgun on macOS where the convention is explicit
   * Cmd+C. Cmd/Ctrl+C still copies the active selection regardless of this
   * setting.
   */
  auto_copy_selection: boolean;
  git_sync_repo_path?: string;
  git_sync_remote: string;
  git_sync_branch?: string;
  /** Take automatic local backups of `~/.ssix`. */
  backup_enabled: boolean;
  /** Hours between automatic backups (1-720). */
  backup_interval_hours: number;
  /** Automatic backups kept (1-100); manual ones stay until deleted. */
  backup_keep: number;
  /** Seconds between SSH keepalives on shell sessions, 0 for none. */
  keepalive_interval: number;
  /** Reconnect dropped shell sessions automatically. */
  auto_reconnect: boolean;
  /** Reconnect attempts before giving up. */
  reconnect_max_attempts: number;
  /** Write every shell session's output to a log file. */
  session_log_enabled: boolean;
  /** Close a terminal's pane by itself when its shell exits. Off: the pane stays, with Reconnect and Close. */
  close_on_exit: boolean;
  /** Session log directory; absent means `<data_dir>/session-logs`. */
  session_log_dir?: string;
  /** View ids of the sidebar's top group, in order. Both empty means the default order. */
  sidebar_top: string[];
  /** View ids of the sidebar's bottom group, in order. */
  sidebar_bottom: string[];
  /** Ask GitHub for a newer stable release when the app starts. */
  update_check: boolean;
  /** View ids the sidebar shows no button for; their place in the order is kept. */
  sidebar_hidden: string[];
  /** Show each sidebar button's name under its icon. */
  sidebar_labels: boolean;
  /** Files view: list names that start with a dot. */
  files_show_hidden: boolean;
  /** The same choice for the server's pane of the Files view. */
  files_show_hidden_remote: boolean;
  /** Files view: the column rows are sorted by. */
  files_sort: FilesSort;
  /** Files view: largest, newest or last name first. */
  files_sort_descending: boolean;
  /** Files view: show the Size column. */
  files_show_size: boolean;
  /** Words coloured in terminal output; the first rule that matches wins. */
  highlight_rules: HighlightRule[];
  /** Colour dates and times in terminal output. */
  highlight_timestamps: boolean;
  /** A colour per tag, taken by a connection with none of its own. Absent while there are none. */
  tag_colors?: TagColor[];
}

/** The colour a tag gives its connections, those with no colour of their own. */
export interface TagColor {
  /** The tag as first coloured; another spelling of it is the same tag. */
  tag: string;
  /** An Open Color name, as a connection's `color`. */
  color: string;
}

export type FilesSort = "name" | "size" | "modified";

/** The terminal theme colours a highlighted word can take (`HIGHLIGHT_COLORS` in `models.rs`). */
export const HIGHLIGHT_COLORS = ["red", "yellow", "green", "blue", "magenta", "cyan"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/** A word or phrase coloured in terminal output, whole words only, ignoring case. */
export interface HighlightRule {
  word: string;
  color: HighlightColor;
}

export type BackupReason = "manual" | "automatic" | "before_restore" | "before_forget";

/** One archive in `~/.ssix/backups` (see `src-tauri/src/storage/backup.rs`). */
export interface BackupInfo {
  /** File name; also the id passed to restore and delete. */
  name: string;
  /** Unix time in milliseconds. */
  created_at: number;
  size: number;
  reason?: BackupReason | null;
  files: string[];
  /** Why the archive cannot be restored, when it cannot. */
  error?: string | null;
}

export interface BackupList {
  dir: string;
  /** Newest first. */
  backups: BackupInfo[];
}

/**
 * `import_ssh_config_preview` / `import_ssh_config_apply`
 * (`src-tauri/src/ssh_config/import.rs`).
 */
export type ImportSkipCategory =
  | "pattern"
  | "already_imported"
  | "name_clash"
  | "duplicate"
  | "unsupported"
  | "invalid";

export interface ImportCredentialPlan {
  /** What it signs in to, in the words the connection form uses. */
  role: string;
  name: string;
  username: string;
  /** The key's path; `null` means keys from the SSH agent. */
  private_key_path: string | null;
  /** Whether the credential exists already and will be shared. */
  exists: boolean;
}

export interface ImportItem {
  /** Hash of what this item would create; `import_ssh_config_apply` takes it. */
  key: string;
  name: string;
  type: ConnectionType;
  /** Where it goes, in one line. */
  target: string;
  credentials: ImportCredentialPlan[];
  /** Runs locally on every connect, so the preview shows it in full. */
  proxy_command: string | null;
  /** Defaults the import chose and details it had to drop. */
  notes: string[];
  /** `file:line` of the Host or forward line. */
  source: string;
  /** Whether the row starts ticked. */
  preselected: boolean;
}

export interface ImportSkip {
  name: string;
  category: ImportSkipCategory;
  reason: string;
  source: string;
}

export interface ImportNotice {
  message: string;
  source: string;
}

export interface ImportPreview {
  path: string;
  /** Every file read, the config first. */
  files: string[];
  items: ImportItem[];
  skipped: ImportSkip[];
  notices: ImportNotice[];
}

export interface ImportResult {
  /** Names of the connections stored. */
  connections: string[];
  /** Names of the credentials created; shared ones are not listed. */
  credentials: string[];
}

/** A saved command to paste into a terminal (see `src/services/snippets.ts`). */
export interface Snippet {
  id: string;
  name: string;
  command: string;
  tags?: string[];
}

export type SnippetInput = Omit<Snippet, "id">;

/** The kind of host a script is written for. */
export type ScriptPlatform = "posix" | "windows";

/** A saved script (see `src-tauri/src/commands/scripts.rs`). */
export interface Script {
  id: string;
  name: string;
  body: string;
  platform: ScriptPlatform;
  /**
   * POSIX: the remote command that reads the body on stdin, e.g. `sh -s`.
   * Windows: the PowerShell that runs it, `powershell` or `pwsh`.
   */
  interpreter: string;
}

export interface ScriptInput {
  name: string;
  body: string;
  platform: ScriptPlatform;
  /** Blank means the platform's default: `sh -s` or `powershell`. */
  interpreter: string;
}

/** A command to run once, not saved: `run_command` takes it. */
export type CommandInput = Pick<ScriptInput, "body" | "platform">;

/** What one run of a script on one host produced. */
export interface ScriptResult {
  stdout: string;
  stderr: string;
  /** Absent when the script was killed by a signal, cancelled or stopped at the time limit. */
  exit_code?: number | null;
  /** Signal name without the `SIG` prefix. */
  exit_signal?: string | null;
  duration_ms: number;
  /** A stream went past 1 MiB and was cut there. */
  truncated: boolean;
  timed_out: boolean;
  /** The user cancelled the run before the script finished. */
  cancelled: boolean;
  /** How the script ended, for the result card and the log: `exit 3`, `killed by SIGTERM`, `cancelled`... */
  end: string;
}

export interface GitSyncStatus {
  configured: boolean;
  repo_path?: string;
  branch?: string;
  remote?: string;
  has_local_changes: boolean;
  has_remote_changes: boolean;
  ahead: number;
  behind: number;
  changed_files: string[];
  /** Generated files the next export would change: the config changed since the last one. */
  unexported_files: string[];
}

/** The repository, remote and branch typed in Settings, to check or create. */
export interface GitSyncRepoInput {
  repo_path: string;
  remote: string;
  /** Empty or absent for the current branch. */
  branch?: string;
  /** Ask the remote for the branch (`ls-remote`); off, only what is on disk is checked. */
  ask_remote?: boolean;
}

/** What `git_sync_check_repo` found: what is missing, so Settings can offer to create it. */
export interface GitSyncRepoCheck {
  path_exists: boolean;
  is_repo: boolean;
  /** A remote name this repository has no remote for (a URL or a path never is). */
  remote_unknown: boolean;
  /** The branch Sync uses: the override, else the current one. */
  branch?: string;
  /** Whether the remote has that branch; absent when not asked or no answer. */
  branch_on_remote?: boolean;
  /** Why the remote did not answer. */
  remote_error?: string;
  /** HEAD has a commit, so the branch can be created on the remote now. */
  has_commit: boolean;
  /** The remote as it may be shown: a URL's credentials left out. */
  remote_shown: string;
}

export interface GitSyncDiff {
  staged: string;
  unstaged: string;
  /** Generated files holding hand edits. The refresh left them as they are. */
  at_risk: string[];
}

export interface GitSyncSnapshot {
  repo_path: string;
  exported_files: string[];
  /** Set when the export stopped for the user's answer: the files whose edits it would lose. Nothing was changed. */
  at_risk: string[];
}

/** What git printed for a git_sync action. */
export interface GitSyncActionResult {
  stdout: string;
  stderr: string;
}

export interface GitSyncRunResult {
  steps: string[];
  output: GitSyncActionResult;
  /** Set when the action stopped for the user's answer: the files under `.ssix-sync/` whose edits it would lose. Nothing was changed. */
  at_risk: string[];
}

export interface GitSyncRunInput {
  /** The files the user agreed to lose edits in. Anything else at risk asks again. */
  agreed: string[];
}

export interface GitSyncCommitInput {
  message: string;
  /** The files the user agreed to lose edits in. Anything else at risk asks again. */
  agreed: string[];
}

/** One field of a restore preview. A secret has neither value, only the change. */
export interface FieldChange {
  field: string;
  now?: string;
  restored?: string;
  secret: boolean;
}

/** `added`: the restore brings it back; `removed`: the restore removes it. */
export type ChangeKind = "added" | "removed" | "changed";

export interface ItemChange {
  list: string;
  name: string;
  change: ChangeKind;
  fields: FieldChange[];
}

/** `preview_restore`: what restoring a backup would change. */
export interface RestoreDiff {
  items: ItemChange[];
  secrets_changed: string[];
  known_hosts_added: string[];
  known_hosts_removed: string[];
  /** The backup's secrets are sealed with a keychain key this machine lacks. */
  secrets_unreadable: boolean;
  /** The backup's secrets need the master password they were saved under. */
  secrets_need_password: boolean;
}

/** Where saved secrets are kept: `plain` is an older version's unencrypted file. */
export type StoreKind = "plain" | "keychain" | "password";

/**
 * What kind of failure an error is, for the cases the page treats apart.
 * Mirrors `ErrorCode` in `src-tauri/src/error.rs`.
 */
export type ErrorCode =
  | "other"
  | "host_key_mismatch"
  | "secrets_locked"
  | "backup_secrets_locked"
  | "secrets_unreadable"
  | "sftp_session_lost";

/** The server whose host key changed, and the new key. Mirrors `HostKeyMismatch` in `error.rs`. */
export interface HostKeyMismatch {
  /** The name the key is recorded under: the host, or its host key alias. */
  host: string;
  port: number;
  /** `SHA256:…` of the key the server presented. */
  fingerprint: string;
}

/**
 * An error as the backend reports it: a failed command (see
 * `src/lib/errors.ts`), and the session and transfer events that carry one.
 * Mirrors `CommandError` in `src-tauri/src/error.rs`.
 */
export interface CommandError {
  code: ErrorCode;
  /** What a person reads. */
  message: string;
  /** Set when `code` is `host_key_mismatch`. */
  host_key?: HostKeyMismatch;
}

/** Mirrors `SecretsStatus` in `src-tauri/src/storage/keychain.rs`. */
export interface SecretsStatus {
  store: StoreKind;
  /** A master password protects them and has not been typed in this run. */
  locked: boolean;
  keychain_available: boolean;
  default_store: StoreKind;
  /** Any secret is saved (or cannot be told: locked, or unreadable). */
  has_secrets: boolean;
}

/** `check_for_update`: the latest stable release on GitHub, against this build. */
export interface UpdateCheck {
  current: string;
  latest: string;
  newer: boolean;
  /** The release's page on GitHub, never anywhere else. */
  url: string;
  notes: string;
}

/** How "Test" in the connection form signs in: a saved credential or what the form's tab holds. */
export type TestAuth =
  | { type: "credential"; credential_id: string }
  | { type: "password"; username: string; password: string }
  | { type: "key"; username: string; key_path: string; passphrase?: string };

export interface TestJumpHost {
  host: string;
  port: number;
  credential_id: string;
}

/** `ssh_test_connection`'s input: the server signed in to, and how it is reached. */
export interface TestConnectionInput {
  host: string;
  port: number;
  auth: TestAuth;
  jump_host?: TestJumpHost;
  proxy_command?: string;
  host_key_alias?: string;
}

export interface TestConnectionResult {
  elapsed_ms: number;
}

export interface ScpResult {
  local_path: string;
  remote_path: string;
  bytes: number;
  entries?: number;
  /** Set when a stop ended the copy: what to tell the user. */
  stopped?: string | null;
}

export interface LogEntry {
  /** Backend entries only: rises by one per entry, so two alike still differ. */
  seq?: number;
  ts: number;
  level: "info" | "warn" | "error" | "debug" | string;
  source: string;
  message: string;
}

export const OPEN_COLORS = [
  "blue",
  "green",
  "red",
  "yellow",
  "grape",
  "cyan",
  "pink",
  "orange",
  "teal",
  "violet",
  "indigo",
  "lime",
] as const;

export type OpenColor = (typeof OPEN_COLORS)[number];

export const FONT_FAMILIES = [
  "JetBrains Mono",
  "Fira Code",
  "Cascadia Code",
  "Source Code Pro",
  "Hack",
  "Inconsolata",
] as const;

export const FONT_SIZES = [10, 12, 13, 14, 16, 18, 20] as const;

// Files view: mirrors `src-tauri/src/commands/sftp.rs` and its submodules.
export type FileKind = "file" | "dir" | "symlink" | "other";

export interface FileEntry {
  name: string;
  path: string;
  kind: FileKind;
  /**
   * A symlink to a folder, which opens like a folder. `null` for a remote link
   * not looked up, in a folder holding many.
   */
  target_is_dir: boolean | null;
  size: number | null;
  /** Seconds since the Unix epoch. */
  modified: number | null;
  /** The permission bits, when the system has them. */
  mode: number | null;
}

export interface FileListing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  /** Entries left out because their name cannot be represented safely. */
  omitted: number;
  /** The folder holds more entries than a pane shows. */
  truncated: boolean;
}

export interface SftpSessionInfo {
  session_id: string;
  start_path: string;
  label: string;
}

/** What a folder holds: its files' bytes, links not followed. */
export interface FolderSize {
  bytes: number;
  files: number;
  /** Folders inside that could not be read, so `bytes` is a lower bound. */
  unreadable: number;
}

/**
 * The side a Files view command acts on. Mirrors `PaneTarget` in
 * `src-tauri/src/commands/sftp/browse.rs`: a remote one always has its session.
 */
export type PaneTarget = { side: "local" } | { side: "remote"; session_id: string };

export type TransferDirection = "upload" | "download";

/**
 * What a transfer does when its target's name is taken. Mirrors `OnConflict`
 * in `src-tauri/src/commands/sftp/transfer.rs`: `ask` stops with a conflict.
 */
export type OnConflict = "ask" | "replace" | "keep_both" | "add_missing";

export interface TransferInput {
  connection_id: string;
  direction: TransferDirection;
  source: string;
  target_dir: string;
  on_conflict: OnConflict;
}

export type TransferEvent =
  | {
      type: "progress";
      id: string;
      bytes_done: number;
      bytes_total: number;
      files_done: number;
      files_total: number;
    }
  | {
      type: "done";
      id: string;
      bytes: number;
      files: number;
      skipped: number;
      /** One line for each skipped entry that needs explaining, up to a cap. */
      notes: string[];
      /** Skipped entries past the cap whose line was left out. */
      notes_dropped: number;
      /** Files already there that `add_missing` left as they were. */
      kept: number;
      target: string;
    }
  | { type: "cancelled"; id: string }
  | { type: "conflict"; id: string; target: string; target_is_dir: boolean }
  | { type: "failed"; id: string; error: CommandError };

export interface EditSession {
  edit_id: string;
  name: string;
  remote_path: string;
  temp_path: string;
  size: number;
}

export interface EditStatus {
  modified: boolean;
  missing: boolean;
}

export type EditSaveOutcome =
  | { outcome: "saved"; size: number }
  | { outcome: "remote_changed"; deleted: boolean; size: number | null; modified: number | null };

/** What an export holds besides the connections' own fields. */
export interface ConnectionsExportInput {
  ids: string[];
  tags: boolean;
  folders: boolean;
}

/** A connection here that an imported one matches: by name, or by kind, host and port. */
export interface ConnectionImportMatch {
  id: string;
  name: string;
  by: "name" | "address";
}

export interface ImportedConnection {
  /** Its position in the file, which the import names it by. */
  index: number;
  name: string;
  type: ConnectionType | "tunnel";
  address: string;
  tags: string[];
  folder?: string | null;
  /** Through a jump host or SSH server: imported only with a credential picked. */
  needs_credential: boolean;
  matches?: ConnectionImportMatch | null;
  /** What it runs on this computer or opens to the network: it starts on Skip. */
  warnings: string[];
}

export interface ConnectionsImportPreview {
  connections: ImportedConnection[];
}

export type ConnectionImportAction = "skip" | "add" | "copy" | "replace";

export interface ConnectionsImportInput {
  text: string;
  choices: { index: number; action: ConnectionImportAction }[];
  tags: boolean;
  folders: boolean;
  /** For the added connections; absent: a direct one asks for its login. */
  credential_id?: string;
}

export interface ConnectionsImportResult {
  added: number;
  replaced: number;
  skipped: { name: string; reason: string }[];
  /** Tag colours taken from the export, for tags with none here. */
  tag_colors: number;
}

/** What `update_connections` changes on every connection; absent: left as each has it. */
export interface ConnectionsPatch {
  /** A direct connection's and a jump host's target; forwards keep theirs. */
  credential_id?: string;
  /** Direct connections only. */
  port?: number;
  add_tags?: string[];
  remove_tags?: string[];
  /** Empty: out of any folder. */
  folder?: string;
  /** Empty: no colour of its own. */
  color?: string;
  verbosity?: number;
  /** Empty: none. */
  login_command?: string;
  /** Empty: none. */
  remote_path?: string;
}

/** A commit of the Git Sync repository that touched the snapshot. */
export interface GitSyncCommit {
  hash: string;
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
}
