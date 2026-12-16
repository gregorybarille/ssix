use crate::commands::blocking;
use crate::commands::settings::validate_keepalive_interval;
use crate::error::CommandError;
use crate::models::{AppData, Connection, ConnectionKind, Credential, CredentialKind, EnvVar};
use crate::storage::{load_data, with_data_mut};
use serde::Deserialize;
use uuid::Uuid;

/// Shared field set between AddConnectionInput and
/// UpdateConnectionInput. Previously these two structs duplicated 9
/// fields verbatim — adding a new connection attribute required editing
/// both sites and the test suite couldn't catch a drift if only one was
/// updated. `#[serde(flatten)]` keeps the wire format identical.
#[derive(Debug, Deserialize)]
pub struct ConnectionFields {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub credential_id: Option<String>,
    #[serde(flatten)]
    pub kind: ConnectionKind,
    #[serde(default)]
    pub verbosity: u8,
    #[serde(default)]
    pub extra_args: Option<String>,
    #[serde(default)]
    pub proxy_command: Option<String>,
    #[serde(default)]
    pub login_command: Option<String>,
    #[serde(default)]
    pub remote_path: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(flatten)]
    pub advanced: ConnectionAdvanced,
}

/// The per-connection options the roadmap streams fill in (auth,
/// resilience, terminal, folders). Flattened into `ConnectionFields` so the
/// wire format stays flat, and copied onto the connection as one unit so a
/// stream adding a field edits this struct and `apply_to` only.
#[derive(Debug, Default, Deserialize)]
pub struct ConnectionAdvanced {
    #[serde(default)]
    pub agent_forwarding: bool,
    #[serde(default)]
    pub keepalive_interval: Option<u16>,
    #[serde(default)]
    pub auto_reconnect: Option<bool>,
    #[serde(default)]
    pub log_session: Option<bool>,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub font_size: Option<u8>,
    #[serde(default)]
    pub color_scheme: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub host_key_alias: Option<String>,
    #[serde(default)]
    pub env: Vec<EnvVar>,
    /// A direct connection with no credential, which asks for a user name and
    /// password when a terminal opens it.
    #[serde(default)]
    pub ask_login: bool,
}

/// The terminal palettes a connection, or the settings, can pick, as the ids of
/// `TERMINAL_PALETTES` in `src/lib/terminalTheme.ts`. A test of those
/// (`src/test/terminalTheme.test.ts`) fails when the two lists differ.
const TERMINAL_COLOR_SCHEMES: &[&str] = &[
    "tokyo-night",
    "tokyo-night-day",
    "dracula",
    "nord",
    "solarized-dark",
    "solarized-light",
    "gruvbox-dark",
    "one-dark",
];

/// A save is refused; a connection already stored with an unknown scheme still
/// loads and connects, and its terminal uses the app's colours.
pub(crate) fn validate_color_scheme(scheme: Option<&str>) -> Result<(), String> {
    validate_option_text("Color scheme", scheme, 64)?;
    match scheme.map(str::trim).filter(|s| !s.is_empty()) {
        Some(scheme) if !TERMINAL_COLOR_SCHEMES.contains(&scheme) => Err(format!(
            "Unknown color scheme \"{scheme}\": pick one from the list"
        )),
        _ => Ok(()),
    }
}

pub(crate) fn validate_font_size(size: Option<u8>) -> Result<(), String> {
    match size {
        Some(size) if !crate::models::FONT_SIZES.contains(&size) => {
            Err("Font size must be between 8 and 32".to_string())
        }
        _ => Ok(()),
    }
}

pub(crate) fn validate_font_family(family: Option<&str>) -> Result<(), String> {
    validate_option_text("Font family", family, 128)
}

impl ConnectionAdvanced {
    /// Refuse an option a later session could not use, when it is saved
    /// rather than when something first reads it. Blank text is fine: it is
    /// stored as unset.
    fn validate(&self) -> Result<(), String> {
        if let Some(seconds) = self.keepalive_interval {
            validate_keepalive_interval(seconds)?;
        }
        validate_font_size(self.font_size)?;
        validate_font_family(self.font_family.as_deref())?;
        validate_color_scheme(self.color_scheme.as_deref())?;
        // A name in known_hosts, so what a host may be; blank is no alias.
        if let Some(alias) = self.host_key_alias.as_deref().map(str::trim) {
            if !alias.is_empty() {
                check_host("Host key alias", alias)?;
            }
        }
        crate::ssh::env::validate(&self.env)?;
        crate::folder_path::parse(self.folder.as_deref().unwrap_or_default()).map(|_| ())
    }

    /// Store the options on `connection`; blank text is stored as unset and
    /// a folder path in the form `folder_path::parse` gives it (`validate`
    /// has already refused a path it cannot read).
    fn apply_to(self, connection: &mut Connection) {
        connection.agent_forwarding = self.agent_forwarding;
        connection.keepalive_interval = self.keepalive_interval;
        connection.auto_reconnect = self.auto_reconnect;
        connection.log_session = self.log_session;
        connection.font_family = normalize_optional_text(self.font_family);
        connection.font_size = self.font_size;
        connection.color_scheme = normalize_optional_text(self.color_scheme);
        connection.host_key_alias = normalize_optional_text(self.host_key_alias);
        connection.env = self.env;
        // Only where it means something: a direct connection with no credential.
        connection.ask_login = self.ask_login
            && matches!(connection.kind, ConnectionKind::Direct)
            && connection.credential_id.is_none();
        connection.folder = self
            .folder
            .as_deref()
            .and_then(|path| crate::folder_path::parse(path).ok().flatten());
    }
}

#[derive(Debug, Deserialize)]
pub struct AddConnectionInput {
    #[serde(flatten)]
    pub fields: ConnectionFields,
}

#[derive(Debug, Deserialize)]
pub struct UpdateConnectionInput {
    pub id: String,
    #[serde(flatten)]
    pub fields: ConnectionFields,
}

/// A clone is the clone form's whole connection, saved as a new one. `id`
/// names the original, which must still exist.
pub type CloneConnectionInput = UpdateConnectionInput;

#[tauri::command]
pub async fn get_connections() -> Result<Vec<Connection>, CommandError> {
    // Off the main thread: it waits for the data lock, which a save holds through fsync.
    blocking(get_connections_sync).await
}

fn get_connections_sync() -> Result<Vec<Connection>, String> {
    let data = load_data()?;
    Ok(data.connections)
}

pub(crate) use crate::commands::MAX_NAME_CHARS;

/// Validate user-provided connection fields BEFORE we mutate
/// state. Without this, the frontend was the only line of defence — a
/// hand-crafted IPC call (or a future programmatic caller) could persist
/// blank names, blank hosts, or port 0, then silently fail at SSH-connect
/// time with a confusing error.
fn validate_connection_fields(name: &str, host: &str, port: u16) -> Result<(), String> {
    crate::commands::check_name("Connection", name)?;
    check_host("Host", host)?;
    if port == 0 {
        return Err("Port must be between 1 and 65535".to_string());
    }
    Ok(())
}

fn validate_option_text(label: &str, value: Option<&str>, max: usize) -> Result<(), String> {
    let Some(value) = value else { return Ok(()) };
    if value.chars().count() > max || value.chars().any(char::is_control) {
        return Err(format!(
            "{label} must be {max} characters or fewer, with no control characters"
        ));
    }
    Ok(())
}

/// The most tags a connection holds, and the longest tag, in characters.
const MAX_TAGS: usize = 64;
const MAX_TAG_CHARS: usize = 64;

