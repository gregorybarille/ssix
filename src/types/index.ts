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
import type { CommandInput } from "./generated/CommandInput";
import type { Connection } from "./generated/Connection";
import type { ConnectionImportAction } from "./generated/ConnectionImportAction";
import type { ConnectionImportChoice } from "./generated/ConnectionImportChoice";
import type { ConnectionImportMatch } from "./generated/ConnectionImportMatch";
import type { ConnectionImportSkip } from "./generated/ConnectionImportSkip";
import type { ConnectionKind } from "./generated/ConnectionKind";
import type { ConnectionsExportInput } from "./generated/ConnectionsExportInput";
import type { ConnectionsImportInput } from "./generated/ConnectionsImportInput";
import type { ConnectionsImportPreview } from "./generated/ConnectionsImportPreview";
import type { ConnectionsImportResult } from "./generated/ConnectionsImportResult";
import type { ConnectionsPatch } from "./generated/ConnectionsPatch";
import type { Credential } from "./generated/Credential";
import type { CredentialKind } from "./generated/CredentialKind";
import type { CredentialSecrets } from "./generated/CredentialSecrets";
import type { EditSaveOutcome } from "./generated/EditSaveOutcome";
import type { EditSession } from "./generated/EditSession";
import type { EditStatus } from "./generated/EditStatus";
import type { EnvVar } from "./generated/EnvVar";
import type { ErrorCode } from "./generated/ErrorCode";
import type { FieldChange } from "./generated/FieldChange";
import type { FileEntry } from "./generated/FileEntry";
import type { FileKind } from "./generated/FileKind";
import type { FileListing } from "./generated/FileListing";
import type { FolderSize } from "./generated/FolderSize";
import type { GitPrompt } from "./generated/GitPrompt";
import type { GitPromptEvent } from "./generated/GitPromptEvent";
import type { GitSyncApplyInput } from "./generated/GitSyncApplyInput";
import type { GitSyncCommit } from "./generated/GitSyncCommit";
import type { GitSyncIncoming } from "./generated/GitSyncIncoming";
import type { GitSyncPast } from "./generated/GitSyncPast";
import type { GitSyncPastAction } from "./generated/GitSyncPastAction";
import type { GitSyncRepoCheck } from "./generated/GitSyncRepoCheck";
import type { GitSyncRepoInput } from "./generated/GitSyncRepoInput";
import type { GitSyncRunInput } from "./generated/GitSyncRunInput";
import type { GitSyncRunResult } from "./generated/GitSyncRunResult";
import type { GitSyncStatus } from "./generated/GitSyncStatus";
import type { HighlightRule } from "./generated/HighlightRule";
import type { HostKeyMismatch } from "./generated/HostKeyMismatch";
import type { ImportCredentialPlan } from "./generated/ImportCredentialPlan";
import type { ImportItem } from "./generated/ImportItem";
import type { ImportNotice } from "./generated/ImportNotice";
import type { ImportPreview } from "./generated/ImportPreview";
import type { ImportResult } from "./generated/ImportResult";
import type { ImportSkip } from "./generated/ImportSkip";
import type { ImportSource } from "./generated/ImportSource";
import type { ImportSkipCategory } from "./generated/ImportSkipCategory";
import type { ImportedConnection } from "./generated/ImportedConnection";
import type { ItemChange } from "./generated/ItemChange";
import type { IncomingChange } from "./generated/IncomingChange";
import type { LogEntry } from "./generated/LogEntry";
import type { OnConflict } from "./generated/OnConflict";
import type { PaneTarget } from "./generated/PaneTarget";
import type { LintFinding } from "./generated/LintFinding";
import type { RestoreDiff } from "./generated/RestoreDiff";
import type { RunHost } from "./generated/RunHost";
import type { RunInput } from "./generated/RunInput";
import type { RunRecord } from "./generated/RunRecord";
import type { ScpResult } from "./generated/ScpResult";
import type { Script } from "./generated/Script";
import type { ScriptInput } from "./generated/ScriptInput";
import type { ScriptPlatform } from "./generated/ScriptPlatform";
import type { ScriptResult } from "./generated/ScriptResult";
import type { SecretsStatus } from "./generated/SecretsStatus";
import type { TypedCommand } from "./generated/TypedCommand";
import type { SftpSessionInfo } from "./generated/SftpSessionInfo";
import type { Snippet } from "./generated/Snippet";
import type { StoreKind } from "./generated/StoreKind";
import type { TagColor } from "./generated/TagColor";
import type { TestAuth } from "./generated/TestAuth";
import type { TestConnectionInput } from "./generated/TestConnectionInput";
import type { TestConnectionResult } from "./generated/TestConnectionResult";
import type { TestJumpHost } from "./generated/TestJumpHost";
import type { TransferDirection } from "./generated/TransferDirection";
import type { TransferEvent } from "./generated/TransferEvent";
import type { TransferInput } from "./generated/TransferInput";
import type { UpdateCheck } from "./generated/UpdateCheck";
import type { UpdateCredentialPayload } from "./generated/UpdateCredentialPayload";

