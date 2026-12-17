use serde::{Deserialize, Serialize};
use uuid::Uuid;

// ts-rs is gated to test builds only (see
// Cargo.toml). The macro reads `#[ts(...)]` attributes regardless of
// gating, so we use `#[cfg_attr(test, derive(TS))]` and apply the
// per-type `export_to = "../../src/types/generated/"` path so
// `cargo test` writes the bindings into `<repo>/src/types/generated/`
// (path is relative to the source file = `src-tauri/src/models.rs`).
// Production builds skip ts-rs entirely.
//
// Bindings are committed and a snapshot test (see `models::tests`)
// asserts the on-disk shape matches what the macro emits, so any
// model change that the developer forgets to mirror in `index.ts`
// shows up as a failing `cargo test`.
#[cfg(test)]
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CredentialKind {
    Password {
        password: String,
    },
    /// SSH key credential. Exactly one of `private_key_path` (key on disk) or
    /// `private_key` (inline key contents stored in the secrets file) must be
    /// set. The unset field is `None`/absent. `passphrase` is optional in both
    /// cases.
    SshKey {
        #[cfg_attr(test, ts(optional))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        private_key_path: Option<String>,
        #[cfg_attr(test, ts(optional))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        private_key: Option<String>,
        #[cfg_attr(test, ts(optional))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        passphrase: Option<String>,
    },
    /// Keys held by the SSH agent (`SSH_AUTH_SOCK`). It has no secrets of its
    /// own. Every key in the agent is offered unless one is pinned, as `ssh`
    /// does with `IdentitiesOnly` and an `IdentityFile`.
    Agent {
        /// The one agent key to offer, by its `SHA256:` fingerprint
        /// (`ssh-add -l`). Absent: every key, in the agent's order.
        #[cfg_attr(test, ts(optional))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        key_fingerprint: Option<String>,
        /// That key's comment when it was picked, to name it while the agent
        /// does not hold it.
        #[cfg_attr(test, ts(optional))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        key_comment: Option<String>,
    },
}

impl CredentialKind {
    /// An agent credential that offers every key in the agent.
    pub fn any_agent_key() -> Self {
        Self::Agent {
            key_fingerprint: None,
            key_comment: None,
        }
    }
}

/// A key the SSH agent holds, as `list_agent_keys` reports it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct AgentKey {
    /// `SHA256:<base64>`, as `ssh-add -l` prints it.
    pub fingerprint: String,
    /// The algorithm, such as `ssh-ed25519`.
    pub key_type: String,
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct Credential {
    pub id: String,
    pub name: String,
    pub username: String,
    #[serde(flatten)]
    #[cfg_attr(test, ts(flatten))]
    pub kind: CredentialKind,
    /// When true the credential was auto-created for inline auth and is not
    /// shown in the credentials list. Treated as false when absent (legacy data).
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    #[serde(default)]
    pub is_private: bool,
}

impl Credential {
    #[cfg(test)]
    pub fn new(name: String, username: String, kind: CredentialKind) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name,
            username,
            kind,
            is_private: false,
        }
    }
}

/// Secret material belonging to one credential.
///
/// Lives in `secrets.json`, never in `data.json`. The frontend only sees it
/// through `get_credential_secrets`, which the credential edit form calls
/// when it opens; `get_credentials`, `add_credential` and
/// `update_credential` all return redacted credentials.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct CredentialSecrets {
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passphrase: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_key: Option<String>,
}

/// Tunnel connection kinds.
///
/// `PortForward` opens a local TCP listener on `bind_address:local_port` and forwards
/// every accepted connection through the gateway to `destination_host:destination_port`.
/// The destination need not run sshd — it can be any TCP service (HTTP API, DB, etc.).
/// Equivalent to `ssh -L local_port:destination_host:destination_port gateway`.
///
/// `JumpShell` opens an SSH terminal session to the destination through the gateway,
/// without requiring SSH keys on the gateway. The destination credential is the
/// top-level `Connection.credential_id`. Conceptually `ssh -J gateway destination`.
///
/// `RemoteForward` (`ssh -R`) asks the gateway to listen on `remote_port` and
/// forwards every connection it accepts back to `destination_host:destination_port`
/// on this machine's side. `DynamicForward` (`ssh -D`) runs a local SOCKS5 proxy on
/// `bind_address:local_port` whose connections are dialled by the gateway.
///
/// Legacy data with `type: "tunnel"` is migrated to `JumpShell` on load.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ConnectionKind {
    Direct,
    PortForward {
        gateway_host: String,
        gateway_port: u16,
        gateway_credential_id: String,
        /// The local address to listen on, an IP. Absent means `127.0.0.1`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        bind_address: Option<String>,
        local_port: u16,
        destination_host: String,
        destination_port: u16,
    },
    JumpShell {
        gateway_host: String,
        gateway_port: u16,
        gateway_credential_id: String,
        destination_host: String,
        destination_port: u16,
    },
    RemoteForward {
        gateway_host: String,
        gateway_port: u16,
        gateway_credential_id: String,
        remote_port: u16,
        destination_host: String,
        destination_port: u16,
    },
    DynamicForward {
        gateway_host: String,
        gateway_port: u16,
        gateway_credential_id: String,
        /// The local address to listen on, an IP. Absent means `127.0.0.1`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        bind_address: Option<String>,
        local_port: u16,
    },
    /// Legacy variant retained for backwards compatibility with older `data.json`
    /// files. Migrated to `JumpShell` on load (see `migrate_legacy_kinds`).
    /// New code MUST NOT construct this variant.
    #[serde(rename = "tunnel")]
    #[cfg_attr(test, ts(skip))]
    LegacyTunnel {
        gateway_host: String,
        gateway_port: u16,
        gateway_credential_id: Option<String>,
        destination_host: String,
        destination_port: u16,
    },
}

/// One environment variable of a connection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    #[cfg_attr(test, ts(optional = nullable))]
    pub credential_id: Option<String>,
    #[serde(flatten)]
    #[cfg_attr(test, ts(flatten))]
    pub kind: ConnectionKind,
    /// SSH verbosity, like OpenSSH's `-v` flags: 0 = quiet, 1 = `-v`
    /// (connection steps), 2 = `-vv` (negotiated algorithms), 3 = `-vvv`
    /// (local proposals and timings). Lines go to the Logs view; from 1 the
    /// terminal also shows a "Connected" banner.
    #[cfg_attr(test, ts(as = "Option<u8>", optional))]
    #[serde(default)]
    pub verbosity: u8,
    /// Additional CLI-style flags passed to the SSH subsystem (e.g. `-C` for
    /// compression). Parsed and applied before the handshake.
    // `skip_serializing_if` on every Option/Vec field that
    // already has #[serde(default)]. Round-trips identically and shaves
    // noise from data.json for the common case (most connections leave
    // these unset). Mirrors the existing treatment of `color`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_args: Option<String>,
    /// Local command whose stdin/stdout carry the SSH connection to the
    /// first hop, like OpenSSH's `ProxyCommand` (`%h`, `%p`, `%r`, `%%`).
    /// The first hop is the host of a direct connection, the jump host or
    /// the SSH server of a local forward.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_command: Option<String>,
    /// The name the connection's SSH server is recorded under in known_hosts,
    /// in place of its host and port, like OpenSSH's `HostKeyAlias`: two
    /// machines that share an address behind different jump hosts would
    /// otherwise share one record, each a "changed key" to the other. The
    /// server is the host of a direct connection, the target of a jump
    /// connection and the SSH server of a forward.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_key_alias: Option<String>,
    /// Command to run after the shell session opens, e.g. `sudo su - deploy`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_command: Option<String>,
    /// Variables set in the shell before `login_command`, and for what Run
    /// shows the results of. Plain text, so not for secrets.
    #[cfg_attr(test, ts(as = "Option<Vec<EnvVar>>", optional))]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub env: Vec<EnvVar>,
    /// Preferred starting directory on the remote host.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_path: Option<String>,
    /// User-defined tags. Used for filtering/search. Empty by default.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Optional Open Color name (e.g. "blue", "violet") used as the tab accent.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Forward the local SSH agent to the remote host (`ssh -A`).
    /// Stored only for now (roadmap: auth).
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    #[serde(default)]
    pub agent_forwarding: bool,
    /// Seconds between keepalive requests, 0 for none; `None` uses
    /// `AppSettings::keepalive_interval`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keepalive_interval: Option<u16>,
    /// Reconnect after the session drops; `None` uses `AppSettings::auto_reconnect`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_reconnect: Option<bool>,
    /// Log the session's output to disk; `None` uses `AppSettings::session_log_enabled`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_session: Option<bool>,
    /// Terminal font family for this connection; `None` uses the setting
    /// (roadmap: terminal-ux).
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    /// Terminal font size for this connection; `None` uses the setting.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u8>,
    /// Terminal colour scheme for this connection; `None` uses the setting.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_scheme: Option<String>,
    /// Folder path the connection is filed under, `/`-separated
    /// (`prod/eu`); `None` is the root (roadmap: folders).
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// A direct connection saved with no credential on purpose: it asks for a
    /// user name and password when a terminal opens it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ask_login: bool,
}

impl Connection {
    pub fn new(
        name: String,
        host: String,
        port: u16,
        credential_id: Option<String>,
        kind: ConnectionKind,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name,
            host,
            port,
            credential_id,
            kind,
            verbosity: 0,
            extra_args: None,
            proxy_command: None,
            host_key_alias: None,
            login_command: None,
            env: Vec::new(),
            remote_path: None,
            tags: Vec::new(),
            color: None,
            agent_forwarding: false,
            keepalive_interval: None,
            auto_reconnect: None,
            log_session: None,
            font_family: None,
            font_size: None,
            color_scheme: None,
            folder: None,
            ask_login: false,
        }
    }

    /// Every credential id this connection refers to: the destination
    /// credential and, for tunnels, the gateway credential.
    pub fn credential_ids(&self) -> impl Iterator<Item = &str> {
        self.credential_id
            .as_deref()
            .into_iter()
            .chain(self.kind.gateway_credential_id())
            .filter(|id| !id.is_empty())
    }
}