/// Limits on the free-text fields with no other rule, mirrored by
/// `connectionTextErrors` in `src/lib/connectionLimits.ts`.
fn validate_look_and_args(f: &ConnectionFields) -> Result<(), String> {
    validate_option_text("Color", f.color.as_deref(), 32)?;
    validate_option_text("Additional SSH arguments", f.extra_args.as_deref(), 1024)?;
    let tags = normalize_tags(f.tags.clone());
    if tags.len() > MAX_TAGS {
        return Err(format!("A connection can have at most {MAX_TAGS} tags"));
    }
    for tag in &tags {
        validate_option_text("A tag", Some(tag), MAX_TAG_CHARS)?;
    }
    Ok(())
}

/// A host as OpenSSH takes it (`ssh_config::valid_host`), which also keeps it
/// from reading as an option to a proxy command, and without a leading `#`,
/// which known_hosts would read as a comment. The connection form makes the
/// same check (`hostError` in `src/lib/host.ts`).
pub(crate) fn check_host(label: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("{label} is required"));
    }
    if !crate::ssh_config::valid_host(value) || value.starts_with('#') {
        return Err(format!(
            "{label} must be at most 255 characters, without spaces, commas, quotes \
             or shell characters, and not start with - or #"
        ));
    }
    Ok(())
}

/// The hosts and ports a kind adds to the top-level ones, which
/// `validate_connection_fields` already checks.
fn validate_connection_kind(kind: &ConnectionKind) -> Result<(), String> {
    let host = check_host;
    fn port(label: &str, value: u16) -> Result<(), String> {
        if value == 0 {
            return Err(format!("{label} must be between 1 and 65535"));
        }
        Ok(())
    }
    match kind {
        ConnectionKind::Direct | ConnectionKind::LegacyTunnel { .. } => Ok(()),
        ConnectionKind::PortForward {
            gateway_host,
            gateway_port,
            bind_address,
            local_port,
            destination_host,
            destination_port,
            ..
        } => {
            host("SSH server host", gateway_host)?;
            port("SSH server port", *gateway_port)?;
            crate::forwards::listen_addr(bind_address.as_deref(), *local_port)?;
            port("Local port", *local_port)?;
            host("Remote host", destination_host)?;
            port("Remote port", *destination_port)
        }
        ConnectionKind::JumpShell {
            gateway_host,
            gateway_port,
            destination_host,
            destination_port,
            ..
        } => {
            host("Jump host", gateway_host)?;
            port("Jump host port", *gateway_port)?;
            host("Target host", destination_host)?;
            port("Target port", *destination_port)
        }
        ConnectionKind::RemoteForward {
            gateway_host,
            gateway_port,
            remote_port,
            destination_host,
            destination_port,
            ..
        } => {
            host("SSH server host", gateway_host)?;
            port("SSH server port", *gateway_port)?;
            port("Remote port", *remote_port)?;
            host("Local target host", destination_host)?;
            port("Local target port", *destination_port)
        }
        ConnectionKind::DynamicForward {
            gateway_host,
            gateway_port,
            bind_address,
            local_port,
            ..
        } => {
            host("SSH server host", gateway_host)?;
            port("SSH server port", *gateway_port)?;
            crate::forwards::listen_addr(bind_address.as_deref(), *local_port)?;
            port("Local port", *local_port)
        }
    }
}

/// Every kind that opens a shell needs a credential for it, and each
/// credential a connection names must exist. Otherwise the connection
/// saves fine and only fails once the user tries to connect.
/// `delete_credential` refuses a credential in use and loading clears old
/// dangling references, so a missing id here means the credential was
/// deleted while a form that had picked it was still open.
fn validate_connection_credentials(
    credentials: &[Credential],
    credential_id: Option<&str>,
    kind: &ConnectionKind,
) -> Result<(), String> {
    // `label` starts mid-sentence; the "is required" message capitalizes it.
    let check = |label: &str, id: Option<&str>| match id.filter(|id| !id.is_empty()) {
        None => {
            let mut chars = label.chars();
            let first = chars.next().map(|c| c.to_uppercase().collect::<String>());
            Err(format!(
                "{}{} is required",
                first.unwrap_or_default(),
                chars.as_str()
            ))
        }
        Some(id) if !credentials.iter().any(|c| c.id == id) => {
            Err(format!("The selected {label} no longer exists"))
        }
        Some(_) => Ok(()),
    };
    match kind {
        ConnectionKind::Direct => check("credential", credential_id),
        ConnectionKind::JumpShell {
            gateway_credential_id,
            ..
        } => {
            check("jump host credential", Some(gateway_credential_id))?;
            check("target credential", credential_id)
        }
        // Every forward kind only authenticates to its SSH server.
        ConnectionKind::PortForward {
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
        } => check("SSH server credential", Some(gateway_credential_id)),
        // Old files are migrated to JumpShell on load; the variant still
        // deserializes, so a request carrying it must not be stored.
        ConnectionKind::LegacyTunnel { .. } => {
            Err("Legacy tunnel connections can no longer be saved".to_string())
        }
    }
}

#[tauri::command]
pub async fn add_connection(input: AddConnectionInput) -> Result<Connection, CommandError> {
    blocking(move || add_connection_sync(input)).await
}

/// Several new connections in one save, as the bulk create panel makes them:
/// each checked as one saved from its form, and if one is refused nothing is
/// saved and the error names it (by its row, from 1).
#[tauri::command]
pub async fn add_connections(
    inputs: Vec<AddConnectionInput>,
) -> Result<Vec<Connection>, CommandError> {
    blocking(move || add_connections_sync(inputs)).await
}

/// More than a table typed or pasted by hand; a larger one was not made by the app.
const MAX_BULK_CONNECTIONS: usize = 1000;

fn add_connections_sync(inputs: Vec<AddConnectionInput>) -> Result<Vec<Connection>, String> {
    if inputs.is_empty() {
        return Err("No connection to create".to_string());
    }
    if inputs.len() > MAX_BULK_CONNECTIONS {
        return Err(format!(
            "At most {MAX_BULK_CONNECTIONS} connections at a time"
        ));
    }
    with_data_mut(|data| {
        let mut added = Vec::new();
        for (row, input) in inputs.into_iter().enumerate() {
            let mut f = input.fields;
            check_connection(data, &mut f, None).map_err(|e| format!("Row {}: {e}", row + 1))?;
            added.push(insert_new_connection(data, f));
        }
        Ok(added)
    })
}

fn add_connection_sync(input: AddConnectionInput) -> Result<Connection, String> {
    let mut f = input.fields;
    with_data_mut(|data| {
        check_connection(data, &mut f, None)?;
        Ok(insert_new_connection(data, f))
    })
}

/// Every check a saved connection must pass, shared by add, clone and
/// update. Trims the name first, so " web" is stored as, and clashes with,
/// "web". `editing` is the id of the connection being updated, whose own
/// name is not a clash.
pub(crate) fn check_connection(
    data: &AppData,
    f: &mut ConnectionFields,
    editing: Option<&str>,
) -> Result<(), String> {
    check_own_fields(data, f, editing)?;
    // Asked for when it opens: nothing to check, and no credential kept.
    let blank = f.credential_id.as_deref().is_none_or(str::is_empty);
    if f.advanced.ask_login && matches!(f.kind, ConnectionKind::Direct) && blank {
        f.credential_id = None;
        return Ok(());
    }
    validate_connection_credentials(&data.credentials, f.credential_id.as_deref(), &f.kind)
}

