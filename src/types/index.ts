/**
 * The types the frontend and the backend share. Every type that crosses the IPC
 * boundary and has a Rust definition comes from `./generated/`, which `cargo test`
 * writes from the Rust models with ts-rs: one source, so they cannot drift.
 * The types below the re-exports are the frontend's own, or built from them.
 */
import type { AgentKey } from "./generated/AgentKey";
import type { AppSettings } from "./generated/AppSettings";
import type { BackupInfo } from "./generated/BackupInfo";
import type { BackupList } from "./generated/BackupList";
import type { BackupReason } from "./generated/BackupReason";
import type { ChangeKind } from "./generated/ChangeKind";
import type { CommandError } from "./generated/CommandError";
import type { Connection } from "./generated/Connection";
import type { ConnectionKind } from "./generated/ConnectionKind";
import type { Credential } from "./generated/Credential";
import type { CredentialKind } from "./generated/CredentialKind";
import type { CredentialSecrets } from "./generated/CredentialSecrets";
import type { EditSaveOutcome } from "./generated/EditSaveOutcome";
import type { EditSession } from "./generated/EditSession";
import type { EditStatus } from "./generated/EditStatus";
import type { ErrorCode } from "./generated/ErrorCode";
import type { FieldChange } from "./generated/FieldChange";
import type { FileEntry } from "./generated/FileEntry";
import type { FileKind } from "./generated/FileKind";
import type { FileListing } from "./generated/FileListing";
import type { FolderSize } from "./generated/FolderSize";
import type { GitSyncActionResult } from "./generated/GitSyncActionResult";
import type { GitSyncCommitInput } from "./generated/GitSyncCommitInput";
import type { GitSyncDiff } from "./generated/GitSyncDiff";
import type { GitSyncRunInput } from "./generated/GitSyncRunInput";
import type { GitSyncRunResult } from "./generated/GitSyncRunResult";
import type { GitSyncSnapshot } from "./generated/GitSyncSnapshot";
import type { HighlightRule } from "./generated/HighlightRule";
import type { HostKeyMismatch } from "./generated/HostKeyMismatch";
import type { ImportCredentialPlan } from "./generated/ImportCredentialPlan";
import type { ImportItem } from "./generated/ImportItem";
import type { ImportNotice } from "./generated/ImportNotice";
import type { ImportPreview } from "./generated/ImportPreview";
import type { ImportResult } from "./generated/ImportResult";
import type { ImportSkip } from "./generated/ImportSkip";
import type { ImportSkipCategory } from "./generated/ImportSkipCategory";
import type { ItemChange } from "./generated/ItemChange";
import type { RestoreDiff } from "./generated/RestoreDiff";
import type { Script } from "./generated/Script";
import type { ScriptPlatform } from "./generated/ScriptPlatform";
import type { ScriptResult } from "./generated/ScriptResult";
import type { SecretsStatus } from "./generated/SecretsStatus";
import type { SftpSessionInfo } from "./generated/SftpSessionInfo";
import type { Snippet } from "./generated/Snippet";
import type { StoreKind } from "./generated/StoreKind";
import type { TagColor } from "./generated/TagColor";
import type { TestAuth } from "./generated/TestAuth";
import type { TestConnectionInput } from "./generated/TestConnectionInput";
import type { TestConnectionResult } from "./generated/TestConnectionResult";
import type { TestJumpHost } from "./generated/TestJumpHost";
import type { TransferEvent } from "./generated/TransferEvent";
import type { UpdateCheck } from "./generated/UpdateCheck";

export type {
  AgentKey,
  AppSettings,
  BackupInfo,
  BackupList,
  BackupReason,
  ChangeKind,
  CommandError,
  Connection,
  ConnectionKind,
  Credential,
  CredentialKind,
  CredentialSecrets,
  EditSaveOutcome,
  EditSession,
  EditStatus,
  ErrorCode,
  FieldChange,
  FileEntry,
  FileKind,
  FileListing,
  FolderSize,
  GitSyncActionResult,
  GitSyncCommitInput,
  GitSyncDiff,
  GitSyncRunInput,
  GitSyncRunResult,
  GitSyncSnapshot,
  HighlightRule,
  HostKeyMismatch,
  ImportCredentialPlan,
  ImportItem,
  ImportNotice,
  ImportPreview,
  ImportResult,
  ImportSkip,
  ImportSkipCategory,
  ItemChange,
  RestoreDiff,
  Script,
  ScriptPlatform,
  ScriptResult,
  SecretsStatus,
  SftpSessionInfo,
  Snippet,
  StoreKind,
  TagColor,
  TestAuth,
  TestConnectionInput,
  TestConnectionResult,
  TestJumpHost,
  TransferEvent,
  UpdateCheck,
};

export type CredentialType = CredentialKind["type"];

/**
 * Payload of `update_credential`. `keep_secrets` tells the backend to keep
 * the stored password / inline key / passphrase and ignore those fields
 * here; the edit form sets it whenever the user did not change them, so
 * unchanged secrets never travel back over IPC.
 */
export type UpdateCredentialPayload = Credential & { keep_secrets?: boolean };

export type ConnectionType = ConnectionKind["type"];

/**
 * The kinds that only authenticate to their SSH server and open no shell:
 * `ssh -L`, `-R` and `-D`.
 */
export const FORWARD_TYPES = ["port_forward", "remote_forward", "dynamic_forward"] as const;
export type ForwardType = (typeof FORWARD_TYPES)[number];

/**
 * The per-connection options the roadmap streams add inputs for, as one
 * object the connection form carries through load, dirty-tracking and
 * submit (see `src/components/connections/form/`). Mirrors
 * `ConnectionAdvanced` in `src-tauri/src/commands/connections.rs`; the
 * fields are flattened into the connection payload.
 */
export type ConnectionAdvanced = Pick<
  Connection,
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

/** One kind of connection: `Connection` narrowed by its `type`. */
export type DirectConnection = Extract<Connection, { type: "direct" }>;

export type PortForwardConnection = Extract<Connection, { type: "port_forward" }>;

export type JumpShellConnection = Extract<Connection, { type: "jump_shell" }>;

export type RemoteForwardConnection = Extract<Connection, { type: "remote_forward" }>;

export type DynamicForwardConnection = Extract<Connection, { type: "dynamic_forward" }>;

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

export type FilesSort = "name" | "size" | "modified";

/** The terminal theme colours a highlighted word can take (`HIGHLIGHT_COLORS` in `models.rs`). */
export const HIGHLIGHT_COLORS = ["red", "yellow", "green", "blue", "magenta", "cyan"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export type SnippetInput = Omit<Snippet, "id">;

export interface ScriptInput {
  name: string;
  body: string;
  platform: ScriptPlatform;
  /** Blank means the platform's default: `sh -s` or `powershell`. */
  interpreter: string;
}

/** A command to run once, not saved: `run_command` takes it. */
export type CommandInput = Pick<ScriptInput, "body" | "platform">;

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