impl ConnectionKind {
    /// The gateway's credential id, for the kinds that go through one.
    /// This match and `gateway_credential_id_mut`'s are exhaustive on
    /// purpose: a new kind must say whether it has a gateway credential.
    pub(crate) fn gateway_credential_id(&self) -> Option<&str> {
        match self {
            ConnectionKind::PortForward {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::JumpShell {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::RemoteForward {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::DynamicForward {
                gateway_credential_id,
                ..
            } => Some(gateway_credential_id),
            ConnectionKind::LegacyTunnel {
                gateway_credential_id,
                ..
            } => gateway_credential_id.as_deref(),
            ConnectionKind::Direct => None,
        }
    }

    /// Mutable gateway credential id of a current tunnel kind.
    pub(crate) fn gateway_credential_id_mut(&mut self) -> Option<&mut String> {
        match self {
            ConnectionKind::PortForward {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::JumpShell {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::RemoteForward {
                gateway_credential_id,
                ..
            }
            | ConnectionKind::DynamicForward {
                gateway_credential_id,
                ..
            } => Some(gateway_credential_id),
            ConnectionKind::LegacyTunnel { .. } | ConnectionKind::Direct => None,
        }
    }

    /// Whether this kind is a forward (`ssh -L`, `-R` or `-D`): it only
    /// authenticates to its gateway and opens no shell, so SCP, scripts
    /// and bulk shell actions refuse it.
    pub fn is_forward(&self) -> bool {
        matches!(
            self,
            ConnectionKind::PortForward { .. }
                | ConnectionKind::RemoteForward { .. }
                | ConnectionKind::DynamicForward { .. }
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct AppSettings {
    #[serde(default = "default_font_size")]
    pub font_size: u8,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_color_scheme")]
    pub color_scheme: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    /// How terminals look where it is not as the app: unset, the app's font, its
    /// size and the colours of its theme. A connection's own choice comes first.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_font_family: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_font_size: Option<u8>,
    /// One of `TERMINAL_COLOR_SCHEMES` (`commands/connections.rs`).
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_color_scheme: Option<String>,
    /// Layout for the Connections list ("list" or "tile"). Defaults to "list".
    #[cfg_attr(test, ts(type = "\"list\" | \"tile\" | \"folders\""))]
    #[serde(default = "default_layout")]
    pub connection_layout: String,
    /// Layout for the Credentials list ("list" or "tile"). Defaults to "list".
    #[cfg_attr(test, ts(type = "\"list\" | \"tile\""))]
    #[serde(default = "default_layout")]
    pub credential_layout: String,
    /// Layout for the Port forwards list ("list" or "tile"). Defaults to "list".
    #[cfg_attr(test, ts(type = "\"list\" | \"tile\""))]
    #[serde(default = "default_layout")]
    pub tunnel_layout: String,
    /// Layout for the Snippets list ("list" or "tile"). Defaults to "list".
    #[cfg_attr(test, ts(type = "\"list\" | \"tile\""))]
    #[serde(default = "default_layout")]
    pub snippet_layout: String,
    /// How big the rows and tiles of those four lists are. Defaults to "normal".
    #[cfg_attr(test, ts(type = "\"compact\" | \"normal\" | \"large\""))]
    #[serde(default = "default_item_size")]
    pub item_size: String,
    /// Whether the Connections list shows each address; off, only its tooltip does.
    #[serde(default = "default_true")]
    pub show_addresses: bool,
    /// Default behavior when launching a new terminal: "tab", "split_right", or "split_down".
    #[cfg_attr(test, ts(type = "\"tab\" | \"split_right\" | \"split_down\""))]
    #[serde(default = "default_open_mode")]
    pub default_open_mode: String,
    /// When true, selecting text in a terminal pane immediately copies it to
    /// the system clipboard (classic xterm behavior). Defaults to `false` so
    /// that selecting text never silently overwrites the user's clipboard.
    /// Cmd/Ctrl+C still copies the active selection regardless of this flag.
    #[serde(default)]
    pub auto_copy_selection: bool,
    /// Filesystem path to a local git checkout used for sanitized SSIX config sync.
    #[cfg_attr(test, ts(optional = nullable))]
    #[serde(default)]
    pub git_sync_repo_path: Option<String>,
    /// Git remote name used for fetch/pull/push checks.
    #[serde(default = "default_git_remote")]
    pub git_sync_remote: String,
    /// Optional branch override. When omitted, SSIX uses the current branch.
    #[cfg_attr(test, ts(optional = nullable))]
    #[serde(default)]
    pub git_sync_branch: Option<String>,
    /// Pull the Git Sync repository once when the app starts.
    #[serde(default)]
    pub git_sync_pull_on_start: bool,
    /// Check snippets and scripts for mistakes while they are written.
    #[serde(default = "default_true")]
    pub lint_shell_code: bool,
    /// Suggest the commands typed before in a terminal, and remember them.
    #[serde(default = "default_true")]
    pub suggest_commands: bool,
    /// The color of a terminal, in the lists and tabs, where a long command
    /// ended unseen: one of `OPEN_COLORS`.
    #[serde(default = "default_command_done_color")]
    pub command_done_color: String,
    /// Play a sound then too.
    #[serde(default)]
    pub command_done_sound: bool,
    /// Take automatic local backups of the data directory (see `backup.rs`).
    #[serde(default = "default_true")]
    pub backup_enabled: bool,
    /// Hours between automatic backups.
    #[serde(default = "default_backup_interval_hours")]
    pub backup_interval_hours: u32,
    /// How many automatic backups to keep; manual ones are kept until deleted.
    #[serde(default = "default_backup_keep")]
    pub backup_keep: u32,
    /// Seconds between SSH keepalive requests on a shell session, 0 for none.
    #[serde(default = "default_keepalive_interval")]
    pub keepalive_interval: u16,
    /// Reconnect a dropped shell session automatically.
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    /// Open a second terminal to the same place on the login of the first.
    #[serde(default = "default_true")]
    pub share_logins: bool,
    /// How many reconnect attempts before giving up.
    #[serde(default = "default_reconnect_max_attempts")]
    pub reconnect_max_attempts: u8,
    /// Write every shell session's output to a log file.
    #[serde(default)]
    pub session_log_enabled: bool,
    /// Close a terminal's pane by itself when its shell exits. Off: the pane
    /// stays, with Reconnect and Close.
    #[serde(default)]
    pub close_on_exit: bool,
    /// Where session logs go; `None` is `<data_dir>/session-logs`.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_log_dir: Option<String>,
    /// View ids of the sidebar's top group, in order. Both empty is the default
    /// order, which then follows the app as views are added.
    #[serde(default)]
    pub sidebar_top: Vec<String>,
    /// View ids of the sidebar's bottom group, in order.
    #[serde(default)]
    pub sidebar_bottom: Vec<String>,
    /// Ask GitHub for a newer stable release when the app starts.
    #[serde(default = "default_true")]
    pub update_check: bool,
    /// View ids the sidebar shows no button for. Their place in the order is kept.
    #[serde(default)]
    pub sidebar_hidden: Vec<String>,
    /// Show each sidebar button's name under its icon.
    #[serde(default)]
    pub sidebar_labels: bool,
    /// Files view: list names that start with a dot, in the pane of this computer.
    #[serde(default = "default_true")]
    pub files_show_hidden: bool,
    /// Files view: the same choice for the server's pane. A file from before
    /// schema 4 takes `files_show_hidden` for it (see `migrate_to_current`).
    #[serde(default = "default_true")]
    pub files_show_hidden_remote: bool,
    /// Files view: the column rows are sorted by, one of `FILES_SORTS`.
    #[cfg_attr(test, ts(type = "\"name\" | \"size\" | \"modified\""))]
    #[serde(default = "default_files_sort")]
    pub files_sort: String,
    /// Files view: sort from the largest, newest or last name first.
    #[serde(default)]
    pub files_sort_descending: bool,
    /// Files view: show the Size column.
    #[serde(default = "default_true")]
    pub files_show_size: bool,
    /// Words coloured in terminal output, in order: the first rule that
    /// matches a word wins. Display only: what is sent and logged is unchanged.
    /// Missing from a file written before the setting existed: the defaults.
    #[serde(default = "default_highlight_rules")]
    pub highlight_rules: Vec<HighlightRule>,
    /// Colour dates and times in terminal output (`timestampPattern` in
    /// `src/components/terminal/keywordHighlight.ts`).
    #[serde(default = "default_true")]
    pub highlight_timestamps: bool,
    /// A colour per tag. A connection with no colour of its own takes the
    /// colour of its first tag that has one. Tags compare ignoring case.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tag_colors: Vec<TagColor>,
}

/// The colour a tag gives its connections, those with no colour of their own.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TagColor {
    /// The tag as first coloured; another spelling of it is the same tag.
    pub tag: String,
    /// An Open Color name, as a connection's `color`.
    pub color: String,
}

/// More tag colours than anyone sets by hand: a list past it was not made by the app.
pub const TAG_COLORS_MAX: usize = 1000;

/// The colours a tag can have, as `OPEN_COLORS` in `src/types/index.ts`.
pub const OPEN_COLORS: [&str; 12] = [
    "blue", "green", "red", "yellow", "grape", "cyan", "pink", "orange", "teal", "violet",
    "indigo", "lime",
];

/// A word or phrase coloured wherever it appears in terminal output, whole
/// words only and ignoring case (`docs/terminal-ux.md`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct HighlightRule {
    pub word: String,
    /// One of `HIGHLIGHT_COLORS`: the terminal theme's colour of that name.
    #[cfg_attr(
        test,
        ts(type = "\"red\" | \"yellow\" | \"green\" | \"blue\" | \"magenta\" | \"cyan\"")
    )]
    pub color: String,
}

impl HighlightRule {
    /// Why the settings form could not have made this rule on its own.
    fn error(&self) -> Option<String> {
        let word = self.word.as_str();
        if word.trim().is_empty() || word.trim() != word {
            return Some(
                "A highlighted word must not be empty or start or end with a space".to_string(),
            );
        }
        if word.chars().count() > HIGHLIGHT_WORD_MAX || word.chars().any(char::is_control) {
            return Some(format!(
                "A highlighted word has at most {HIGHLIGHT_WORD_MAX} characters and no control characters"
            ));
        }
        if !HIGHLIGHT_COLORS.contains(&self.color.as_str()) {
            return Some(format!("{:?} is not a highlight color", self.color));
        }
        None
    }
}

fn default_font_size() -> u8 {
    14
}
fn default_keepalive_interval() -> u16 {
    30
}
fn default_reconnect_max_attempts() -> u8 {
    5
}
fn default_font_family() -> String {
    "MesloLGS Nerd Font Mono".to_string()
}
fn default_color_scheme() -> String {
    "blue".to_string()
}
/// What `save_settings` accepts for the theme, open mode and font size.
pub const THEMES: [&str; 2] = ["dark", "light"];
pub const OPEN_MODES: [&str; 3] = ["tab", "split_right", "split_down"];
/// What the Files view can sort by.
pub const FILES_SORTS: [&str; 3] = ["name", "size", "modified"];
pub const FONT_SIZES: std::ops::RangeInclusive<u8> = 8..=32;
/// What `save_settings` accepts for the reconnect and backup numbers.
pub const RECONNECT_ATTEMPTS: std::ops::RangeInclusive<u8> = 1..=20;
pub const BACKUP_INTERVAL_HOURS: std::ops::RangeInclusive<u32> = 1..=720;
pub const BACKUP_KEEP: std::ops::RangeInclusive<u32> = 1..=100;
/// What `save_settings` accepts for the highlight rules.
pub const HIGHLIGHT_COLORS: [&str; 6] = ["red", "yellow", "green", "blue", "magenta", "cyan"];
pub const HIGHLIGHT_RULES_MAX: usize = 50;
pub const HIGHLIGHT_WORD_MAX: usize = 64;

fn default_theme() -> String {
    "dark".to_string()
}
fn default_layout() -> String {
    "list".to_string()
}

/// What the credential and port forward lists can show.
pub const LIST_LAYOUTS: [&str; 2] = ["list", "tile"];
/// What the connection list can show: the folder tree exists only there.
pub const CONNECTION_LAYOUTS: [&str; 3] = ["list", "tile", "folders"];
pub const ITEM_SIZES: [&str; 3] = ["compact", "normal", "large"];
fn default_command_done_color() -> String {
    "green".to_string()
}

fn default_item_size() -> String {
    "normal".to_string()
}
fn default_open_mode() -> String {
    "tab".to_string()
}
/// The log levels and failure words a new list starts with; the settings form
/// reads the same file to add them back.
pub fn default_highlight_rules() -> Vec<HighlightRule> {
    serde_json::from_str(include_str!("../../src/lib/defaultHighlightRules.json"))
        .expect("defaultHighlightRules.json is a list of highlight rules")
}
fn default_files_sort() -> String {
    "name".to_string()
}
fn default_git_remote() -> String {
    "origin".to_string()
}
fn default_true() -> bool {
    true
}
fn default_backup_interval_hours() -> u32 {
    24
}
fn default_backup_keep() -> u32 {
    10
}

/// Far more views than the app has: these only keep the stored lists sane.
const SIDEBAR_VIEWS_MAX: usize = 64;
const SIDEBAR_VIEW_ID_MAX: usize = 64;

impl AppSettings {
    /// A stored layout this build cannot show (a hand edit, a newer build, or
    /// the folder tree on a list that has none) falls back to the plain list
    /// instead of leaving a view with nothing to render. Any other value
    /// `save_settings` would refuse (a hand edit or an older build) falls back
    /// to its default too, so it cannot block every later save. Returns whether
    /// any changed.
    pub fn reset_unknown_choices(&mut self) -> bool {
        let mut any = false;
        let mut reset = |value: &mut String, known: &[&str], default: fn() -> String| {
            if !known.contains(&value.as_str()) {
                *value = default();
                any = true;
            }
        };
        reset(
            &mut self.connection_layout,
            &CONNECTION_LAYOUTS,
            default_layout,
        );
        reset(&mut self.credential_layout, &LIST_LAYOUTS, default_layout);
        reset(&mut self.tunnel_layout, &LIST_LAYOUTS, default_layout);
        reset(&mut self.snippet_layout, &LIST_LAYOUTS, default_layout);
        reset(&mut self.item_size, &ITEM_SIZES, default_item_size);
        reset(
            &mut self.command_done_color,
            &OPEN_COLORS,
            default_command_done_color,
        );
        reset(&mut self.theme, &THEMES, default_theme);
        reset(&mut self.default_open_mode, &OPEN_MODES, default_open_mode);
        reset(&mut self.files_sort, &FILES_SORTS, default_files_sort);
        use crate::commands::connections::{
            validate_color_scheme, validate_font_family, validate_font_size,
        };
        use crate::commands::settings::{validate_keepalive_interval, validate_session_log_dir};
        use crate::git_sync::{validate_git_branch, validate_git_remote};
        let defaults = Self::default();
        let mut refused = |bad: bool| {
            any |= bad;
            bad
        };
        if refused(!FONT_SIZES.contains(&self.font_size)) {
            self.font_size = defaults.font_size;
        }
        if refused(validate_font_size(self.terminal_font_size).is_err()) {
            self.terminal_font_size = None;
        }
        if refused(validate_font_family(self.terminal_font_family.as_deref()).is_err()) {
            self.terminal_font_family = None;
        }
        if refused(validate_color_scheme(self.terminal_color_scheme.as_deref()).is_err()) {
            self.terminal_color_scheme = None;
        }
        if refused(validate_keepalive_interval(self.keepalive_interval).is_err()) {
            self.keepalive_interval = defaults.keepalive_interval;
        }
        if refused(!RECONNECT_ATTEMPTS.contains(&self.reconnect_max_attempts)) {
            self.reconnect_max_attempts = defaults.reconnect_max_attempts;
        }
        if refused(!BACKUP_INTERVAL_HOURS.contains(&self.backup_interval_hours)) {
            self.backup_interval_hours = defaults.backup_interval_hours;
        }
        if refused(!BACKUP_KEEP.contains(&self.backup_keep)) {
            self.backup_keep = defaults.backup_keep;
        }
        if refused(validate_git_remote(&self.git_sync_remote).is_err()) {
            self.git_sync_remote = defaults.git_sync_remote;
        }
        let bad_branch = |b: &String| !b.trim().is_empty() && validate_git_branch(b).is_err();
        if refused(self.git_sync_branch.as_ref().is_some_and(bad_branch)) {
            self.git_sync_branch = None;
        }
        if refused(validate_session_log_dir(self.session_log_dir.as_deref()).is_err()) {
            self.session_log_dir = None;
        }
        any |= self.keep_valid_highlight_rules();
        any |= self.keep_valid_tag_colors();
        any
    }

    /// One colour per tag (ignoring case), the first kept; a blank tag or a
    /// colour not in `OPEN_COLORS`, as the app never sends, is dropped.
    fn keep_valid_tag_colors(&mut self) -> bool {
        let before = self.tag_colors.len();
        let mut seen = std::collections::HashSet::new();
        self.tag_colors.retain(|entry| {
            let tag = entry.tag.trim();
            !tag.is_empty()
                && tag == entry.tag
                && OPEN_COLORS.contains(&entry.color.as_str())
                && seen.insert(tag.to_lowercase())
        });
        self.tag_colors.truncate(TAG_COLORS_MAX);
        self.tag_colors.len() != before
    }

    /// Refuse a sidebar order that cannot have come from the sidebar. Which ids
    /// name a view is for the frontend, which ignores the ones it does not know.
    pub fn check_sidebar_order(&self) -> Result<(), String> {
        let is_view_id = |id: &String| {
            !id.is_empty()
                && id.len() <= SIDEBAR_VIEW_ID_MAX
                && id.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        };
        for list in [
            &self.sidebar_top,
            &self.sidebar_bottom,
            &self.sidebar_hidden,
        ] {
            if list.len() > SIDEBAR_VIEWS_MAX || !list.iter().all(is_view_id) {
                return Err("The sidebar order is not a list of views".to_string());
            }
        }
        Ok(())
    }

    /// A stored sidebar order that fails that check (only a hand edit can do it)
    /// goes back to the default, so it cannot block every later settings save.
    /// Returns whether it did.
    pub fn reset_bad_sidebar_order(&mut self) -> bool {
        if self.check_sidebar_order().is_ok() {
            return false;
        }
        self.sidebar_top.clear();
        self.sidebar_bottom.clear();
        self.sidebar_hidden.clear();
        true
    }

    /// Refuse tag colours the settings could not have made: blank, a colour
    /// not in `OPEN_COLORS`, twice the same tag (ignoring case), or more than
    /// `TAG_COLORS_MAX`.
    pub fn check_tag_colors(&self) -> Result<(), String> {
        if self.tag_colors.len() > TAG_COLORS_MAX {
            return Err(format!("At most {TAG_COLORS_MAX} tag colors"));
        }
        let mut seen = std::collections::HashSet::new();
        for entry in &self.tag_colors {
            if entry.tag.trim().is_empty() || entry.tag.trim() != entry.tag {
                return Err(
                    "A colored tag must not be empty or start or end with a space".to_string(),
                );
            }
            if !OPEN_COLORS.contains(&entry.color.as_str()) {
                return Err(format!("Tag {:?} has no color SSIX knows", entry.tag));
            }
            if !seen.insert(entry.tag.to_lowercase()) {
                return Err(format!("Tag {:?} is colored twice", entry.tag));
            }
        }
        Ok(())
    }

    /// Refuse a rule the settings form cannot make (the same rules as
    /// `highlightWordError` in `src/lib/settingsValidation.ts`).
    pub fn check_highlight_rules(&self) -> Result<(), String> {
        if self.highlight_rules.len() > HIGHLIGHT_RULES_MAX {
            return Err(format!("At most {HIGHLIGHT_RULES_MAX} highlighted words"));
        }
        let mut seen = std::collections::HashSet::new();
        for rule in &self.highlight_rules {
            if let Some(error) = rule.error() {
                return Err(error);
            }
            if !seen.insert(rule.word.to_lowercase()) {
                return Err(format!("{:?} is highlighted twice", rule.word));
            }
        }
        Ok(())
    }

    /// Keep the stored rules that check would accept: the first of a repeated
    /// word, at most `HIGHLIGHT_RULES_MAX`. A hand edit, or a colour from a
    /// newer version, costs only its own rule. Returns whether any went.
    fn keep_valid_highlight_rules(&mut self) -> bool {
        let before = self.highlight_rules.len();
        let mut seen = std::collections::HashSet::new();
        self.highlight_rules
            .retain(|rule| rule.error().is_none() && seen.insert(rule.word.to_lowercase()));
        self.highlight_rules.truncate(HIGHLIGHT_RULES_MAX);
        self.highlight_rules.len() != before
    }

    /// Refuse a layout its list cannot show, or a size or color there is not, so it can never be stored.
    pub fn check_layouts(&self) -> Result<(), String> {
        for (label, layout, known) in [
            (
                "connection",
                &self.connection_layout,
                &CONNECTION_LAYOUTS[..],
            ),
            ("credential", &self.credential_layout, &LIST_LAYOUTS[..]),
            ("port forward", &self.tunnel_layout, &LIST_LAYOUTS[..]),
            ("snippet", &self.snippet_layout, &LIST_LAYOUTS[..]),
        ] {
            if !known.contains(&layout.as_str()) {
                return Err(format!("The {label} list has no {layout:?} layout"));
            }
        }
        if !ITEM_SIZES.contains(&self.item_size.as_str()) {
            return Err(format!("There is no {:?} item size", self.item_size));
        }
        if !OPEN_COLORS.contains(&self.command_done_color.as_str()) {
            return Err(format!(
                "There is no color {:?} for a finished command",
                self.command_done_color
            ));
        }
        Ok(())
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            font_size: default_font_size(),
            font_family: default_font_family(),
            color_scheme: default_color_scheme(),
            theme: default_theme(),
            terminal_font_family: None,
            terminal_font_size: None,
            terminal_color_scheme: None,
            connection_layout: default_layout(),
            credential_layout: default_layout(),
            tunnel_layout: default_layout(),
            snippet_layout: default_layout(),
            item_size: default_item_size(),
            show_addresses: true,
            default_open_mode: default_open_mode(),
            auto_copy_selection: false,
            git_sync_repo_path: None,
            git_sync_remote: default_git_remote(),
            git_sync_branch: None,
            git_sync_pull_on_start: false,
            lint_shell_code: true,
            suggest_commands: true,
            command_done_color: default_command_done_color(),
            command_done_sound: false,
            backup_enabled: true,
            backup_interval_hours: default_backup_interval_hours(),
            backup_keep: default_backup_keep(),
            keepalive_interval: default_keepalive_interval(),
            auto_reconnect: true,
            share_logins: true,
            reconnect_max_attempts: default_reconnect_max_attempts(),
            session_log_enabled: false,
            close_on_exit: false,
            session_log_dir: None,
            sidebar_top: Vec::new(),
            sidebar_bottom: Vec::new(),
            update_check: true,
            sidebar_hidden: Vec::new(),
            sidebar_labels: false,
            files_show_hidden: true,
            files_show_hidden_remote: true,
            files_sort: default_files_sort(),
            files_sort_descending: false,
            files_show_size: true,
            highlight_rules: default_highlight_rules(),
            highlight_timestamps: true,
            tag_colors: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct AppData {
    /// Monotonically-increasing schema stamp. Legacy
    /// `data.json` files written before this field existed deserialize
    /// as version 0; `migrate_to_current()` walks them up to
    /// `CURRENT_SCHEMA_VERSION` and re-stamps before save. Bump
    /// `CURRENT_SCHEMA_VERSION` and add a `migrate_v{N-1}_to_v{N}`
    /// branch any time you change the on-disk shape in a way that
    /// requires a one-time fixup at load time.
    #[serde(default)]
    pub schema_version: u32,
    pub credentials: Vec<Credential>,
    pub connections: Vec<Connection>,
    pub settings: AppSettings,
    /// Saved scripts. Files from before scripts existed have none.
    #[serde(default)]
    pub scripts: Vec<Script>,
    /// Saved snippets (roadmap: snippets). Files from before have none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub snippets: Vec<Snippet>,
}

/// Current `AppData.schema_version` written by this build.
///
/// Version history:
/// - 0 — implicit; pre-Phase-6b files with no `schema_version` field.
///   Treated identically to v1 in-memory; `migrate_legacy_kinds`
///   already covered the LegacyTunnel → JumpShell rewrite that
///   was the only on-disk shape change to date.
/// - 1 — first explicit stamp. No data shape change vs v0; the
///   version is recorded so future migrations can branch on
///   "before/after this point" without ambiguity.
/// - 2 — credentials can pin one agent key (`key_fingerprint`,
///   `key_comment`) and connections can hold a `host_key_alias`. No
///   migration: a v1 file is v2 as it stands. Raised so builds at 1 open
///   a file holding these read-only rather than save over it without them.
/// - 3 — settings gained the update check, hidden sidebar views, the Files
///   view's sort and columns, and highlighted words. No migration; raised for
///   the same reason (1.1.0 would save the settings without them).
/// - 4 — the Files view's hidden files choice is one per pane
///   (`files_show_hidden_remote`): the server's pane starts with the choice
///   both panes had. Settings also gained `close_on_exit`, with no migration.
///   Raised so 2.0.0 does not save the settings without them.
/// - 5 — scripts gained `tags`, connections `env`, and settings `sidebar_labels`. Scripts and
///   Snippets became one view, Snippets: it shows when only Snippets was hidden.
///   Settings gained `git_sync_pull_on_start`, `lint_shell_code`, `command_done_color`,
///   `command_done_sound`, `item_size`, `share_logins`, `show_addresses`, `suggest_commands`,
///   `snippet_layout` and the terminal's look (`terminal_font_family`, `terminal_font_size`,
///   `terminal_color_scheme`), with no migration.
pub const CURRENT_SCHEMA_VERSION: u32 = 5;

impl Default for AppData {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            credentials: Vec::new(),
            connections: Vec::new(),
            settings: AppSettings::default(),
            scripts: Vec::new(),
            snippets: Vec::new(),
        }
    }
}

/// A saved command the user pastes into a terminal (see `commands/snippets.rs`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

pub const DEFAULT_SCRIPT_INTERPRETER: &str = "sh -s";

/// The PowerShell a Windows script runs in when none is given.
pub const DEFAULT_WINDOWS_INTERPRETER: &str = "powershell";

fn default_script_interpreter() -> String {
    DEFAULT_SCRIPT_INTERPRETER.to_string()
}

/// The kind of host a script is written for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum ScriptPlatform {
    /// Linux, macOS, BSD: any host with a POSIX `sh`.
    #[default]
    Posix,
    /// Windows OpenSSH: the body is a PowerShell script.
    Windows,
}

impl ScriptPlatform {
    pub fn default_interpreter(self) -> &'static str {
        match self {
            ScriptPlatform::Posix => DEFAULT_SCRIPT_INTERPRETER,
            ScriptPlatform::Windows => DEFAULT_WINDOWS_INTERPRETER,
        }
    }
}

/// A script the user runs on one or more hosts. On POSIX hosts
/// `interpreter` is the remote command that receives `body` on its standard
/// input (`sh -s`, `bash -s`, `python3 -`); on Windows it is the PowerShell
/// that runs it (`powershell`, `pwsh`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct Script {
    pub id: String,
    pub name: String,
    pub body: String,
    #[serde(default)]
    pub platform: ScriptPlatform,
    #[serde(default = "default_script_interpreter")]
    pub interpreter: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

impl Script {
    pub fn new(
        name: String,
        body: String,
        platform: ScriptPlatform,
        interpreter: String,
        tags: Vec<String>,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            name,
            body,
            platform,
            interpreter,
            tags,
        }
    }
}

impl AppData {
    /// Run every migration from the loaded `schema_version` up to
    /// `CURRENT_SCHEMA_VERSION` and stamp the result. Idempotent: a
    /// file already at `CURRENT_SCHEMA_VERSION` is left untouched.
    ///
    /// Migration order matters: `migrate_legacy_kinds` runs first
    /// regardless of stamp because pre-stamp files (v0) may carry the
    /// LegacyTunnel variant that v1+ readers must not see.
    ///
    /// Returns whether anything changed, the version stamp included, so
    /// `storage::persist_migrations` knows the file needs saving. A future
    /// `if self.schema_version < N` branch needs no extra bookkeeping: the
    /// stamp moving is itself a change.
    pub fn migrate_to_current(&mut self) -> bool {
        let loaded_version = self.schema_version;
        // Step 1: legacy variants are dropped on every load (cheap, idempotent).
        let migrated = self.migrate_legacy_kinds();
        let dropped = self.drop_dangling_credential_refs();
        let folders = self.clean_stored_folders();
        let layouts = self.settings.reset_unknown_choices();
        let sidebar = self.settings.reset_bad_sidebar_order();

        // Step 2: future-proofing scaffold. Add branches here as the
        // schema evolves:
        //
        //   if self.schema_version < 2 {
        //       // migrate v1 → v2
        //   }
        //   if self.schema_version < 3 { … }
        if loaded_version < 4 {
            // One choice for both panes until then: the server's pane keeps it.
            self.settings.files_show_hidden_remote = self.settings.files_show_hidden;
        }
        if loaded_version < 5 {
            // Scripts are in the Snippets view now: hidden with only Snippets, they would be lost.
            let hidden = &mut self.settings.sidebar_hidden;
            if !hidden.iter().any(|id| id == "scripts") {
                hidden.retain(|id| id != "snippets");
            }
        }

        self.schema_version = CURRENT_SCHEMA_VERSION;
        migrated
            || dropped
            || folders
            || layouts
            || sidebar
            || loaded_version != CURRENT_SCHEMA_VERSION
    }