/// `check_connection` without the credentials it names.
fn check_own_fields(
    data: &AppData,
    f: &mut ConnectionFields,
    editing: Option<&str>,
) -> Result<(), String> {
    f.name = f.name.trim().to_string();
    // A stray space in a host saves fine and then never resolves.
    f.host = f.host.trim().to_string();
    match &mut f.kind {
        ConnectionKind::Direct => {}
        ConnectionKind::DynamicForward { gateway_host, .. } => {
            *gateway_host = gateway_host.trim().to_string();
        }
        ConnectionKind::PortForward {
            gateway_host,
            destination_host,
            ..
        }
        | ConnectionKind::JumpShell {
            gateway_host,
            destination_host,
            ..
        }
        | ConnectionKind::RemoteForward {
            gateway_host,
            destination_host,
            ..
        }
        | ConnectionKind::LegacyTunnel {
            gateway_host,
            destination_host,
            ..
        } => {
            *gateway_host = gateway_host.trim().to_string();
            *destination_host = destination_host.trim().to_string();
        }
    }
    validate_connection_fields(&f.name, &f.host, f.port)?;
    validate_connection_kind(&f.kind)?;
    f.advanced.validate()?;
    validate_look_and_args(f)?;
    f.proxy_command = normalize_optional_text(f.proxy_command.take());
    if let Some(command) = &f.proxy_command {
        crate::ssh::proxy::validate(command)?;
    }
    if data
        .connections
        .iter()
        .any(|c| c.name.trim() == f.name && Some(c.id.as_str()) != editing)
    {
        return Err(format!("A connection named '{}' already exists", f.name));
    }
    Ok(())
}

/// `connection`, already in `data`, as its form would save it. One that has lost
/// its credential passes, as it does when `data.json` is loaded: it asks for
/// another when it is used.
pub(crate) fn checked_import(
    data: &AppData,
    connection: &Connection,
) -> Result<Connection, String> {
    let fields = serde_json::to_value(connection).and_then(serde_json::from_value);
    let mut fields: ConnectionFields = fields.map_err(|e| e.to_string())?;
    check_own_fields(data, &mut fields, Some(&connection.id))?;
    let mut checked = connection.clone();
    apply_fields(fields, &mut checked);
    Ok(checked)
}

/// Store `f`, already checked, as a new connection: shared by add and
/// clone, so a clone gets exactly the normalization a new connection gets.
pub(crate) fn insert_new_connection(data: &mut AppData, f: ConnectionFields) -> Connection {
    let mut connection = Connection::new(
        String::new(),
        String::new(),
        0,
        None,
        ConnectionKind::Direct,
    );
    apply_fields(f, &mut connection);
    data.connections.push(connection.clone());
    connection
}

/// Copy checked fields onto `c`, the same way for a new connection and an
/// updated one. Leaves the id alone; the folder comes with `advanced`.
fn apply_fields(f: ConnectionFields, c: &mut Connection) {
    c.name = f.name;
    c.host = f.host;
    c.port = f.port;
    c.credential_id = f.credential_id;
    c.kind = f.kind;
    c.verbosity = f.verbosity;
    c.extra_args = f.extra_args;
    c.proxy_command = f.proxy_command;
    c.login_command = normalize_optional_text(f.login_command);
    c.remote_path = normalize_remote_path(f.remote_path);
    c.tags = normalize_tags(f.tags);
    c.color = f.color;
    f.advanced.apply_to(c);
}

#[tauri::command]
pub async fn update_connection(input: UpdateConnectionInput) -> Result<Connection, CommandError> {
    blocking(move || update_connection_sync(input)).await
}

fn update_connection_sync(input: UpdateConnectionInput) -> Result<Connection, String> {
    let (updated, orphaned_private) = with_data_mut(|data| apply_update(data, input))?;
    // Secrets go only once the save succeeded: deleting them inside the
    // transaction would leave a failed save pointing at a credential with
    // no password, hidden from the user.
    for old_id in &orphaned_private {
        crate::storage::keychain::delete_all_for_credential(old_id);
    }
    Ok(updated)
}

/// The edit itself, on the loaded data. Never touches the keychain: a
/// private credential the edit leaves unused is removed from `data` and its
/// id returned, for the caller to delete its secrets after the save.
pub(crate) fn apply_update(
    data: &mut AppData,
    input: UpdateConnectionInput,
) -> Result<(Connection, Vec<String>), String> {
    let id = input.id;
    let mut f = input.fields;
    check_connection(data, &mut f, Some(&id))?;
    let idx = data
        .connections
        .iter()
        .position(|c| c.id == id)
        .ok_or_else(|| "Connection not found".to_string())?;

    // Every credential the connection used, the jump host's included: one
    // left private and unused is deleted so it does not become an invisible
    // orphan.
    let old_ids: Vec<String> = data.connections[idx]
        .credential_ids()
        .map(str::to_string)
        .collect();
    apply_fields(f, &mut data.connections[idx]);
    let updated = data.connections[idx].clone();
    let orphaned_private = old_ids
        .iter()
        .filter_map(|old_id| take_orphaned_private(data, old_id))
        .collect();
    Ok((updated, orphaned_private))
}

/// Remove the credential `id` from `data` if it is private and no connection
/// uses it any more, since no screen could reach it again. Returns the id if
/// so, for the caller to delete its secrets after the save.
fn take_orphaned_private(data: &mut AppData, id: &str) -> Option<String> {
    let orphaned = data.credentials.iter().any(|c| c.id == id && c.is_private)
        && !data
            .connections
            .iter()
            .any(|c| c.credential_ids().any(|used| used == id));
    if orphaned {
        data.credentials.retain(|c| c.id != id);
    }
    orphaned.then(|| id.to_string())
}

#[tauri::command]
pub async fn delete_connection(id: String) -> Result<(), CommandError> {
    blocking(move || delete_connection_sync(&id)).await
}