export type {
  AgentKey,
  AppSettings,
  BackupInfo,
  BackupList,
  BackupReason,
  ChangeKind,
  CommandError,
  CommandInput,
  Connection,
  ConnectionImportAction,
  ConnectionImportChoice,
  ConnectionImportMatch,
  ConnectionImportSkip,
  ConnectionKind,
  ConnectionsExportInput,
  ConnectionsImportInput,
  ConnectionsImportPreview,
  ConnectionsImportResult,
  ConnectionsPatch,
  Credential,
  CredentialKind,
  CredentialSecrets,
  EditSaveOutcome,
  EditSession,
  EditStatus,
  EnvVar,
  ErrorCode,
  FieldChange,
  FileEntry,
  FileKind,
  FileListing,
  FolderSize,
  GitPrompt,
  GitPromptEvent,
  GitSyncApplyInput,
  GitSyncCommit,
  GitSyncIncoming,
  GitSyncPast,
  GitSyncPastAction,
  GitSyncRepoCheck,
  GitSyncRepoInput,
  GitSyncRunInput,
  GitSyncRunResult,
  GitSyncStatus,
  HighlightRule,
  HostKeyMismatch,
  ImportCredentialPlan,
  ImportItem,
  ImportNotice,
  ImportPreview,
  ImportResult,
  ImportSkip,
  ImportSource,
  ImportSkipCategory,
  ImportedConnection,
  ItemChange,
  IncomingChange,
  LogEntry,
  OnConflict,
  PaneTarget,
  LintFinding,
  RestoreDiff,
  RunHost,
  RunInput,
  RunRecord,
  TypedCommand,
  ScpResult,
  Script,
  ScriptInput,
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
  TransferDirection,
  TransferEvent,
  TransferInput,
  UpdateCheck,
  UpdateCredentialPayload,
};

export type CredentialType = CredentialKind["type"];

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
  | "env"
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
 * - `"list"`: one row per item, in a box.
 * - `"tile"`: a grid of cards, one per item.
 */
export type LayoutMode = AppSettings["credential_layout"];
/** How big rows and tiles are; the sizes themselves are in `globals.css` (`--item-*`). */
export type ItemSize = AppSettings["item_size"];
export const ITEM_SIZES: { value: ItemSize; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "normal", label: "Normal" },
  { value: "large", label: "Large" },
];
/**
 * What the connection list can show: every {@link LayoutMode}, plus
 * `"folders"`, a tree grouped by each connection's `folder` path. Credentials
 * and port forwards have no folders, so their settings stay a `LayoutMode` and
 * `save_settings` refuses this value for them.
 */
export type ConnectionLayout = AppSettings["connection_layout"];
export type OpenMode = AppSettings["default_open_mode"];

export type FilesSort = AppSettings["files_sort"];

/** The terminal theme colours a highlighted word can take (`HIGHLIGHT_COLORS` in `models.rs`). */
export type HighlightColor = HighlightRule["color"];
export const HIGHLIGHT_COLORS = [
  "red",
  "yellow",
  "green",
  "blue",
  "magenta",
  "cyan",
] as const satisfies readonly HighlightColor[];

export type SnippetInput = Omit<Snippet, "id" | "tags"> & Partial<Pick<Snippet, "tags">>;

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
  // Ships with SSIX (`src/lib/bundledFont.ts`); the others are used when installed.
  "MesloLGS Nerd Font Mono",
  "JetBrains Mono",
  "Fira Code",
  "Cascadia Code",
  "Source Code Pro",
  "Hack",
  "Inconsolata",
] as const;

export const FONT_SIZES = [10, 12, 13, 14, 16, 18, 20] as const;