    /// Bring every stored folder path inside the rules. A path the rules
    /// refuse came from a hand edit or an older build, and must not stop the
    /// app from loading or block the next save of its connection (whose form
    /// may not even show the field). Returns whether any path changed.
    pub fn clean_stored_folders(&mut self) -> bool {
        let mut any = false;
        for conn in &mut self.connections {
            let Some(folder) = conn.folder.as_deref() else {
                continue;
            };
            let cleaned = crate::folder_path::sanitize_stored(folder);
            if cleaned.as_deref() != Some(folder) {
                crate::logs::log_local(
                    "warn",
                    "migration",
                    format!(
                        "Connection {} had the folder {:?}, which is not a valid path; it is now {:?}",
                        conn.id, folder, cleaned
                    ),
                );
                conn.folder = cleaned;
                any = true;
            }
        }
        any
    }

    /// Clear credential references whose credential no longer exists.
    /// Builds before `delete_credential` refused credentials in use left
    /// them behind; cleared, the connection form flags the empty picker
    /// inline instead of the save failing on an id the user cannot see.
    /// Returns whether any reference was cleared.
    pub fn drop_dangling_credential_refs(&mut self) -> bool {
        let mut any = false;
        let known: std::collections::HashSet<&str> =
            self.credentials.iter().map(|c| c.id.as_str()).collect();
        for conn in &mut self.connections {
            let mut dropped = false;
            if conn
                .credential_id
                .as_deref()
                .is_some_and(|id| !known.contains(id))
            {
                conn.credential_id = None;
                dropped = true;
            }
            if let Some(gateway) = conn.kind.gateway_credential_id_mut() {
                if !gateway.is_empty() && !known.contains(gateway.as_str()) {
                    gateway.clear();
                    dropped = true;
                }
            }
            any |= dropped;
            if dropped {
                crate::logs::log_local(
                    "warn",
                    "migration",
                    format!(
                        "Connection {} referred to a deleted credential; it needs a new one",
                        conn.id
                    ),
                );
            }
        }
        any
    }