/// Delete a connection and any private credential only it used.
fn delete_connection_sync(id: &str) -> Result<(), String> {
    let orphaned: Vec<String> = with_data_mut(|data| {
        let Some(idx) = data.connections.iter().position(|c| c.id == id) else {
            return Ok(Vec::new());
        };
        let removed = data.connections.remove(idx);
        Ok(removed
            .credential_ids()
            .filter_map(|cred_id| take_orphaned_private(data, cred_id))
            .collect())
    })?;
    // After the save, as in `update_connection_sync`.
    for cred_id in &orphaned {
        crate::storage::keychain::delete_all_for_credential(cred_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn clone_connection(input: CloneConnectionInput) -> Result<Connection, CommandError> {
    blocking(move || clone_connection_sync(input)).await
}

fn clone_connection_sync(input: CloneConnectionInput) -> Result<Connection, String> {
    let mut f = input.fields;

    // When the clone duplicates a private credential its secrets are
    // written inside the `with_data_mut` closure, but data.json is only
    // committed after the closure returns. Remember the new id so a failed
    // save can remove the orphaned keychain entry.
    let mut created_private_credential: Option<String> = None;

    let result = with_data_mut(|data| {
        if !data.connections.iter().any(|c| c.id == input.id) {
            return Err("Connection not found".to_string());
        }
        // Refuse a bad clone before any secret is copied.
        check_connection(data, &mut f, None)?;
        // A private credential belongs to one connection (it is created by
        // the inline auth tabs and hidden from the list), so a clone that
        // names one another connection uses gets its own copy instead of
        // sharing it. One no connection uses yet is the private credential
        // the clone form just created for its own inline auth, and is used
        // as is.
        let private = f
            .credential_id
            .as_deref()
            .filter(|cred_id| {
                data.connections
                    .iter()
                    .any(|c| c.credential_ids().any(|id| id == *cred_id))
            })
            .and_then(|cred_id| {
                data.credentials
                    .iter()
                    .find(|c| c.id == cred_id && c.is_private)
                    .cloned()
            });
        if let Some(orig_cred) = private {
            let new_cred_id = Uuid::new_v4().to_string();
            // Copy every secret in one read and one write.
            let secrets = crate::storage::keychain::snapshot_of(&orig_cred)?;
            if matches!(orig_cred.kind, CredentialKind::Password { .. })
                && secrets.password.is_none()
            {
                return Err("Failed to read password from secrets store while duplicating private credential".to_string());
            }
            if secrets != crate::models::CredentialSecrets::default() {
                crate::storage::keychain::replace_for_credential(&new_cred_id, &secrets)?;
            }
            created_private_credential = Some(new_cred_id.clone());
            let mut copy = Credential {
                id: new_cred_id.clone(),
                ..orig_cred
            };
            // The secrets live in the keychain; data.json keeps placeholders.
            crate::commands::credentials::redact_secrets(&mut copy);
            data.credentials.push(copy);
            f.credential_id = Some(new_cred_id);
        }
        Ok(insert_new_connection(data, f))
    });

    // If with_data_mut failed (validation Err from the closure, or a
    // save_data failure after it ran), strip the keychain entry we created
    // so the next run doesn't see ghost secrets.
    if result.is_err() {
        if let Some(id) = created_private_credential {
            crate::storage::keychain::delete_all_for_credential(&id);
        }
    }

    result
}

/// Trim, drop empties, and dedupe a tag vector while preserving first-seen order.
pub(crate) fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for t in tags {
        let trimmed = t.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            out.push(trimmed);
        }
    }
    out
}

fn normalize_optional_text(value: Option<String>) -> Option<String> {
    value.and_then(|text| {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn normalize_remote_path(value: Option<String>) -> Option<String> {
    normalize_optional_text(value).map(|path| path.replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Connection, ConnectionKind, Credential, CredentialKind};
    use crate::storage::test_support::with_isolated_data_dir;

    fn remote_forward(gateway_credential_id: &str) -> ConnectionKind {
        ConnectionKind::RemoteForward {
            gateway_host: "bastion".to_string(),
            gateway_port: 22,
            gateway_credential_id: gateway_credential_id.to_string(),
            remote_port: 9000,
            destination_host: "127.0.0.1".to_string(),
            destination_port: 3000,
        }
    }

    fn dynamic_forward(gateway_credential_id: &str) -> ConnectionKind {
        ConnectionKind::DynamicForward {
            gateway_host: "bastion".to_string(),
            gateway_port: 22,
            gateway_credential_id: gateway_credential_id.to_string(),
            bind_address: None,
            local_port: 1080,
        }
    }

    /// A host known_hosts cannot record (a comma, a leading `#`) or one a proxy
    /// command would take for an option (a leading `-`) is refused on save.
    #[test]
    fn a_host_that_could_not_be_recorded_or_read_as_an_option_is_refused() {
        for bad in [
            "a,b",
            "#web",
            "-oProxyCommand=x",
            "a b",
            "$(id)",
            &"h".repeat(256),
        ] {
            let err = validate_connection_fields("web", bad, 22).unwrap_err();
            assert!(err.starts_with("Host must be at most 255"), "{bad}: {err}");
            let mut kind = remote_forward("cred");
            if let ConnectionKind::RemoteForward { gateway_host, .. } = &mut kind {
                *gateway_host = bad.to_string();
            }
            let err = validate_connection_kind(&kind).unwrap_err();
            assert!(err.starts_with("SSH server host must be"), "{bad}: {err}");
        }
        for good in [
            "web-01.example",
            "10.0.0.1",
            "fe80::1%en0",
            "user@host",
            "a#b",
        ] {
            validate_connection_fields("web", good, 22).unwrap();
        }
    }

    #[test]
    fn test_kind_validation_accepts_complete_kinds() {
        assert!(validate_connection_kind(&ConnectionKind::Direct).is_ok());
        assert!(validate_connection_kind(&remote_forward("cred")).is_ok());
        assert!(validate_connection_kind(&dynamic_forward("cred")).is_ok());
    }

    #[test]
    fn test_kind_validation_refuses_blank_hosts_and_port_zero() {
        let mut blank_gateway = remote_forward("cred");
        if let ConnectionKind::RemoteForward { gateway_host, .. } = &mut blank_gateway {
            *gateway_host = "  ".to_string();
        }
        assert_eq!(
            validate_connection_kind(&blank_gateway).unwrap_err(),
            "SSH server host is required"
        );

        let mut no_remote_port = remote_forward("cred");
        if let ConnectionKind::RemoteForward { remote_port, .. } = &mut no_remote_port {
            *remote_port = 0;
        }
        assert_eq!(
            validate_connection_kind(&no_remote_port).unwrap_err(),
            "Remote port must be between 1 and 65535"
        );

        let mut no_local_port = dynamic_forward("cred");
        if let ConnectionKind::DynamicForward { local_port, .. } = &mut no_local_port {
            *local_port = 0;
        }
        assert_eq!(
            validate_connection_kind(&no_local_port).unwrap_err(),
            "Local port must be between 1 and 65535"
        );

        let mut named_bind = dynamic_forward("cred");
        if let ConnectionKind::DynamicForward { bind_address, .. } = &mut named_bind {
            *bind_address = Some("example.com".to_string());
        }
        assert!(validate_connection_kind(&named_bind)
            .unwrap_err()
            .contains("not an IP address"));

        let mut ip_bind = dynamic_forward("cred");
        if let ConnectionKind::DynamicForward { bind_address, .. } = &mut ip_bind {
            *bind_address = Some("0.0.0.0".to_string());
        }
        assert_eq!(validate_connection_kind(&ip_bind), Ok(()));
    }

    #[test]
    fn test_advanced_validation_bounds_the_options() {
        let valid = ConnectionAdvanced {
            keepalive_interval: Some(0),
            font_size: Some(14),
            font_family: Some("JetBrains Mono".to_string()),
            color_scheme: Some("  ".to_string()),
            folder: Some("prod/eu".to_string()),
            ..ConnectionAdvanced::default()
        };
        assert!(valid.validate().is_ok());

        for invalid in [
            ConnectionAdvanced {
                keepalive_interval: Some(3601),
                ..ConnectionAdvanced::default()
            },
            ConnectionAdvanced {
                font_size: Some(0),
                ..ConnectionAdvanced::default()
            },
            ConnectionAdvanced {
                font_family: Some("x".repeat(129)),
                ..ConnectionAdvanced::default()
            },
            ConnectionAdvanced {
                color_scheme: Some("blue\n".to_string()),
                ..ConnectionAdvanced::default()
            },
            ConnectionAdvanced {
                folder: Some("y".repeat(513)),
                ..ConnectionAdvanced::default()
            },
            ConnectionAdvanced {
                env: vec![EnvVar {
                    name: "A;id".into(),
                    value: String::new(),
                }],
                ..ConnectionAdvanced::default()
            },
        ] {
            assert!(invalid.validate().is_err(), "{invalid:?}");
        }
    }

    #[test]
    fn color_extra_args_and_tags_have_length_limits() {
        let ok = |f: &ConnectionFields| validate_look_and_args(f);
        let mut f = direct_fields(None);
        f.color = Some("blue".into());
        f.extra_args = Some("-C ".repeat(300));
        // Counted after trimming and merging duplicates.
        f.tags = (0..64)
            .map(|i| format!("t{i}"))
            .chain(["T0".into(), " ".into()])
            .collect();
        f.tags.push("x".repeat(64));
        f.tags.remove(63);
        assert_eq!(ok(&f), Ok(()));

        for change in [
            (|f: &mut ConnectionFields| f.color = Some("c".repeat(33)))
                as fn(&mut ConnectionFields),
            |f| f.extra_args = Some("a".repeat(1025)),
            |f| f.extra_args = Some("-C\n-v".into()),
            |f| f.tags.push("one too many".into()),
            |f| f.tags = vec!["y".repeat(65)],
            |f| f.tags = vec!["a\u{7}b".into()],
        ] {
            let mut bad = direct_fields(None);
            bad.tags = f.tags.clone();
            change(&mut bad);
            assert!(ok(&bad).is_err(), "{bad:?}");
        }
    }

    fn with_scheme(scheme: &str) -> ConnectionAdvanced {
        ConnectionAdvanced {
            color_scheme: Some(scheme.to_string()),
            ..ConnectionAdvanced::default()
        }
    }

    #[test]
    fn test_color_scheme_must_be_a_known_palette() {
        for scheme in TERMINAL_COLOR_SCHEMES {
            assert!(with_scheme(scheme).validate().is_ok(), "{scheme}");
        }
        // Stored trimmed, so checked trimmed; blank is stored as unset.
        assert!(with_scheme(" dracula ").validate().is_ok());
        assert!(with_scheme("   ").validate().is_ok());
        assert!(ConnectionAdvanced::default().validate().is_ok());

        // "teal" is an accent colour of the app's settings, not a terminal palette.
        for scheme in ["teal", "Dracula", "dracula2"] {
            let error = with_scheme(scheme).validate().unwrap_err();
            assert!(error.contains("Unknown color scheme"), "{error}");
            assert!(error.contains(scheme), "{error}");
        }
    }

    #[test]
    fn test_a_stored_unknown_color_scheme_loads_and_only_a_save_refuses_it() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let conn = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap();

            // As left by a build that had this palette.
            with_data_mut(|data| {
                data.connections[0].color_scheme = Some("retired-palette".to_string());
                Ok(())
            })
            .unwrap();
            let stored = load_data().unwrap().connections.remove(0);
            assert_eq!(stored.color_scheme.as_deref(), Some("retired-palette"));

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.advanced = with_scheme("retired-palette");
            let refused = update_connection_sync(UpdateConnectionInput {
                id: conn.id.clone(),
                fields,
            })
            .unwrap_err();
            assert!(refused.contains("Unknown color scheme"), "{refused}");
            assert_eq!(
                load_data().unwrap().connections[0].color_scheme.as_deref(),
                Some("retired-palette"),
                "a refused save leaves the stored connection alone"
            );

            // Clearing it, or picking a known palette, saves.
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.advanced = with_scheme("nord");
            let saved = update_connection_sync(UpdateConnectionInput {
                id: conn.id.clone(),
                fields,
            })
            .unwrap();
            assert_eq!(saved.color_scheme.as_deref(), Some("nord"));
        });
    }

    fn password_credential(name: &str) -> Credential {
        Credential::new(
            name.to_string(),
            "root".to_string(),
            CredentialKind::Password {
                password: String::new(),
            },
        )
    }

    fn jump_kind(gateway_credential_id: &str) -> ConnectionKind {
        ConnectionKind::JumpShell {
            gateway_host: "gw".to_string(),
            gateway_port: 22,
            gateway_credential_id: gateway_credential_id.to_string(),
            destination_host: "db".to_string(),
            destination_port: 22,
        }
    }

    fn port_forward_kind(gateway_credential_id: &str) -> ConnectionKind {
        ConnectionKind::PortForward {
            gateway_host: "gw".to_string(),
            gateway_port: 22,
            gateway_credential_id: gateway_credential_id.to_string(),
            bind_address: None,
            local_port: 15432,
            destination_host: "db".to_string(),
            destination_port: 5432,
        }
    }

    fn direct_fields(credential_id: Option<String>) -> ConnectionFields {
        ConnectionFields {
            name: "web".to_string(),
            host: "10.0.0.1".to_string(),
            port: 22,
            credential_id,
            kind: ConnectionKind::Direct,
            verbosity: 0,
            extra_args: None,
            proxy_command: None,
            login_command: None,
            remote_path: None,
            tags: Vec::new(),
            color: None,
            advanced: ConnectionAdvanced::default(),
        }
    }

    #[test]
    fn test_validate_credentials_for_new_forward_kinds_needs_only_the_gateway() {
        let creds = vec![password_credential("a")];
        let id = creds[0].id.as_str();
        for make in [remote_forward, dynamic_forward] {
            assert!(validate_connection_credentials(&creds, None, &make(id)).is_ok());
            assert_eq!(
                validate_connection_credentials(&creds, None, &make("")),
                Err("SSH server credential is required".to_string())
            );
            assert_eq!(
                validate_connection_credentials(&creds, None, &make("gone")),
                Err("The selected SSH server credential no longer exists".to_string())
            );
        }
    }

    #[test]
    fn test_a_saved_connection_gets_the_folder_path_rules() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let with_folder = |name: &str, folder: &str| {
                let mut fields = direct_fields(Some(cred.id.clone()));
                fields.name = name.to_string();
                fields.advanced.folder = Some(folder.to_string());
                add_connection_sync(AddConnectionInput { fields })
            };
            let saved = with_folder("spaced", " /prod / eu//west/ ").unwrap();
            assert_eq!(saved.folder.as_deref(), Some("prod/eu/west"));
            assert_eq!(with_folder("blank", " / ").unwrap().folder, None);
            assert_eq!(
                with_folder("dots", "prod/../eu").unwrap_err(),
                "A folder cannot be named . or .."
            );
            assert_eq!(
                with_folder("deep", "a/b/c/d/e/f/g/h/i/j/k").unwrap_err(),
                "Folders can nest at most 10 levels"
            );
            assert_eq!(load_data().unwrap().connections.len(), 2);
        });
    }

    #[test]
    fn test_advanced_options_are_saved_and_updated() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.advanced = ConnectionAdvanced {
                agent_forwarding: true,
                keepalive_interval: Some(10),
                auto_reconnect: Some(false),
                log_session: Some(true),
                font_family: Some(" Fira Code ".into()),
                font_size: Some(16),
                color_scheme: Some("".into()),
                folder: Some("prod/eu/".into()),
                host_key_alias: Some(" prod-db ".into()),
                env: vec![EnvVar {
                    name: "STAGE".into(),
                    value: " kept as typed ".into(),
                }],
                ask_login: false,
            };
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();
            assert_eq!(conn.host_key_alias.as_deref(), Some("prod-db"));
            assert_eq!(conn.env[0].value, " kept as typed ");
            assert!(conn.agent_forwarding);
            assert_eq!(conn.keepalive_interval, Some(10));
            assert_eq!(conn.auto_reconnect, Some(false));
            assert_eq!(conn.log_session, Some(true));
            assert_eq!(conn.font_family.as_deref(), Some("Fira Code"));
            assert_eq!(conn.font_size, Some(16));
            assert_eq!(conn.color_scheme, None);
            assert_eq!(conn.folder.as_deref(), Some("prod/eu"));

            // An update without the options clears them, like every other field.
            let updated = update_connection_sync(UpdateConnectionInput {
                id: conn.id.clone(),
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap();
            assert!(!updated.agent_forwarding);
            assert_eq!(updated.keepalive_interval, None);
            assert_eq!(updated.folder, None);
            assert_eq!(updated.host_key_alias, None);
        });
    }

    /// A host key alias is a name in known_hosts: what a host may be, or blank.
    #[test]
    fn a_host_key_alias_is_checked_like_a_host() {
        let with = |alias: &str| ConnectionAdvanced {
            host_key_alias: Some(alias.to_string()),
            ..ConnectionAdvanced::default()
        };
        for ok in ["", "   ", "prod-db", "db.prod.example", "10.0.1.10"] {
            with(ok).validate().unwrap();
        }
        for bad in ["prod db", "a,b", "-oProxyCommand=x", "#prod", "a\"b", "a;b"] {
            let err = with(bad).validate().unwrap_err();
            assert!(err.starts_with("Host key alias must be"), "{bad}: {err}");
        }
    }

    #[test]
    fn test_validate_credentials_requires_one_for_shell_kinds() {
        let creds = vec![password_credential("a")];
        let id = creds[0].id.as_str();
        let direct = ConnectionKind::Direct;
        let required = |msg: &str| Err(msg.to_string());
        assert_eq!(
            validate_connection_credentials(&creds, None, &direct),
            required("Credential is required")
        );
        assert_eq!(
            validate_connection_credentials(&creds, Some(""), &direct),
            required("Credential is required")
        );
        assert_eq!(
            validate_connection_credentials(&creds, None, &jump_kind(id)),
            required("Target credential is required")
        );
        assert_eq!(
            validate_connection_credentials(&creds, Some(id), &jump_kind("")),
            required("Jump host credential is required")
        );
        assert!(validate_connection_credentials(&creds, Some(id), &direct).is_ok());
        assert!(validate_connection_credentials(&creds, Some(id), &jump_kind(id)).is_ok());
        // A port forward only authenticates to its gateway.
        assert!(validate_connection_credentials(&creds, None, &port_forward_kind(id)).is_ok());
    }

    #[test]
    fn test_validate_credentials_rejects_deleted_references() {
        let creds = vec![password_credential("a")];
        let id = creds[0].id.as_str();
        assert_eq!(
            validate_connection_credentials(&creds, Some("gone"), &ConnectionKind::Direct),
            Err("The selected credential no longer exists".to_string())
        );
        assert_eq!(
            validate_connection_credentials(&creds, Some("gone"), &jump_kind(id)),
            Err("The selected target credential no longer exists".to_string())
        );
        assert_eq!(
            validate_connection_credentials(&creds, None, &port_forward_kind("gone")),
            Err("The selected SSH server credential no longer exists".to_string())
        );
    }

    fn store_credential(cred: &Credential) {
        with_data_mut(|data| {
            data.credentials.push(cred.clone());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn test_add_update_and_clone_enforce_credentials() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);

            let err = add_connection_sync(AddConnectionInput {
                fields: direct_fields(None),
            })
            .unwrap_err();
            assert_eq!(err, "Credential is required");

            let conn = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap();

            let err = update_connection_sync(UpdateConnectionInput {
                id: conn.id.clone(),
                fields: direct_fields(Some("gone".to_string())),
            })
            .unwrap_err();
            assert_eq!(err, "The selected credential no longer exists");

            let mut clone_fields = direct_fields(None);
            clone_fields.name = "web copy".to_string();
            let err = clone_connection_sync(CloneConnectionInput {
                id: conn.id.clone(),
                fields: clone_fields,
            })
            .unwrap_err();
            assert_eq!(err, "Credential is required");

            let data = load_data().unwrap();
            assert_eq!(data.connections.len(), 1);
            assert_eq!(
                data.connections[0].credential_id.as_deref(),
                Some(cred.id.as_str())
            );
        });
    }

    /// It asks for a user name and password when a terminal opens it; without
    /// saying so, a missing credential is still refused.
    #[test]
    fn a_direct_connection_that_asks_for_its_login_needs_no_credential() {
        with_isolated_data_dir(|| {
            let mut fields = direct_fields(None);
            fields.advanced.ask_login = true;
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();
            assert_eq!(conn.credential_id, None);
            assert!(conn.ask_login);

            // With a credential picked, it does not ask.
            let cred = password_credential("a");
            store_credential(&cred);
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = "web 2".to_string();
            fields.advanced.ask_login = true;
            assert!(
                !add_connection_sync(AddConnectionInput { fields })
                    .unwrap()
                    .ask_login
            );

            // Only a direct connection can ask.
            let mut fields = direct_fields(None);
            fields.name = "jump".to_string();
            fields.kind = jump_kind(&cred.id);
            fields.advanced.ask_login = true;
            assert_eq!(
                add_connection_sync(AddConnectionInput { fields }).unwrap_err(),
                "Target credential is required"
            );
        });
    }

    #[test]
    fn several_connections_are_added_together_or_not_at_all() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let row = |name: &str, host: &str| {
                let mut fields = direct_fields(Some(cred.id.clone()));
                fields.name = name.to_string();
                fields.host = host.to_string();
                AddConnectionInput { fields }
            };
            let added =
                add_connections_sync(vec![row("web-01", "10.0.0.1"), row("web-02", "10.0.0.2")])
                    .unwrap();
            assert_eq!(added.len(), 2);
            assert_ne!(added[0].id, added[1].id);

            // The second row's name is taken by the first: nothing of the batch stays.
            let err =
                add_connections_sync(vec![row("web-03", "10.0.0.3"), row("web-03", "10.0.0.4")])
                    .unwrap_err();
            assert!(err.starts_with("Row 2: "), "{err}");
            assert_eq!(load_data().unwrap().connections.len(), 2);
            assert!(add_connections_sync(Vec::new()).is_err());
        });
    }

    #[test]
    fn test_clone_saves_the_whole_form() {
        with_isolated_data_dir(|| {
            let gateway = password_credential("gateway");
            let new_gateway = password_credential("new-gateway");
            let dest = password_credential("dest");
            for c in [&gateway, &new_gateway, &dest] {
                store_credential(c);
            }
            let mut fields = direct_fields(Some(dest.id.clone()));
            fields.kind = jump_kind(&gateway.id);
            let original = add_connection_sync(AddConnectionInput { fields }).unwrap();

            let mut fields = direct_fields(Some(dest.id.clone()));
            fields.name = "web copy".to_string();
            fields.kind = jump_kind(&new_gateway.id);
            fields.tags = vec![" prod ".to_string()];
            fields.verbosity = 2;
            let clone = clone_connection_sync(CloneConnectionInput {
                id: original.id.clone(),
                fields,
            })
            .unwrap();

            assert_ne!(clone.id, original.id);
            assert_eq!(clone.tags, vec!["prod".to_string()]);
            assert_eq!(clone.verbosity, 2);
            match clone.kind {
                ConnectionKind::JumpShell {
                    gateway_credential_id,
                    ..
                } => assert_eq!(gateway_credential_id, new_gateway.id),
                other => panic!("expected a jump shell, got {other:?}"),
            }
            // Shared named credentials stay shared.
            assert_eq!(clone.credential_id.as_deref(), Some(dest.id.as_str()));
        });
    }

    /// Clone `original_id` as "web copy" naming the private credential
    /// `cred_id`, and return the id of the copy the clone got instead.
    fn clone_with_credential(original_id: &str, cred_id: &str) -> String {
        let mut fields = direct_fields(Some(cred_id.to_string()));
        fields.name = "web copy".to_string();
        let clone = clone_connection_sync(CloneConnectionInput {
            id: original_id.to_string(),
            fields,
        })
        .unwrap();
        let copy_id = clone.credential_id.expect("clone keeps a credential");
        assert_ne!(copy_id, cred_id);
        copy_id
    }

    #[test]
    fn test_clone_copies_a_private_credential() {
        with_isolated_data_dir(|| {
            let private = private_credential("inline-x");
            let original = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(private.id.clone())),
            })
            .unwrap();

            let copy_id = clone_with_credential(&original.id, &private.id);
            let data = load_data().unwrap();
            let copy = data.credentials.iter().find(|c| c.id == copy_id).unwrap();
            assert!(copy.is_private);
            assert_eq!(
                crate::storage::keychain::snapshot_for_credential(&copy_id)
                    .unwrap()
                    .password
                    .as_deref(),
                Some("s3cret")
            );
        });
    }

    /// Any connection's private credential is copied, not only the
    /// original's: sharing it would tie two connections to one inline auth.
    #[test]
    fn test_clone_copies_another_connections_private_credential() {
        with_isolated_data_dir(|| {
            let named = password_credential("named");
            store_credential(&named);
            let original = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(named.id.clone())),
            })
            .unwrap();
            let private = private_credential("inline-other");
            let mut fields = direct_fields(Some(private.id.clone()));
            fields.name = "other".to_string();
            add_connection_sync(AddConnectionInput { fields }).unwrap();

            clone_with_credential(&original.id, &private.id);
            assert_eq!(load_data().unwrap().credentials.len(), 3);
        });
    }

    /// Names are trimmed before they are checked and stored, so padding
    /// neither survives a save nor slips past the clash check.
    #[test]
    fn test_connection_names_are_trimmed() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = "  web  ".to_string();
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();
            assert_eq!(conn.name, "web");

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = "web ".to_string();
            let err = add_connection_sync(AddConnectionInput { fields }).unwrap_err();
            assert_eq!(err, "A connection named 'web' already exists");

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = " web".to_string();
            let err = clone_connection_sync(CloneConnectionInput {
                id: conn.id.clone(),
                fields,
            })
            .unwrap_err();
            assert_eq!(err, "A connection named 'web' already exists");

            // Re-saving the connection under its own padded name is no clash.
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = " web\t".to_string();
            let updated = update_connection_sync(UpdateConnectionInput {
                id: conn.id,
                fields,
            })
            .unwrap();
            assert_eq!(updated.name, "web");
        });
    }

    #[test]
    fn test_connection_hosts_are_trimmed() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.host = " 10.0.0.1\t".to_string();
            fields.kind = port_forward_kind(&cred.id);
            if let ConnectionKind::PortForward {
                gateway_host,
                destination_host,
                ..
            } = &mut fields.kind
            {
                *gateway_host = "gw ".to_string();
                *destination_host = " db".to_string();
            }
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();
            assert_eq!(conn.host, "10.0.0.1");
            match conn.kind {
                ConnectionKind::PortForward {
                    gateway_host,
                    destination_host,
                    ..
                } => assert_eq!(
                    (gateway_host.as_str(), destination_host.as_str()),
                    ("gw", "db")
                ),
                other => panic!("expected a port forward, got {other:?}"),
            }
        });
    }

    #[test]
    fn test_proxy_command_is_trimmed_and_checked() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.proxy_command = Some("  wsl.exe -e nc %h %p ".to_string());
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();
            assert_eq!(conn.proxy_command.as_deref(), Some("wsl.exe -e nc %h %p"));

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.proxy_command = Some("   ".to_string());
            let updated = update_connection_sync(UpdateConnectionInput {
                id: conn.id.clone(),
                fields,
            })
            .unwrap();
            assert_eq!(updated.proxy_command, None);

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.proxy_command = Some("nc %h %q".to_string());
            let err = update_connection_sync(UpdateConnectionInput {
                id: conn.id,
                fields,
            })
            .unwrap_err();
            assert!(err.contains("%q"), "{err}");
        });
    }

    fn private_credential(name: &str) -> Credential {
        let mut cred = password_credential(name);
        cred.is_private = true;
        store_credential(&cred);
        crate::storage::keychain::replace_for_credential(
            &cred.id,
            &crate::models::CredentialSecrets {
                password: Some("s3cret".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        cred
    }

    #[test]
    fn test_clone_keeps_the_inline_credential_its_form_created() {
        with_isolated_data_dir(|| {
            let original_cred = private_credential("inline-original");
            let original = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(original_cred.id.clone())),
            })
            .unwrap();
            // The clone form's Password tab made this one for the clone.
            let form_cred = private_credential("inline-clone");

            let mut fields = direct_fields(Some(form_cred.id.clone()));
            fields.name = "web copy".to_string();
            let clone = clone_connection_sync(CloneConnectionInput {
                id: original.id,
                fields,
            })
            .unwrap();

            assert_eq!(clone.credential_id.as_deref(), Some(form_cred.id.as_str()));
            assert_eq!(load_data().unwrap().credentials.len(), 2);
        });
    }

    #[test]
    fn test_refused_clone_copies_no_secret() {
        with_isolated_data_dir(|| {
            let cred = private_credential("inline-original");
            let original = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap();
            // Same name as the original: refused before the copy.
            let err = clone_connection_sync(CloneConnectionInput {
                id: original.id,
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap_err();
            assert_eq!(err, "A connection named 'web' already exists");
            assert_eq!(load_data().unwrap().credentials.len(), 1);
            let secrets =
                std::fs::read_to_string(crate::storage::keychain::secrets_path()).unwrap();
            assert_eq!(secrets.matches("s3cret").count(), 1);
        });
    }

    #[test]
    fn test_delete_removes_a_private_credential_with_its_last_connection() {
        with_isolated_data_dir(|| {
            let private = private_credential("inline-shared");
            let direct = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(private.id.clone())),
            })
            .unwrap();
            let named = password_credential("dest");
            store_credential(&named);
            let mut fields = direct_fields(Some(named.id.clone()));
            fields.name = "jump".to_string();
            fields.kind = jump_kind(&private.id);
            let jump = add_connection_sync(AddConnectionInput { fields }).unwrap();
            let password = || {
                crate::storage::keychain::snapshot_for_credential(&private.id)
                    .unwrap()
                    .password
            };

            // Still the jump shell's gateway credential.
            delete_connection_sync(&direct.id).unwrap();
            assert_eq!(load_data().unwrap().credentials.len(), 2);
            assert_eq!(password().as_deref(), Some("s3cret"));

            // A named credential stays; the private one and its secret go.
            delete_connection_sync(&jump.id).unwrap();
            let data = load_data().unwrap();
            assert!(data.connections.is_empty());
            let left: Vec<&str> = data.credentials.iter().map(|c| c.id.as_str()).collect();
            assert_eq!(left, vec![named.id.as_str()]);
            assert_eq!(password(), None);
        });
    }

    /// The frontend never makes a private jump host credential, but one in
    /// the data is cleaned up like a target's.
    #[test]
    fn test_update_deletes_a_replaced_private_gateway_credential() {
        with_isolated_data_dir(|| {
            let private = private_credential("inline-gateway");
            let saved = password_credential("saved");
            store_credential(&saved);
            let mut fields = direct_fields(Some(saved.id.clone()));
            fields.kind = jump_kind(&private.id);
            let conn = add_connection_sync(AddConnectionInput { fields }).unwrap();

            let mut fields = direct_fields(Some(saved.id.clone()));
            fields.kind = jump_kind(&saved.id);
            update_connection_sync(UpdateConnectionInput {
                id: conn.id,
                fields,
            })
            .unwrap();
            let left: Vec<String> = load_data()
                .unwrap()
                .credentials
                .into_iter()
                .map(|c| c.id)
                .collect();
            assert_eq!(left, [saved.id]);
            assert_eq!(
                crate::storage::keychain::snapshot_for_credential(&private.id)
                    .unwrap()
                    .password,
                None
            );
        });
    }

    #[test]
    fn test_update_deletes_a_replaced_private_credential_only_after_the_save() {
        with_isolated_data_dir(|| {
            let private = private_credential("inline-x");
            let saved = password_credential("saved");
            store_credential(&saved);
            let conn = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(private.id.clone())),
            })
            .unwrap();
            let secrets = crate::storage::keychain::secrets_path();

            // The transaction alone drops the credential but keeps its
            // secrets, so a save that then fails loses nothing.
            let mut data = load_data().unwrap();
            let (_, orphaned) = apply_update(
                &mut data,
                UpdateConnectionInput {
                    id: conn.id.clone(),
                    fields: direct_fields(Some(saved.id.clone())),
                },
            )
            .unwrap();
            assert_eq!(orphaned, std::slice::from_ref(&private.id));
            assert!(!data.credentials.iter().any(|c| c.id == private.id));
            assert!(std::fs::read_to_string(&secrets)
                .unwrap()
                .contains("s3cret"));

            // The command deletes them once the save went through.
            update_connection_sync(UpdateConnectionInput {
                id: conn.id,
                fields: direct_fields(Some(saved.id.clone())),
            })
            .unwrap();
            assert!(!std::fs::read_to_string(&secrets)
                .unwrap()
                .contains("s3cret"));
        });
    }

    #[test]
    fn test_clone_of_a_missing_connection_is_refused() {
        with_isolated_data_dir(|| {
            let cred = password_credential("a");
            store_credential(&cred);
            let err = clone_connection_sync(CloneConnectionInput {
                id: "gone".to_string(),
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap_err();
            assert_eq!(err, "Connection not found");
        });
    }

    #[test]
    fn test_legacy_tunnel_kind_is_never_stored() {
        let creds = vec![password_credential("a")];
        let legacy = ConnectionKind::LegacyTunnel {
            gateway_host: "gw".to_string(),
            gateway_port: 22,
            gateway_credential_id: None,
            destination_host: "db".to_string(),
            destination_port: 22,
        };
        assert_eq!(
            validate_connection_credentials(&creds, Some(creds[0].id.as_str()), &legacy),
            Err("Legacy tunnel connections can no longer be saved".to_string())
        );
    }

    #[test]
    fn test_normalize_tags_dedupes_and_trims() {
        let tags = vec![
            "  Prod  ".to_string(),
            "prod".to_string(),
            "DB".to_string(),
            "".to_string(),
            "db".to_string(),
            "us-east".to_string(),
        ];
        let out = normalize_tags(tags);
        assert_eq!(
            out,
            vec!["Prod".to_string(), "DB".to_string(), "us-east".to_string()]
        );
    }

    #[test]
    fn test_connection_new() {
        let conn = Connection::new(
            "prod".to_string(),
            "192.168.1.1".to_string(),
            22,
            None,
            ConnectionKind::Direct,
        );
        assert_eq!(conn.name, "prod");
        assert_eq!(conn.port, 22);
        assert!(!conn.id.is_empty());
        assert!(conn.tags.is_empty());
        assert!(conn.color.is_none());
    }

    #[test]
    fn test_connection_jump_shell() {
        let kind = ConnectionKind::JumpShell {
            gateway_host: "gateway.example.com".to_string(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred-1".to_string(),
            destination_host: "internal.example.com".to_string(),
            destination_port: 22,
        };
        let conn = Connection::new(
            "jump-prod".to_string(),
            "internal.example.com".to_string(),
            22,
            Some("dest-cred-1".to_string()),
            kind,
        );
        assert_eq!(conn.name, "jump-prod");
    }

    #[test]
    fn test_connection_port_forward() {
        let kind = ConnectionKind::PortForward {
            gateway_host: "gateway.example.com".to_string(),
            gateway_port: 22,
            gateway_credential_id: "gw-cred-1".to_string(),
            bind_address: None,
            local_port: 8080,
            destination_host: "api.internal".to_string(),
            destination_port: 80,
        };
        let conn = Connection::new(
            "forward-api".to_string(),
            "api.internal".to_string(),
            80,
            None,
            kind,
        );
        assert_eq!(conn.name, "forward-api");
    }

    #[test]
    fn test_normalize_optional_text_drops_blank_values() {
        assert_eq!(normalize_optional_text(Some("   ".into())), None);
        assert_eq!(
            normalize_optional_text(Some(" cmd ".into())),
            Some("cmd".into())
        );
    }

    #[test]
    fn test_normalize_remote_path_prefers_forward_slashes() {
        assert_eq!(
            normalize_remote_path(Some(r#"  C:\Users\greg\repo  "#.into())),
            Some("C:/Users/greg/repo".into())
        );
    }

    // Backend validation of connection fields.
    #[test]
    fn test_validate_rejects_blank_name() {
        let err = validate_connection_fields("   ", "host", 22).unwrap_err();
        assert_eq!(err, "Connection name is required");
    }

    #[test]
    fn test_validate_rejects_blank_host() {
        let err = validate_connection_fields("ok", "  ", 22).unwrap_err();
        assert_eq!(err, "Host is required");
    }

    #[test]
    fn test_validate_rejects_port_zero() {
        let err = validate_connection_fields("ok", "host", 0).unwrap_err();
        assert_eq!(err, "Port must be between 1 and 65535");
    }

    #[test]
    fn test_validate_rejects_overlong_name() {
        let long = "a".repeat(129);
        let err = validate_connection_fields(&long, "host", 22).unwrap_err();
        assert!(err.contains("128"), "got: {}", err);
    }

    #[test]
    fn test_validate_accepts_typical_inputs() {
        assert!(validate_connection_fields("prod-db", "10.0.0.1", 22).is_ok());
        assert!(validate_connection_fields("a", "x", 1).is_ok());
        assert!(validate_connection_fields("z", "y", 65535).is_ok());
    }
    #[test]
    fn a_connection_with_an_inline_agent_credential_is_cloned_while_locked() {
        with_isolated_data_dir(|| {
            let mut cred = password_credential("inline-agent");
            cred.kind = serde_json::from_value(serde_json::json!({"type": "agent"})).unwrap();
            cred.is_private = true;
            store_credential(&cred);
            let original = add_connection_sync(AddConnectionInput {
                fields: direct_fields(Some(cred.id.clone())),
            })
            .unwrap();
            crate::storage::keychain::replace_for_credential(
                "other",
                &crate::models::CredentialSecrets {
                    password: Some("x".into()),
                    ..Default::default()
                },
            )
            .unwrap();
            crate::storage::keychain::change_store(
                crate::storage::secret_store::StoreKind::Password,
                Some("correct horse"),
            )
            .unwrap();
            crate::storage::secret_store::forget_unlocked();

            let mut fields = direct_fields(Some(cred.id.clone()));
            fields.name = "web copy".to_string();
            clone_connection_sync(CloneConnectionInput {
                id: original.id,
                fields,
            })
            .unwrap();
        });
    }
}