    /// Migrate legacy `ConnectionKind::LegacyTunnel` entries to `JumpShell`.
    /// `LegacyTunnel.gateway_credential_id` was optional; if absent, we drop the
    /// connection's tunnel-ness and convert it to `Direct` (with a warning logged)
    /// since `JumpShell` requires a gateway credential.
    /// Returns whether any connection was migrated.
    pub fn migrate_legacy_kinds(&mut self) -> bool {
        let mut any = false;
        for conn in &mut self.connections {
            if let ConnectionKind::LegacyTunnel {
                gateway_host,
                gateway_port,
                gateway_credential_id,
                destination_host,
                destination_port,
            } = &conn.kind
            {
                any = true;
                conn.kind = match gateway_credential_id {
                    Some(cred_id) => ConnectionKind::JumpShell {
                        gateway_host: gateway_host.clone(),
                        gateway_port: *gateway_port,
                        gateway_credential_id: cred_id.clone(),
                        destination_host: destination_host.clone(),
                        destination_port: *destination_port,
                    },
                    None => {
                        crate::logs::log_local(
                            "warn",
                            "migration",
                            format!(
                                "Connection {} had legacy tunnel without gateway credential; converting to Direct",
                                conn.id
                            ),
                        );
                        ConnectionKind::Direct
                    }
                };
            }
        }
        any
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every optional field at its default, for literals that only set a
    /// few fields (`Connection { id: ..., ..blank_connection() }`).
    fn blank_connection() -> Connection {
        Connection::new(
            String::new(),
            String::new(),
            22,
            None,
            ConnectionKind::Direct,
        )
    }

    #[test]
    fn test_serde_direct_roundtrip() {
        let kind = ConnectionKind::Direct;
        let json = serde_json::to_string(&kind).unwrap();
        assert_eq!(json, r#"{"type":"direct"}"#);
        let back: ConnectionKind = serde_json::from_str(&json).unwrap();
        assert_eq!(back, kind);
    }

    #[test]
    fn test_serde_port_forward_roundtrip() {
        let kind = ConnectionKind::PortForward {
            gateway_host: "gw.example".into(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred".into(),
            bind_address: None,
            local_port: 9000,
            destination_host: "api.internal".into(),
            destination_port: 80,
        };
        let json = serde_json::to_string(&kind).unwrap();
        assert!(json.contains(r#""type":"port_forward""#));
        assert!(json.contains(r#""local_port":9000"#));
        // Absent unless set, so data.json stays as it was for existing forwards.
        assert!(!json.contains("bind_address"));
        let back: ConnectionKind = serde_json::from_str(&json).unwrap();
        assert_eq!(back, kind);
    }

    #[test]
    fn test_serde_jump_shell_roundtrip() {
        let kind = ConnectionKind::JumpShell {
            gateway_host: "gw.example".into(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred".into(),
            destination_host: "internal.example".into(),
            destination_port: 22,
        };
        let json = serde_json::to_string(&kind).unwrap();
        assert!(json.contains(r#""type":"jump_shell""#));
        let back: ConnectionKind = serde_json::from_str(&json).unwrap();
        assert_eq!(back, kind);
    }

    #[test]
    fn test_legacy_tunnel_deserializes() {
        let json = r#"{
            "type": "tunnel",
            "gateway_host": "gw.example",
            "gateway_port": 22,
            "gateway_credential_id": "gw-cred",
            "destination_host": "internal.example",
            "destination_port": 22
        }"#;
        let parsed: ConnectionKind = serde_json::from_str(json).unwrap();
        assert!(matches!(parsed, ConnectionKind::LegacyTunnel { .. }));
    }

    #[test]
    fn test_dangling_credential_refs_are_cleared_on_load() {
        let kept = Credential::new(
            "kept".into(),
            "root".into(),
            CredentialKind::Password {
                password: String::new(),
            },
        );
        let jump = ConnectionKind::JumpShell {
            gateway_host: "gw".into(),
            gateway_port: 22,
            gateway_credential_id: "deleted-gateway".into(),
            destination_host: "db".into(),
            destination_port: 22,
        };
        let mut data = AppData {
            credentials: vec![kept.clone()],
            connections: vec![
                Connection::new(
                    "a".into(),
                    "h".into(),
                    22,
                    Some("deleted".into()),
                    ConnectionKind::Direct,
                ),
                Connection::new("b".into(), "db".into(), 22, Some(kept.id.clone()), jump),
            ],
            ..AppData::default()
        };
        data.migrate_to_current();

        assert_eq!(data.connections[0].credential_id, None);
        assert_eq!(
            data.connections[1].credential_id.as_deref(),
            Some(kept.id.as_str())
        );
        match &data.connections[1].kind {
            ConnectionKind::JumpShell {
                gateway_credential_id,
                ..
            } => assert_eq!(gateway_credential_id, ""),
            other => panic!("expected a jump shell, got {other:?}"),
        }
        assert_eq!(
            data.connections[1].credential_ids().collect::<Vec<_>>(),
            vec![kept.id.as_str()]
        );
    }

    #[test]
    fn test_migrate_legacy_with_credential() {
        let mut data = AppData::default();
        data.connections.push(Connection {
            id: "c1".into(),
            name: "old".into(),
            host: "internal.example".into(),
            port: 22,
            credential_id: Some("dest-cred".into()),
            kind: ConnectionKind::LegacyTunnel {
                gateway_host: "gw.example".into(),
                gateway_port: 22,
                gateway_credential_id: Some("gw-cred".into()),
                destination_host: "internal.example".into(),
                destination_port: 22,
            },
            ..blank_connection()
        });

        data.migrate_legacy_kinds();

        match &data.connections[0].kind {
            ConnectionKind::JumpShell {
                gateway_credential_id,
                destination_host,
                ..
            } => {
                assert_eq!(gateway_credential_id, "gw-cred");
                assert_eq!(destination_host, "internal.example");
            }
            other => panic!("expected JumpShell, got {:?}", other),
        }
    }

    #[test]
    fn test_migrate_legacy_without_credential_becomes_direct() {
        let mut data = AppData::default();
        data.connections.push(Connection {
            id: "c2".into(),
            name: "old".into(),
            host: "internal.example".into(),
            port: 22,
            credential_id: None,
            kind: ConnectionKind::LegacyTunnel {
                gateway_host: "gw.example".into(),
                gateway_port: 22,
                gateway_credential_id: None,
                destination_host: "internal.example".into(),
                destination_port: 22,
            },
            ..blank_connection()
        });

        data.migrate_legacy_kinds();

        assert_eq!(data.connections[0].kind, ConnectionKind::Direct);
    }

    #[test]
    fn test_migrate_leaves_modern_kinds_untouched() {
        let mut data = AppData::default();
        let pf = ConnectionKind::PortForward {
            gateway_host: "gw".into(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred".into(),
            bind_address: None,
            local_port: 9000,
            destination_host: "api".into(),
            destination_port: 80,
        };
        data.connections.push(Connection {
            id: "c3".into(),
            name: "modern".into(),
            host: "api".into(),
            port: 80,
            credential_id: None,
            kind: pf.clone(),
            ..blank_connection()
        });
        data.migrate_legacy_kinds();
        assert_eq!(data.connections[0].kind, pf);
    }

    #[test]
    fn test_connection_verbosity_default_is_zero() {
        let conn = Connection::new(
            "test".into(),
            "host".into(),
            22,
            None,
            ConnectionKind::Direct,
        );
        assert_eq!(conn.verbosity, 0);
    }

    #[test]
    fn test_connection_verbosity_serde_default() {
        // JSON without verbosity field should deserialize with verbosity == 0.
        let json = r#"{
            "id": "x",
            "name": "test",
            "host": "h",
            "port": 22,
            "type": "direct"
        }"#;
        let conn: Connection = serde_json::from_str(json).unwrap();
        assert_eq!(conn.verbosity, 0);
    }

    #[test]
    fn test_connection_extra_args_serde_default() {
        let json = r#"{
            "id": "x",
            "name": "test",
            "host": "h",
            "port": 22,
            "type": "direct"
        }"#;
        let conn: Connection = serde_json::from_str(json).unwrap();
        assert!(conn.extra_args.is_none());
    }

    #[test]
    fn test_connection_startup_fields_serde_default() {
        let json = r#"{
            "id": "x",
            "name": "test",
            "host": "h",
            "port": 22,
            "type": "direct"
        }"#;
        let conn: Connection = serde_json::from_str(json).unwrap();
        assert!(conn.login_command.is_none());
        assert!(conn.remote_path.is_none());
    }

    #[test]
    fn test_ssh_key_legacy_path_only_deserializes() {
        // Legacy JSON: SshKey with private_key_path as required string and no private_key field.
        let json =
            r#"{"type":"ssh_key","private_key_path":"/home/u/.ssh/id_rsa","passphrase":null}"#;
        let kind: CredentialKind = serde_json::from_str(json).unwrap();
        match kind {
            CredentialKind::SshKey {
                private_key_path,
                private_key,
                passphrase,
            } => {
                assert_eq!(private_key_path.as_deref(), Some("/home/u/.ssh/id_rsa"));
                assert!(private_key.is_none());
                assert!(passphrase.is_none());
            }
            _ => panic!("expected SshKey"),
        }
    }

    #[test]
    fn test_ssh_key_inline_roundtrip() {
        let kind = CredentialKind::SshKey {
            private_key_path: None,
            private_key: Some("-----BEGIN OPENSSH PRIVATE KEY-----\n...".into()),
            passphrase: None,
        };
        let json = serde_json::to_string(&kind).unwrap();
        assert!(json.contains(r#""type":"ssh_key""#));
        assert!(json.contains(r#""private_key":"#));
        assert!(!json.contains("private_key_path"));
        let back: CredentialKind = serde_json::from_str(&json).unwrap();
        assert_eq!(back, kind);
    }

    #[test]
    fn test_ssh_key_path_only_roundtrip_omits_private_key() {
        let kind = CredentialKind::SshKey {
            private_key_path: Some("/home/u/.ssh/id_ed25519".into()),
            private_key: None,
            passphrase: None,
        };
        let json = serde_json::to_string(&kind).unwrap();
        assert!(json.contains(r#""private_key_path":"#));
        assert!(!json.contains(r#""private_key":"#));
        assert!(!json.contains(r#""passphrase":"#));
    }

    #[test]
    fn test_connection_tags_default_empty() {
        let json = r#"{"id":"x","name":"n","host":"h","port":22,"type":"direct"}"#;
        let conn: Connection = serde_json::from_str(json).unwrap();
        assert!(conn.tags.is_empty());
        assert!(conn.color.is_none());
    }

    #[test]
    fn test_connection_with_tags_and_color_roundtrip() {
        let mut c = Connection::new("prod".into(), "h".into(), 22, None, ConnectionKind::Direct);
        c.tags = vec!["prod".into(), "us-east".into()];
        c.color = Some("violet".into());
        let json = serde_json::to_string(&c).unwrap();
        assert!(json.contains(r#""tags":["prod","us-east"]"#));
        assert!(json.contains(r#""color":"violet""#));
        let back: Connection = serde_json::from_str(&json).unwrap();
        assert_eq!(back.tags, c.tags);
        assert_eq!(back.color, c.color);
    }

    #[test]
    fn test_connection_color_omitted_when_none() {
        let c = Connection::new("prod".into(), "h".into(), 22, None, ConnectionKind::Direct);
        let json = serde_json::to_string(&c).unwrap();
        assert!(!json.contains("color"));
    }

    #[test]
    fn test_app_settings_legacy_json_loads_with_layout_defaults() {
        // Legacy data.json without the new layout fields must still load.
        let json = r#"{"font_size":14,"font_family":"JetBrains Mono","color_scheme":"blue","theme":"dark"}"#;
        let s: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(s.connection_layout, "list");
        assert_eq!(s.credential_layout, "list");
        assert_eq!(s.tunnel_layout, "list");
        assert_eq!(s.default_open_mode, "tab");
        assert_eq!(s.git_sync_remote, "origin");
        assert!(s.git_sync_repo_path.is_none());
        assert!(
            !s.auto_copy_selection,
            "legacy data must default to opt-in auto-copy=false"
        );
    }

    #[test]
    fn test_app_settings_default_auto_copy_selection_is_false() {
        let s = AppSettings::default();
        assert!(
            !s.auto_copy_selection,
            "default must be off — selecting text MUST NOT silently overwrite the clipboard"
        );
    }

    #[test]
    fn test_app_settings_auto_copy_selection_roundtrip() {
        let s = AppSettings {
            auto_copy_selection: true,
            ..AppSettings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains(r#""auto_copy_selection":true"#));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert!(back.auto_copy_selection);
    }

    #[test]
    fn test_app_settings_default_includes_layouts() {
        let s = AppSettings::default();
        assert_eq!(s.connection_layout, "list");
        assert_eq!(s.default_open_mode, "tab");
        assert_eq!(s.git_sync_remote, "origin");
    }

    // schema_version stamping + migration ----------------

    #[test]
    fn test_app_data_default_stamps_current_schema_version() {
        let data = AppData::default();
        assert_eq!(data.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn a_sidebar_order_from_before_schema_5_is_kept() {
        let mut data: AppData = serde_json::from_str(
            r#"{"schema_version": 4, "credentials": [], "connections": [],
                "settings": {"sidebar_top": ["files","connections","forwards","scripts"],
                             "sidebar_bottom": ["snippets","credentials","logs"]}}"#,
        )
        .unwrap();
        assert!(data.migrate_to_current());
        assert_eq!(
            data.settings.sidebar_top,
            ["files", "connections", "forwards", "scripts"]
        );
        assert_eq!(
            data.settings.sidebar_bottom,
            ["snippets", "credentials", "logs"]
        );
    }

    #[test]
    fn a_file_from_before_schema_5_shows_snippets_unless_scripts_was_hidden_too() {
        let hidden = |ids: &str| {
            let mut data: AppData = serde_json::from_str(&format!(
                r#"{{"schema_version": 4, "credentials": [], "connections": [],
                    "settings": {{"sidebar_hidden": {ids}}}}}"#
            ))
            .unwrap();
            data.migrate_to_current();
            data.settings.sidebar_hidden
        };
        assert_eq!(hidden(r#"["snippets","logs"]"#), ["logs"]);
        assert_eq!(hidden(r#"["snippets","scripts"]"#), ["snippets", "scripts"]);
    }

    #[test]
    fn a_file_from_before_schema_4_keeps_its_hidden_files_choice_for_the_server_pane() {
        let mut old: AppData = serde_json::from_str(
            r#"{"schema_version": 3, "credentials": [], "connections": [],
                "settings": {"files_show_hidden": false}}"#,
        )
        .unwrap();
        assert!(old.settings.files_show_hidden_remote);
        assert!(old.migrate_to_current());
        assert!(!old.settings.files_show_hidden_remote);
        assert_eq!(old.schema_version, CURRENT_SCHEMA_VERSION);

        // From then on the two are separate: a later load leaves them alone.
        old.settings.files_show_hidden_remote = true;
        assert!(!old.migrate_to_current());
        assert!(old.settings.files_show_hidden_remote);
        assert!(!old.settings.files_show_hidden);
    }

    /// A stored key an older build does not know is dropped when that build
    /// saves, unless the version tells it to open the file read-only. A new
    /// key fails here until the version is raised with it.
    #[test]
    fn a_new_stored_settings_key_comes_with_a_schema_version() {
        let all = AppSettings {
            session_log_dir: Some("/logs".into()),
            terminal_font_family: Some("Hack".into()),
            terminal_font_size: Some(16),
            terminal_color_scheme: Some("nord".into()),
            ..AppSettings::default()
        };
        let stored = serde_json::to_value(all).unwrap();
        let mut keys: Vec<&str> = stored
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            (CURRENT_SCHEMA_VERSION, keys.join(" ")),
            (
                5,
                "auto_copy_selection auto_reconnect backup_enabled backup_interval_hours \
                 backup_keep close_on_exit color_scheme command_done_color \
                 command_done_sound connection_layout credential_layout \
                 default_open_mode files_show_hidden files_show_hidden_remote files_show_size files_sort \
                 files_sort_descending font_family font_size git_sync_branch \
                 git_sync_pull_on_start git_sync_remote git_sync_repo_path highlight_rules highlight_timestamps \
                 item_size keepalive_interval lint_shell_code reconnect_max_attempts session_log_dir \
                 session_log_enabled share_logins show_addresses sidebar_bottom sidebar_hidden sidebar_labels sidebar_top \
                 snippet_layout suggest_commands terminal_color_scheme terminal_font_family terminal_font_size theme \
                 tunnel_layout update_check"
                    .to_string()
            )
        );
    }

    #[test]
    fn test_app_data_legacy_json_without_schema_version_loads_as_zero() {
        // Pre-Phase-6b on-disk shape: no schema_version field.
        let json = r#"{
            "credentials": [],
            "connections": [],
            "settings": {}
        }"#;
        let data: AppData = serde_json::from_str(json).unwrap();
        assert_eq!(data.schema_version, 0);
    }

    #[test]
    fn test_migrate_to_current_stamps_version_and_clears_legacy() {
        // Simulate a v0 file with a LegacyTunnel — the most realistic
        // worst case for an upgrade in the wild.
        let mut data = AppData {
            schema_version: 0,
            credentials: Vec::new(),
            connections: vec![Connection {
                id: "c1".into(),
                name: "old".into(),
                host: "internal.example".into(),
                port: 22,
                credential_id: None,
                kind: ConnectionKind::LegacyTunnel {
                    gateway_host: "gw.example".into(),
                    gateway_port: 22,
                    gateway_credential_id: Some("gw-cred".into()),
                    destination_host: "internal.example".into(),
                    destination_port: 22,
                },
                ..blank_connection()
            }],
            settings: AppSettings::default(),
            scripts: Vec::new(),
            snippets: Vec::new(),
        };

        data.migrate_to_current();

        assert_eq!(data.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(matches!(
            data.connections[0].kind,
            ConnectionKind::JumpShell { .. }
        ));
    }

    #[test]
    fn test_migrate_to_current_is_idempotent() {
        let mut data = AppData::default();
        data.migrate_to_current();
        assert_eq!(data.schema_version, CURRENT_SCHEMA_VERSION);
        // Run again — must not regress or panic.
        data.migrate_to_current();
        assert_eq!(data.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn test_app_data_roundtrip_preserves_schema_version() {
        let data = AppData::default();
        let json = serde_json::to_string(&data).unwrap();
        assert!(json.contains(&format!(r#""schema_version":{}"#, CURRENT_SCHEMA_VERSION)));
        let back: AppData = serde_json::from_str(&json).unwrap();
        assert_eq!(back.schema_version, CURRENT_SCHEMA_VERSION);
    }

    // Roadmap foundation: every new field has a default, so a data.json
    // from before it existed loads unchanged. -----------------------------

    /// A `data.json` as the build before the foundation wrote it.
    const PRE_FOUNDATION_DATA: &str = r#"{
        "schema_version": 1,
        "credentials": [
            {"id": "c", "name": "root", "username": "root", "type": "password", "password": ""}
        ],
        "connections": [
            {"id": "x", "name": "web", "host": "h", "port": 22, "credential_id": "c", "type": "direct"},
            {"id": "y", "name": "db", "host": "db", "port": 5432, "type": "port_forward",
             "gateway_host": "gw", "gateway_port": 22, "gateway_credential_id": "c",
             "local_port": 15432, "destination_host": "db", "destination_port": 5432}
        ],
        "settings": {"font_size": 14, "font_family": "JetBrains Mono", "color_scheme": "blue", "theme": "dark"},
        "scripts": []
    }"#;

    /// A `data.json` whose folders and layouts the current rules refuse.
    const OUT_OF_RULES_DATA: &str = r#"{
        "schema_version": 1,
        "credentials": [],
        "connections": [
            {"id": "a", "name": "dots", "host": "h", "port": 22, "type": "direct", "folder": "prod/../eu"},
            {"id": "b", "name": "ctrl", "host": "h", "port": 22, "type": "direct", "folder": "pr\u0007od\n"},
            {"id": "c", "name": "blank", "host": "h", "port": 22, "type": "direct", "folder": " // "},
            {"id": "d", "name": "slashes", "host": "h", "port": 22, "type": "direct", "folder": "/prod\\eu/"},
            {"id": "e", "name": "fine", "host": "h", "port": 22, "type": "direct", "folder": "prod/eu"},
            {"id": "f", "name": "fwd", "host": "h", "port": 22, "type": "dynamic_forward", "folder": "..",
             "gateway_host": "gw", "gateway_port": 22, "gateway_credential_id": "", "local_port": 1080}
        ],
        "settings": {
            "font_size": 14, "font_family": "JetBrains Mono", "color_scheme": "blue", "theme": "dark",
            "connection_layout": "matrix", "credential_layout": "folders", "tunnel_layout": "folders",
            "snippet_layout": "folders"
        },
        "scripts": []
    }"#;

    #[test]
    fn test_stored_values_the_rules_refuse_still_load() {
        let mut data: AppData = serde_json::from_str(OUT_OF_RULES_DATA).unwrap();
        assert!(data.migrate_to_current());
        let folders: Vec<Option<&str>> = data
            .connections
            .iter()
            .map(|c| c.folder.as_deref())
            .collect();
        assert_eq!(
            folders,
            vec![
                Some("prod/eu"),
                Some("prod"),
                None,
                Some("prod/eu"),
                Some("prod/eu"),
                None
            ]
        );
        assert_eq!(data.settings.connection_layout, "list");
        assert_eq!(data.settings.credential_layout, "list");
        assert_eq!(data.settings.tunnel_layout, "list");
        assert_eq!(data.settings.snippet_layout, "list");
        assert_eq!(data.settings.item_size, "normal");
        assert!(data.settings.show_addresses);
        // Now inside the rules, so a second pass has nothing to repair.
        assert!(!data.migrate_to_current());
    }

    #[test]
    fn a_stored_theme_open_mode_or_font_size_out_of_range_is_reset_on_load() {
        let mut settings = AppSettings {
            theme: "solarized".to_string(),
            default_open_mode: "window".to_string(),
            font_size: 99,
            ..AppSettings::default()
        };
        assert!(settings.reset_unknown_choices());
        assert_eq!(
            (
                settings.theme.as_str(),
                settings.default_open_mode.as_str(),
                settings.font_size
            ),
            ("dark", "tab", 14)
        );
        assert!(!settings.reset_unknown_choices());
    }

    #[test]
    fn a_stored_files_sort_the_app_has_not_is_reset_on_load() {
        let mut settings = AppSettings {
            files_sort: "type".to_string(),
            ..AppSettings::default()
        };
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.files_sort, "name");
        // An older data.json has none of the Files keys: hidden files stay shown.
        let old: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(old.files_show_hidden);
        assert_eq!(old.files_sort, "name");
        assert!(!old.files_sort_descending);
        assert!(old.files_show_size);
    }

    #[test]
    fn highlight_rules_the_form_cannot_make_are_refused_and_dropped_on_load() {
        let rule = |word: &str, color: &str| HighlightRule {
            word: word.to_string(),
            color: color.to_string(),
        };
        let with = |rules: Vec<HighlightRule>| AppSettings {
            highlight_rules: rules,
            ..AppSettings::default()
        };
        // An older data.json gets the defaults, which the check accepts; a
        // list the user emptied stays empty.
        let old: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.highlight_rules, default_highlight_rules());
        assert!(old.highlight_rules.iter().any(|r| r.word == "error"));
        assert!(old.highlight_timestamps);
        assert_eq!(old.check_highlight_rules(), Ok(()));
        let emptied: AppSettings = serde_json::from_str(r#"{"highlight_rules":[]}"#).unwrap();
        assert!(emptied.highlight_rules.is_empty());

        let good = with(vec![
            rule("error", "red"),
            rule("permission denied", "yellow"),
        ]);
        assert_eq!(good.check_highlight_rules(), Ok(()));
        let long = "x".repeat(HIGHLIGHT_WORD_MAX + 1);
        let many: Vec<HighlightRule> = (0..=HIGHLIGHT_RULES_MAX)
            .map(|i| rule(&format!("w{i}"), "red"))
            .collect();
        let kept = rule("ok", "green");
        for bad in [
            rule("", "red"),
            rule(" error", "red"),
            rule(&long, "red"),
            rule("a\u{7}b", "red"),
            rule("error", "orange"),
            rule("OK", "blue"),
        ] {
            let mut settings = with(vec![kept.clone(), bad]);
            assert!(
                settings.check_highlight_rules().is_err(),
                "{:?}",
                settings.highlight_rules
            );
            // Only the bad rule goes; the first of a repeated word stays.
            assert!(settings.reset_unknown_choices());
            assert_eq!(settings.highlight_rules, std::slice::from_ref(&kept));
        }
        let mut settings = with(many.clone());
        assert!(settings.check_highlight_rules().is_err());
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.highlight_rules, many[..HIGHLIGHT_RULES_MAX]);
        assert!(!settings.reset_unknown_choices());
    }

    #[test]
    fn test_the_folders_layout_survives_a_load_on_the_connection_list_only() {
        let mut settings = AppSettings {
            connection_layout: "folders".to_string(),
            ..AppSettings::default()
        };
        assert!(!settings.reset_unknown_choices());
        assert_eq!(settings.connection_layout, "folders");
        settings.credential_layout = "folders".to_string();
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.connection_layout, "folders");
        assert_eq!(settings.credential_layout, "list");
    }

    #[test]
    fn a_terminal_look_there_is_not_is_refused_and_goes_back_to_the_apps_on_load() {
        use crate::commands::settings::check_settings;
        let good = AppSettings {
            terminal_font_family: Some("Hack".into()),
            terminal_font_size: Some(18),
            terminal_color_scheme: Some("dracula".into()),
            ..AppSettings::default()
        };
        assert!(check_settings(&good).is_ok());
        assert!(!good.clone().reset_unknown_choices());
        for bad in [
            AppSettings {
                terminal_font_family: Some("x".repeat(129)),
                ..AppSettings::default()
            },
            AppSettings {
                terminal_font_size: Some(7),
                ..AppSettings::default()
            },
            AppSettings {
                terminal_color_scheme: Some("teal".into()),
                ..AppSettings::default()
            },
        ] {
            assert!(check_settings(&bad).is_err());
            let mut loaded = bad;
            assert!(loaded.reset_unknown_choices());
            assert!(check_settings(&loaded).is_ok());
            assert_eq!(loaded.terminal_font_family, None);
            assert_eq!(loaded.terminal_font_size, None);
            assert_eq!(loaded.terminal_color_scheme, None);
        }
    }

    #[test]
    fn a_finished_command_color_there_is_not_is_refused_and_goes_back_on_load() {
        let mut settings = AppSettings {
            command_done_color: "mauve".to_string(),
            ..AppSettings::default()
        };
        assert!(settings.check_layouts().is_err());
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.command_done_color, "green");
        assert!(settings.check_layouts().is_ok());
    }

    #[test]
    fn an_item_size_there_is_not_is_refused_and_goes_back_to_normal_on_load() {
        let mut settings = AppSettings {
            item_size: "huge".to_string(),
            ..AppSettings::default()
        };
        assert!(settings.check_layouts().is_err());
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.item_size, "normal");
        for size in ITEM_SIZES {
            settings.item_size = size.to_string();
            assert!(settings.check_layouts().is_ok());
            assert!(!settings.reset_unknown_choices());
        }
    }

    #[test]
    fn the_tag_groups_layout_that_became_a_filter_loads_as_the_list() {
        let mut settings: AppSettings = serde_json::from_str(
            r#"{"font_size":14,"font_family":"JetBrains Mono","color_scheme":"blue","theme":"dark",
                "connection_layout":"tags","credential_layout":"tile","tunnel_layout":"tags"}"#,
        )
        .unwrap();
        assert!(settings.reset_unknown_choices());
        assert_eq!(settings.connection_layout, "list");
        assert_eq!(settings.credential_layout, "tile");
        assert_eq!(settings.tunnel_layout, "list");
        assert!(settings.check_layouts().is_ok());
    }

    #[test]
    fn test_pre_foundation_data_loads_with_defaults() {
        let data: AppData = serde_json::from_str(PRE_FOUNDATION_DATA).unwrap();
        let web = &data.connections[0];
        assert!(!web.agent_forwarding);
        assert_eq!(web.keepalive_interval, None);
        assert_eq!(web.auto_reconnect, None);
        assert_eq!(web.log_session, None);
        assert_eq!(web.font_family, None);
        assert_eq!(web.font_size, None);
        assert_eq!(web.color_scheme, None);
        assert_eq!(web.folder, None);
        assert!(data.connections[1].kind.is_forward());

        let s = &data.settings;
        assert_eq!(s.keepalive_interval, 30);
        assert!(s.auto_reconnect);
        assert!(s.share_logins);
        assert_eq!(s.reconnect_max_attempts, 5);
        assert!(!s.session_log_enabled);
        assert_eq!(s.session_log_dir, None);
        assert!(data.snippets.is_empty());
    }

    #[test]
    fn a_file_from_before_the_sidebar_could_be_ordered_loads_with_the_default_order() {
        let data: AppData = serde_json::from_str(PRE_FOUNDATION_DATA).unwrap();
        assert!(data.settings.sidebar_top.is_empty());
        assert!(data.settings.sidebar_bottom.is_empty());
        // A file from before the update check has it on, like a new install.
        assert!(data.settings.update_check);
        assert!(data.settings.sidebar_hidden.is_empty());
    }

    #[test]
    fn hidden_sidebar_views_are_checked_like_the_order_and_reset_with_it() {
        let mut good = AppSettings {
            sidebar_hidden: vec!["logs".to_string(), "git_sync".to_string()],
            ..AppSettings::default()
        };
        assert!(!good.reset_bad_sidebar_order());
        assert_eq!(good.sidebar_hidden, ["logs", "git_sync"]);

        let mut bad = AppSettings {
            sidebar_top: vec!["logs".to_string()],
            sidebar_hidden: vec!["Not A View".to_string()],
            ..AppSettings::default()
        };
        assert!(bad.check_sidebar_order().is_err());
        assert!(bad.reset_bad_sidebar_order());
        assert!(bad.sidebar_top.is_empty());
        assert!(bad.sidebar_hidden.is_empty());
    }

    #[test]
    fn a_hand_edited_sidebar_order_goes_back_to_the_default_and_a_good_one_stays() {
        let mut good = AppSettings {
            sidebar_top: vec!["logs".to_string()],
            sidebar_bottom: vec!["git_sync".to_string(), "from_a_newer_build".to_string()],
            ..AppSettings::default()
        };
        assert!(!good.reset_bad_sidebar_order());
        assert_eq!(good.sidebar_top, ["logs"]);
        assert_eq!(good.sidebar_bottom, ["git_sync", "from_a_newer_build"]);

        let mut bad = AppSettings {
            sidebar_top: vec!["logs".to_string()],
            sidebar_bottom: vec!["not a view".to_string()],
            ..AppSettings::default()
        };
        assert!(bad.reset_bad_sidebar_order());
        assert!(bad.sidebar_top.is_empty());
        assert!(bad.sidebar_bottom.is_empty());
    }

    #[test]
    fn test_pre_foundation_data_roundtrips_without_new_optional_fields() {
        // Unset Option/Vec fields are omitted on write, so an untouched
        // file gains only the new required settings keys.
        let data: AppData = serde_json::from_str(PRE_FOUNDATION_DATA).unwrap();
        let json = serde_json::to_string(&data).unwrap();
        for absent in [
            "keepalive_interval\":null",
            "folder",
            "font_size\":null",
            "snippets",
            "session_log_dir",
        ] {
            assert!(!json.contains(absent), "{absent} should be omitted: {json}");
        }
        assert!(json.contains(r#""agent_forwarding":false"#));
        assert!(json.contains(r#""keepalive_interval":30"#));
        assert!(json.contains(r#""reconnect_max_attempts":5"#));
    }

    #[test]
    fn test_connection_new_fields_roundtrip() {
        let mut c = Connection::new("prod".into(), "h".into(), 22, None, ConnectionKind::Direct);
        c.agent_forwarding = true;
        c.keepalive_interval = Some(15);
        c.auto_reconnect = Some(false);
        c.log_session = Some(true);
        c.font_family = Some("Fira Code".into());
        c.font_size = Some(16);
        c.color_scheme = Some("teal".into());
        c.folder = Some("prod/eu".into());
        let json = serde_json::to_string(&c).unwrap();
        assert!(json.contains(r#""folder":"prod/eu""#));
        let back: Connection = serde_json::from_str(&json).unwrap();
        assert!(back.agent_forwarding);
        assert_eq!(back.keepalive_interval, Some(15));
        assert_eq!(back.auto_reconnect, Some(false));
        assert_eq!(back.log_session, Some(true));
        assert_eq!(back.font_family.as_deref(), Some("Fira Code"));
        assert_eq!(back.font_size, Some(16));
        assert_eq!(back.color_scheme.as_deref(), Some("teal"));
        assert_eq!(back.folder.as_deref(), Some("prod/eu"));
    }

    #[test]
    fn test_serde_remote_and_dynamic_forward_roundtrip() {
        let remote = ConnectionKind::RemoteForward {
            gateway_host: "gw".into(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred".into(),
            remote_port: 8080,
            destination_host: "127.0.0.1".into(),
            destination_port: 3000,
        };
        let json = serde_json::to_string(&remote).unwrap();
        assert!(json.contains(r#""type":"remote_forward""#));
        assert!(json.contains(r#""remote_port":8080"#));
        assert_eq!(
            serde_json::from_str::<ConnectionKind>(&json).unwrap(),
            remote
        );

        let dynamic = ConnectionKind::DynamicForward {
            gateway_host: "gw".into(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred".into(),
            bind_address: None,
            local_port: 1080,
        };
        let json = serde_json::to_string(&dynamic).unwrap();
        assert!(json.contains(r#""type":"dynamic_forward""#));
        assert_eq!(
            serde_json::from_str::<ConnectionKind>(&json).unwrap(),
            dynamic
        );

        for kind in [&remote, &dynamic] {
            assert!(kind.is_forward());
            assert_eq!(kind.gateway_credential_id(), Some("gw-cred"));
        }
        assert!(!ConnectionKind::Direct.is_forward());
    }

    #[test]
    fn test_dangling_gateway_credential_is_cleared_on_new_forward_kinds() {
        let mut data = AppData::default();
        data.connections.push(Connection::new(
            "socks".into(),
            "gw".into(),
            22,
            None,
            ConnectionKind::DynamicForward {
                gateway_host: "gw".into(),
                gateway_port: 22,
                gateway_credential_id: "deleted".into(),
                bind_address: None,
                local_port: 1080,
            },
        ));
        assert!(data.drop_dangling_credential_refs());
        assert_eq!(data.connections[0].kind.gateway_credential_id(), Some(""));
    }

    #[test]
    fn test_agent_credential_kind_roundtrip() {
        let kind = CredentialKind::any_agent_key();
        let json = serde_json::to_string(&kind).unwrap();
        assert_eq!(json, r#"{"type":"agent"}"#);
        assert_eq!(serde_json::from_str::<CredentialKind>(&json).unwrap(), kind);
        let cred: Credential =
            serde_json::from_str(r#"{"id":"a","name":"n","username":"u","type":"agent"}"#).unwrap();
        assert_eq!(cred.kind, CredentialKind::any_agent_key());

        let pinned = CredentialKind::Agent {
            key_fingerprint: Some("SHA256:abc".to_string()),
            key_comment: Some("laptop".to_string()),
        };
        let json = serde_json::to_string(&pinned).unwrap();
        assert_eq!(
            json,
            r#"{"type":"agent","key_fingerprint":"SHA256:abc","key_comment":"laptop"}"#
        );
        assert_eq!(
            serde_json::from_str::<CredentialKind>(&json).unwrap(),
            pinned
        );
    }

    #[test]
    fn test_snippet_roundtrip_and_default_tags() {
        let s = Snippet {
            id: "s1".into(),
            name: "restart".into(),
            command: "sudo systemctl restart app".into(),
            tags: vec!["ops".into()],
        };
        let json = serde_json::to_string(&s).unwrap();
        assert_eq!(serde_json::from_str::<Snippet>(&json).unwrap(), s);
        let bare: Snippet =
            serde_json::from_str(r#"{"id":"s2","name":"ls","command":"ls -la"}"#).unwrap();
        assert!(bare.tags.is_empty());
        assert!(!serde_json::to_string(&bare).unwrap().contains("tags"));
    }

    #[test]
    fn tag_colors_keep_one_colour_per_tag_and_drop_blanks() {
        let mut settings = AppSettings::default();
        let entry = |tag: &str, color: &str| TagColor {
            tag: tag.into(),
            color: color.into(),
        };
        settings.tag_colors = vec![
            entry("prod", "red"),
            entry("PROD", "blue"),
            entry(" ", "green"),
            entry("db", ""),
            entry("api", "purple"),
            entry(" web", "teal"),
            entry("web", "teal"),
        ];
        settings.reset_unknown_choices();
        assert_eq!(
            settings.tag_colors,
            vec![entry("prod", "red"), entry("web", "teal")]
        );
        // Not written at all while empty, read back as empty when absent.
        let json = serde_json::to_string(&AppSettings::default()).unwrap();
        assert!(!json.contains("tag_colors"), "{json}");
    }
}
