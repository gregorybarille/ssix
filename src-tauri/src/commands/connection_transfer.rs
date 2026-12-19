//! Export connections as JSON, and import them back, on this machine or another.
//!
//! The JSON holds no secret and no credential: credentials are this machine's,
//! with passwords and keys in its keychain. An import picks the credential the
//! connections use here, or keeps an existing connection's when it replaces it.
//! See `docs/features.md` ("Export and import").

use crate::commands::blocking;
use crate::commands::connections::{
    apply_update, check_connection, insert_new_connection, ConnectionFields,
};
use crate::commands::terminal_output::through_link;
use crate::error::CommandError;
use crate::models::{AppData, Connection, ConnectionKind, TagColor, OPEN_COLORS, TAG_COLORS_MAX};
use crate::storage::{atomic_write, load_data, with_data_mut};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::Path;
#[cfg(test)]
use ts_rs::TS;

/// What the file says it is, so another JSON is refused with a clear message.
const FORMAT: &str = "ssix-connections";
/// Bumped when the shape changes in a way an older SSIX could not read.
const VERSION: u64 = 1;
/// More than anyone exports by hand; a file past it is refused before reading.
const MAX_CONNECTIONS: usize = 10_000;
const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionsExportInput"))]
pub struct ExportInput {
    /// The connections to export, in the list's order.
    pub ids: Vec<String>,
    pub tags: bool,
    pub folders: bool,
}

/// The JSON of the connections `ids`: no id, no credential, no secret.
#[tauri::command]
pub async fn export_connections(input: ExportInput) -> Result<String, CommandError> {
    blocking(move || export_text(&load_data()?, &input)).await
}

/// Writes the export to `path` on this computer.
#[tauri::command]
pub async fn export_connections_to_file(
    input: ExportInput,
    path: String,
) -> Result<usize, CommandError> {
    blocking(move || {
        let data = load_data()?;
        write_export(&data, &input, Path::new(&path))?;
        Ok(input.ids.len())
    })
    .await
}

/// Readable by its owner only: commands and variables go out as written.
fn write_export(data: &AppData, input: &ExportInput, path: &Path) -> Result<(), String> {
    let text = export_text(data, input)?;
    atomic_write(&through_link(path), text.as_bytes(), Some(0o600))
}

fn export_text(data: &AppData, input: &ExportInput) -> Result<String, String> {
    let mut connections = Vec::new();
    for id in &input.ids {
        let conn = data
            .connections
            .iter()
            .find(|c| &c.id == id)
            .ok_or_else(|| "A connection to export no longer exists".to_string())?;
        connections.push(exported(conn, input)?);
    }
    let mut file = serde_json::json!({
        "format": FORMAT,
        "version": VERSION,
        "connections": connections,
    });
    // With the tags, the colours of those the exported connections carry.
    if input.tags {
        let used: std::collections::HashSet<String> = data
            .connections
            .iter()
            .filter(|c| input.ids.contains(&c.id))
            .flat_map(|c| c.tags.iter().map(|tag| tag.to_lowercase()))
            .collect();
        let colors: Vec<&TagColor> = data
            .settings
            .tag_colors
            .iter()
            .filter(|entry| used.contains(&entry.tag.to_lowercase()))
            .collect();
        if !colors.is_empty() {
            file["tag_colors"] = serde_json::to_value(colors).map_err(|e| e.to_string())?;
        }
    }
    serde_json::to_string_pretty(&file).map_err(|e| e.to_string())
}

/// The tag colours of an export, those SSIX could have written: others are
/// left out rather than refusing the file (older exports have none).
fn file_tag_colors(text: &str) -> Vec<TagColor> {
    let Ok(file) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let Some(entries) = file.get("tag_colors").and_then(Value::as_array) else {
        return Vec::new();
    };
    entries
        .iter()
        .take(TAG_COLORS_MAX)
        .filter_map(|entry| serde_json::from_value::<TagColor>(entry.clone()).ok())
        .filter(|entry| {
            !entry.tag.trim().is_empty()
                && entry.tag.trim() == entry.tag
                && OPEN_COLORS.contains(&entry.color.as_str())
        })
        .collect()
}

/// Gives the imported tags the colours the export has for them, unless a tag
/// already has a colour here: this computer's choice wins. Returns how many.
fn import_tag_colors(data: &mut AppData, colors: Vec<TagColor>, imported_tags: &[String]) -> usize {
    let mut added = 0;
    for entry in colors {
        let key = entry.tag.to_lowercase();
        let used = imported_tags.iter().any(|tag| tag.to_lowercase() == key);
        let known = data
            .settings
            .tag_colors
            .iter()
            .any(|have| have.tag.to_lowercase() == key);
        if used && !known && data.settings.tag_colors.len() < TAG_COLORS_MAX {
            data.settings.tag_colors.push(entry);
            added += 1;
        }
    }
    added
}

/// One connection as exported: its fields, less what belongs to this machine.
fn exported(conn: &Connection, input: &ExportInput) -> Result<Value, String> {
    let Value::Object(mut fields) = serde_json::to_value(conn).map_err(|e| e.to_string())? else {
        return Err("A connection could not be exported".to_string());
    };
    // `ask_login` too: whether it asks depends on the credential picked on import.
    for key in ["id", "credential_id", "gateway_credential_id", "ask_login"] {
        fields.remove(key);
    }
    if !input.tags {
        fields.remove("tags");
    }
    if !input.folders {
        fields.remove("folder");
    }
    Ok(Value::Object(fields))
}

/// The text of an export file picked on this computer, for the preview to read.
#[tauri::command]
pub async fn read_connections_export(path: String) -> Result<String, CommandError> {
    blocking(move || read_export(Path::new(&path))).await
}

fn read_export(path: &Path) -> Result<String, String> {
    let size = std::fs::metadata(path)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?
        .len();
    if size > MAX_TEXT_BYTES as u64 {
        return Err("This file is too large to be an SSIX export".to_string());
    }
    std::fs::read_to_string(path).map_err(|e| format!("Could not read {}: {e}", path.display()))
}

#[derive(Debug, Deserialize)]
pub struct ImportPreviewInput {
    pub text: String,
}

/// A connection already here that an imported one matches.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionImportMatch"))]
pub struct ImportMatch {
    pub id: String,
    pub name: String,
    /// `name`: the same name (ignoring case). `address`: another name, the same
    /// kind, host and port.
    #[cfg_attr(test, ts(type = "\"name\" | \"address\""))]
    pub by: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ImportedConnection {
    /// Its position in the file, which the apply step names it by.
    pub index: usize,
    pub name: String,
    #[cfg_attr(
        test,
        ts(
            type = "\"direct\" | \"port_forward\" | \"jump_shell\" | \"remote_forward\" | \"dynamic_forward\" | \"tunnel\""
        )
    )]
    #[serde(rename = "type")]
    pub kind: String,
    /// `host:port`, or the jump host or SSH server's for the other kinds.
    pub address: String,
    pub tags: Vec<String>,
    #[cfg_attr(test, ts(optional = nullable))]
    pub folder: Option<String>,
    /// Signs in through a jump host or SSH server, which needs a credential.
    pub needs_credential: bool,
    #[cfg_attr(test, ts(optional = nullable))]
    pub matches: Option<ImportMatch>,
    /// What in it runs on this computer, opens it to the network or lends its SSH
    /// agent, and which credential a replace would send to another server. A
    /// connection with any starts on Skip.
    pub warnings: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ConnectionsImportPreview {
    pub connections: Vec<ImportedConnection>,
}

/// What a connection from elsewhere would do here that its name and host do not
/// show: run a command on this computer, listen for the whole network, or lend
/// its SSH agent to the server.
fn warnings_of(f: &ConnectionFields) -> Vec<String> {
    let set = |text: &Option<String>| text.as_deref().is_some_and(|t| !t.trim().is_empty());
    let mut warnings = Vec::new();
    if set(&f.proxy_command) {
        warnings.push(format!(
            "Runs a proxy command on this computer: {}",
            f.proxy_command.as_deref().unwrap_or_default().trim()
        ));
    }
    if set(&f.login_command) {
        warnings.push(format!(
            "Runs a command on the server after login: {}",
            f.login_command.as_deref().unwrap_or_default().trim()
        ));
    }
    if !f.advanced.env.is_empty() {
        let vars = f.advanced.env.iter();
        let vars: Vec<_> = vars.map(|v| format!("{}={}", v.name, v.value)).collect();
        warnings.push(format!(
            "Sets variables on the server, which can make it run code: {}",
            vars.join(", ")
        ));
    }
    if set(&f.extra_args) {
        warnings.push(format!(
            "Passes SSH options: {}",
            f.extra_args.as_deref().unwrap_or_default().trim()
        ));
    }
    let bind = match &f.kind {
        ConnectionKind::PortForward { bind_address, .. }
        | ConnectionKind::DynamicForward { bind_address, .. } => bind_address.as_deref(),
        _ => None,
    };
    if let Some(address) =
        bind.filter(|a| !matches!(a.trim(), "" | "127.0.0.1" | "::1" | "localhost"))
    {
        warnings.push(format!(
            "Listens on {address}, which other computers can reach"
        ));
    }
    if f.advanced.agent_forwarding {
        warnings.push(
            "Lets the server use your SSH agent, to sign in elsewhere as you (agent forwarding)"
                .to_string(),
        );
    }
    warnings
        .iter()
        .map(|text| crate::git_sync::import::visible(text))
        .collect()
}

/// Reads the JSON and says what each connection would be, saving nothing.
#[tauri::command]
pub async fn import_connections_preview(
    input: ImportPreviewInput,
) -> Result<ConnectionsImportPreview, CommandError> {
    blocking(move || preview(&load_data()?, &input.text)).await
}

fn parse_file(text: &str) -> Result<Vec<Map<String, Value>>, String> {
    if text.len() > MAX_TEXT_BYTES {
        return Err("This file is too large to be an SSIX export".to_string());
    }
    let file: Value =
        serde_json::from_str(text).map_err(|e| format!("This is not JSON SSIX can read: {e}"))?;
    if file.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err("This JSON is not an SSIX export of connections".to_string());
    }
    let version = file.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version == 0 || version > VERSION {
        return Err(format!(
            "This export was made by a newer SSIX (format {version}): update SSIX to import it"
        ));
    }
    let connections = file
        .get("connections")
        .and_then(Value::as_array)
        .ok_or_else(|| "This export lists no connections".to_string())?;
    if connections.len() > MAX_CONNECTIONS {
        return Err(format!("At most {MAX_CONNECTIONS} connections at a time"));
    }
    connections
        .iter()
        .enumerate()
        .map(|(index, entry)| match entry {
            Value::Object(fields) => Ok(fields.clone()),
            _ => Err(format!(
                "Connection {} of the export is not an object",
                index + 1
            )),
        })
        .collect()
}

/// The entry as `ConnectionFields`, without credentials yet.
fn fields_of(entry: &Map<String, Value>, index: usize) -> Result<ConnectionFields, String> {
    let mut entry = entry.clone();
    entry.insert("credential_id".into(), Value::Null);
    // The kinds through a gateway need the key to read at all; it is set later.
    if entry
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind != "direct")
    {
        entry.insert("gateway_credential_id".into(), Value::String(String::new()));
    }
    serde_json::from_value(Value::Object(entry))
        .map_err(|e| format!("Connection {} of the export cannot be read: {e}", index + 1))
}

fn kind_name(kind: &ConnectionKind) -> &'static str {
    match kind {
        ConnectionKind::Direct => "direct",
        ConnectionKind::PortForward { .. } => "port_forward",
        ConnectionKind::JumpShell { .. } => "jump_shell",
        ConnectionKind::RemoteForward { .. } => "remote_forward",
        ConnectionKind::DynamicForward { .. } => "dynamic_forward",
        ConnectionKind::LegacyTunnel { .. } => "tunnel",
    }
}

/// Where the connection goes first: its host, or its gateway's.
fn address_of(host: &str, port: u16, kind: &ConnectionKind) -> (String, u16) {
    match kind {
        ConnectionKind::Direct => (host.to_string(), port),
        ConnectionKind::PortForward {
            gateway_host,
            gateway_port,
            ..
        }
        | ConnectionKind::JumpShell {
            gateway_host,
            gateway_port,
            ..
        }
        | ConnectionKind::RemoteForward {
            gateway_host,
            gateway_port,
            ..
        }
        | ConnectionKind::DynamicForward {
            gateway_host,
            gateway_port,
            ..
        }
        | ConnectionKind::LegacyTunnel {
            gateway_host,
            gateway_port,
            ..
        } => (gateway_host.clone(), *gateway_port),
    }
}

/// What makes two connections the same place: kind, first hop, and for the
/// kinds that go further, where they go.
fn place_of(host: &str, port: u16, kind: &ConnectionKind) -> String {
    let (first, first_port) = address_of(host, port, kind);
    let further = match kind {
        ConnectionKind::JumpShell {
            destination_host,
            destination_port,
            ..
        }
        | ConnectionKind::PortForward {
            destination_host,
            destination_port,
            ..
        }
        | ConnectionKind::RemoteForward {
            destination_host,
            destination_port,
            ..
        } => {
            format!("{destination_host}:{destination_port}")
        }
        _ => String::new(),
    };
    format!(
        "{}|{}:{}|{}",
        kind_name(kind),
        first.to_lowercase(),
        first_port,
        further.to_lowercase()
    )
}

/// `added`: connections this import made, which its preview could not show.
fn find_match(data: &AppData, f: &ConnectionFields, added: &[String]) -> Option<ImportMatch> {
    let name = f.name.trim().to_lowercase();
    let here = || data.connections.iter().filter(|c| !added.contains(&c.id));
    if let Some(conn) = here().find(|c| c.name.to_lowercase() == name) {
        return Some(ImportMatch {
            id: conn.id.clone(),
            name: conn.name.clone(),
            by: "name".into(),
        });
    }
    let place = place_of(f.host.trim(), f.port, &f.kind);
    here()
        .find(|c| place_of(&c.host, c.port, &c.kind) == place)
        .map(|conn| ImportMatch {
            id: conn.id.clone(),
            name: conn.name.clone(),
            by: "address".into(),
        })
}

/// The credentials a connection signs in with, each with the server it goes to.
fn sign_ins(
    host: &str,
    port: u16,
    kind: &ConnectionKind,
    credential_id: Option<&str>,
) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut add = |id: Option<&str>, host: &str, port: u16| {
        if let Some(id) = id.filter(|id| !id.is_empty()) {
            found.push((id.to_string(), format!("{}:{port}", host.to_lowercase())));
        }
    };
    let (first, first_port) = address_of(host, port, kind);
    add(kind.gateway_credential_id(), &first, first_port);
    match kind {
        ConnectionKind::Direct => add(credential_id, &first, first_port),
        ConnectionKind::JumpShell {
            destination_host,
            destination_port,
            ..
        } => add(credential_id, destination_host, *destination_port),
        _ => {}
    }
    found
}

/// A connection it would replace keeps its credentials: says which would then go
/// to a server they do not go to now. Gives `f` those credentials, as `apply` does.
fn moved_credentials(data: &AppData, f: &mut ConnectionFields, found: &ImportMatch) -> Vec<String> {
    let Some(here) = data.connections.iter().find(|c| c.id == found.id) else {
        return Vec::new();
    };
    set_credentials(f, None, Some(here));
    if f.kind.gateway_credential_id().is_some_and(str::is_empty) {
        // Refused for want of one: nothing would be sent.
        return Vec::new();
    }
    let old = sign_ins(
        &here.host,
        here.port,
        &here.kind,
        here.credential_id.as_deref(),
    );
    let new = sign_ins(f.host.trim(), f.port, &f.kind, f.credential_id.as_deref());
    let mut moves: Vec<String> = new
        .iter()
        .filter(|moved| !old.contains(moved))
        .filter_map(|(id, server)| {
            let credential = data.credentials.iter().find(|c| &c.id == id)?;
            // A login typed in the form has a name nobody sees.
            let credential = if credential.is_private {
                format!("credential of {}", here.name)
            } else {
                format!("credential {}", credential.name)
            };
            let servers = old.iter().filter(|(theirs, _)| theirs == id);
            let servers: Vec<_> = servers.map(|(_, server)| server.as_str()).collect();
            Some(crate::git_sync::import::visible(&format!(
                "Replace would send the {credential} to {server}: it goes to {} now",
                servers.join(" and ")
            )))
        })
        .collect();
    // One credential for both hops, both now at one server.
    moves.dedup();
    moves
}

fn preview(data: &AppData, text: &str) -> Result<ConnectionsImportPreview, String> {
    let entries = parse_file(text)?;
    let mut connections = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        let mut f = fields_of(entry, index)?;
        let (host, port) = address_of(&f.host, f.port, &f.kind);
        let matches = find_match(data, &f, &[]);
        let mut warnings = warnings_of(&f);
        if let Some(found) = &matches {
            warnings.extend(moved_credentials(data, &mut f, found));
        }
        connections.push(ImportedConnection {
            index,
            name: f.name.trim().to_string(),
            kind: kind_name(&f.kind).to_string(),
            address: format!("{host}:{port}"),
            needs_credential: !matches!(f.kind, ConnectionKind::Direct),
            matches,
            warnings,
            tags: f.tags.clone(),
            folder: f.advanced.folder.clone(),
        });
    }
    Ok(ConnectionsImportPreview { connections })
}

/// What to do with one connection of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionImportAction"))]
#[serde(rename_all = "snake_case")]
pub enum ImportAction {
    Skip,
    /// Add it. Refused if its name is taken: pick `copy` or `replace` then.
    Add,
    /// Add it under a free name, `name (2)` and on.
    Copy,
    /// Write it over the connection it matches, which keeps its id and,
    /// unless a credential is picked, its credentials.
    Replace,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionImportChoice"))]
pub struct ImportChoice {
    pub index: usize,
    pub action: ImportAction,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionsImportInput"))]
pub struct ImportApplyInput {
    pub text: String,
    pub choices: Vec<ImportChoice>,
    pub tags: bool,
    pub folders: bool,
    /// The credential the added connections sign in with (the target's of a
    /// jump host, the SSH server's of a forward). None: a direct connection
    /// asks for its login when it opens; the other kinds cannot be added.
    #[cfg_attr(test, ts(optional))]
    pub credential_id: Option<String>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "ConnectionImportSkip"))]
pub struct ImportedSkip {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ConnectionsImportResult {
    pub added: usize,
    pub replaced: usize,
    pub skipped: Vec<ImportedSkip>,
    /// Tag colours taken from the export, for tags with none here.
    pub tag_colors: usize,
}

/// Imports the connections as chosen, in one save. One that cannot be saved
/// is skipped with its reason; the others are saved.
#[tauri::command]
pub async fn import_connections_apply(
    input: ImportApplyInput,
) -> Result<ConnectionsImportResult, CommandError> {
    blocking(move || {
        let (result, orphaned) = with_data_mut(|data| apply(data, &input))?;
        for id in &orphaned {
            crate::storage::keychain::delete_all_for_credential(id);
        }
        Ok(result)
    })
    .await
}

fn free_name(data: &AppData, name: &str) -> String {
    let taken = |candidate: &str| {
        let candidate = candidate.to_lowercase();
        data.connections
            .iter()
            .any(|c| c.name.to_lowercase() == candidate)
    };
    if !taken(name) {
        return name.to_string();
    }
    (2..)
        .map(|n| format!("{name} ({n})"))
        .find(|candidate| !taken(candidate))
        .unwrap_or_else(|| name.to_string())
}

fn apply(
    data: &mut AppData,
    input: &ImportApplyInput,
) -> Result<(ConnectionsImportResult, Vec<String>), String> {
    let entries = parse_file(&input.text)?;
    let credential = input.credential_id.clone().filter(|id| !id.is_empty());
    if let Some(id) = &credential {
        if !data.credentials.iter().any(|c| &c.id == id) {
            return Err("The credential picked for the import no longer exists".to_string());
        }
    }
    let mut result = ConnectionsImportResult::default();
    let mut orphaned = Vec::new();
    // The tags of the connections imported, for their colours.
    let mut imported_tags: Vec<String> = Vec::new();
    // Two rows of the file must not both write over one connection.
    let mut replaced_ids: Vec<String> = Vec::new();
    // Added by a row before: a Replace acts on what the preview showed, never on these.
    let mut added_ids: Vec<String> = Vec::new();
    for choice in &input.choices {
        let Some(entry) = entries.get(choice.index) else {
            return Err("The import names a connection the file does not have".to_string());
        };
        let mut f = fields_of(entry, choice.index)?;
        if !input.tags {
            f.tags.clear();
        }
        if !input.folders {
            f.advanced.folder = None;
        }
        let name = f.name.trim().to_string();
        let skip = |result: &mut ConnectionsImportResult, reason: String| {
            result.skipped.push(ImportedSkip {
                name: name.clone(),
                reason,
            });
        };
        match choice.action {
            ImportAction::Skip => {}
            ImportAction::Add | ImportAction::Copy => {
                if choice.action == ImportAction::Copy {
                    f.name = free_name(data, &name);
                } else if data
                    .connections
                    .iter()
                    .any(|c| c.name.to_lowercase() == name.to_lowercase())
                {
                    // Another spelling is the same name to read: Keep both or Replace.
                    skip(
                        &mut result,
                        format!(
                            "A connection named '{name}' already exists: keep both or replace it"
                        ),
                    );
                    continue;
                }
                set_credentials(&mut f, credential.as_deref(), None);
                match check_connection(data, &mut f, None) {
                    Ok(()) => {
                        imported_tags.extend(f.tags.iter().cloned());
                        added_ids.push(insert_new_connection(data, f).id);
                        result.added += 1;
                    }
                    Err(e) => skip(&mut result, e),
                }
            }
            ImportAction::Replace => {
                let Some(found) = find_match(data, &f, &added_ids) else {
                    skip(&mut result, "Nothing here matches it any more".to_string());
                    continue;
                };
                if replaced_ids.contains(&found.id) {
                    skip(
                        &mut result,
                        format!(
                            "Another connection of the export already replaced {}",
                            found.name
                        ),
                    );
                    continue;
                }
                replaced_ids.push(found.id.clone());
                // A replaced connection keeps its own credentials, whatever is
                // picked for the added ones: they are this computer's.
                let existing = data.connections.iter().find(|c| c.id == found.id).cloned();
                set_credentials(&mut f, None, existing.as_ref());
                // Its own name, so a match by address keeps the name it has here.
                if found.by == "address" {
                    f.name = found.name.clone();
                }
                let tags = f.tags.clone();
                if let Some(here) = &existing {
                    // Not taken, or not in the file: what it has here stays.
                    if !input.tags || !entry.contains_key("tags") {
                        f.tags = here.tags.clone();
                    }
                    if !input.folders || !entry.contains_key("folder") {
                        f.advanced.folder = here.folder.clone();
                    }
                }
                let update = crate::commands::connections::UpdateConnectionInput {
                    id: found.id.clone(),
                    fields: f,
                };
                match apply_update(data, update) {
                    Ok((_, freed)) => {
                        orphaned.extend(freed);
                        imported_tags.extend(tags);
                        result.replaced += 1;
                    }
                    Err(e) => skip(&mut result, e),
                }
            }
        }
    }
    if input.tags {
        result.tag_colors = import_tag_colors(data, file_tag_colors(&input.text), &imported_tags);
    }
    Ok((result, orphaned))
}

/// The picked credential for an added connection, both hops alike; the
/// connection's own for a replaced one.
fn set_credentials(f: &mut ConnectionFields, picked: Option<&str>, replaced: Option<&Connection>) {
    let target = picked
        .map(str::to_string)
        .or_else(|| replaced.and_then(|c| c.credential_id.clone()));
    f.credential_id = match f.kind {
        // A forward signs in to its SSH server only.
        ConnectionKind::PortForward { .. }
        | ConnectionKind::RemoteForward { .. }
        | ConnectionKind::DynamicForward { .. } => None,
        _ => target,
    };
    let gateway = picked.map(str::to_string).or_else(|| {
        replaced
            .and_then(|c| c.kind.gateway_credential_id())
            .map(str::to_string)
    });
    if let Some(slot) = f.kind.gateway_credential_id_mut() {
        *slot = gateway.unwrap_or_default();
    }
    // A direct connection left with no credential asks for its login when it opens.
    f.advanced.ask_login = matches!(f.kind, ConnectionKind::Direct) && f.credential_id.is_none();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Credential, CredentialKind};

    fn credential(id: &str) -> Credential {
        Credential {
            id: id.into(),
            name: id.into(),
            username: "root".into(),
            kind: CredentialKind::Password {
                password: String::new(),
            },
            is_private: false,
        }
    }

    fn direct(id: &str, name: &str, host: &str) -> Connection {
        let mut conn = Connection::new(
            name.into(),
            host.into(),
            22,
            Some("c1".into()),
            ConnectionKind::Direct,
        );
        conn.id = id.into();
        conn.tags = vec!["prod".into()];
        conn.folder = Some("eu".into());
        conn
    }

    fn jump(id: &str, name: &str) -> Connection {
        // The host mirrors the target's, as the form saves it.
        let mut conn = Connection::new(
            name.into(),
            "db".into(),
            22,
            Some("c1".into()),
            ConnectionKind::JumpShell {
                gateway_host: "bastion".into(),
                gateway_port: 22,
                gateway_credential_id: "c2".into(),
                destination_host: "db".into(),
                destination_port: 5022,
            },
        );
        conn.id = id.into();
        conn
    }

    fn data() -> AppData {
        AppData {
            credentials: vec![credential("c1"), credential("c2")],
            connections: vec![direct("a", "web", "10.0.0.1"), jump("b", "db")],
            ..AppData::default()
        }
    }

    fn all(data: &AppData, tags: bool, folders: bool) -> String {
        let ids = data.connections.iter().map(|c| c.id.clone()).collect();
        export_text(data, &ExportInput { ids, tags, folders }).unwrap()
    }

    #[test]
    fn an_export_holds_no_id_and_no_credential() {
        let text = all(&data(), true, true);
        for secret in ["\"id\"", "credential_id", "c1", "c2"] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        assert!(text.contains("\"format\": \"ssix-connections\""));
        assert!(text.contains("\"prod\"") && text.contains("\"eu\""));
        let bare = all(&data(), false, false);
        assert!(
            !bare.contains("\"tags\"") && !bare.contains("\"folder\""),
            "{bare}"
        );
    }

    #[test]
    fn the_preview_finds_what_is_already_here_by_name_or_address() {
        let mut here = data();
        let text = all(&here, true, true);
        here.connections[0].name = "renamed".into();
        let found = preview(&here, &text).unwrap();
        assert_eq!(found.connections.len(), 2);
        let web = &found.connections[0];
        assert_eq!(web.matches.as_ref().map(|m| m.by.as_str()), Some("address"));
        assert_eq!(web.address, "10.0.0.1:22");
        assert!(!web.needs_credential);
        let db = &found.connections[1];
        assert_eq!(db.matches.as_ref().map(|m| m.by.as_str()), Some("name"));
        assert_eq!(db.address, "bastion:22");
        assert!(db.needs_credential);

        let elsewhere = preview(&AppData::default(), &text).unwrap();
        assert!(elsewhere.connections.iter().all(|c| c.matches.is_none()));
    }

    #[test]
    fn other_json_and_newer_formats_are_refused() {
        assert!(preview(&data(), "[]")
            .unwrap_err()
            .contains("not an SSIX export"));
        assert!(preview(&data(), "nope").unwrap_err().contains("not JSON"));
        let newer = r#"{"format":"ssix-connections","version":99,"connections":[]}"#;
        assert!(preview(&data(), newer).unwrap_err().contains("newer SSIX"));
    }

    fn choose(
        text: &str,
        choices: &[(usize, ImportAction)],
        credential: Option<&str>,
    ) -> ImportApplyInput {
        ImportApplyInput {
            text: text.into(),
            choices: choices
                .iter()
                .map(|&(index, action)| ImportChoice { index, action })
                .collect(),
            tags: true,
            folders: true,
            credential_id: credential.map(str::to_string),
        }
    }

    #[test]
    fn a_copy_takes_a_free_name_and_the_picked_credential() {
        let mut here = data();
        let text = all(&here, true, true);
        let (result, _) = apply(
            &mut here,
            &choose(
                &text,
                &[(0, ImportAction::Copy), (1, ImportAction::Copy)],
                Some("c2"),
            ),
        )
        .unwrap();
        assert_eq!(result.added, 2, "{result:?}");
        let copy = here
            .connections
            .iter()
            .find(|c| c.name == "web (2)")
            .unwrap();
        assert_eq!(copy.credential_id.as_deref(), Some("c2"));
        assert_eq!(copy.tags, vec!["prod".to_string()]);
        assert_eq!(copy.folder.as_deref(), Some("eu"));
        let db = here
            .connections
            .iter()
            .find(|c| c.name == "db (2)")
            .unwrap();
        assert_eq!(db.kind.gateway_credential_id(), Some("c2"));
    }

    #[test]
    fn adding_a_taken_name_is_skipped_with_its_reason() {
        let mut here = data();
        let text = all(&here, true, true);
        let (result, _) = apply(
            &mut here,
            &choose(&text, &[(0, ImportAction::Add)], Some("c1")),
        )
        .unwrap();
        assert_eq!(result.added, 0);
        assert_eq!(result.skipped.len(), 1);
        assert_eq!(result.skipped[0].name, "web");
        assert_eq!(here.connections.len(), 2);
    }

    #[test]
    fn replacing_keeps_the_id_and_the_credentials_here() {
        let mut here = data();
        let mut source = data();
        source.connections[1].kind = ConnectionKind::JumpShell {
            gateway_host: "bastion".into(),
            gateway_port: 2222,
            gateway_credential_id: "c2".into(),
            destination_host: "db".into(),
            destination_port: 5022,
        };
        let text = all(&source, false, false);
        let (result, _) = apply(
            &mut here,
            &choose(&text, &[(1, ImportAction::Replace)], None),
        )
        .unwrap();
        assert_eq!(result.replaced, 1, "{result:?}");
        let db = here.connections.iter().find(|c| c.id == "b").unwrap();
        assert_eq!(db.credential_id.as_deref(), Some("c1"));
        assert_eq!(db.kind.gateway_credential_id(), Some("c2"));
        match &db.kind {
            ConnectionKind::JumpShell { gateway_port, .. } => assert_eq!(*gateway_port, 2222),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn without_a_credential_a_jump_host_is_skipped_and_a_direct_one_asks() {
        let source = data();
        let text = all(&source, true, true);
        let mut empty = AppData::default();
        let (result, _) = apply(
            &mut empty,
            &choose(
                &text,
                &[(0, ImportAction::Add), (1, ImportAction::Add)],
                None,
            ),
        )
        .unwrap();
        assert_eq!(result.added, 1, "{result:?}");
        assert_eq!(empty.connections[0].credential_id, None);
        assert!(empty.connections[0].ask_login);
        assert_eq!(result.skipped.len(), 1);
        assert!(
            result.skipped[0].reason.contains("credential is required"),
            "{result:?}"
        );
    }

    fn tag_color(tag: &str, color: &str) -> TagColor {
        TagColor {
            tag: tag.into(),
            color: color.into(),
        }
    }

    #[test]
    fn tag_colors_go_with_the_tags_and_never_replace_one_here() {
        let mut source = data();
        source.connections[0].tags = vec!["Prod".into(), "eu".into()];
        source.settings.tag_colors = vec![
            tag_color("prod", "red"),
            tag_color("eu", "teal"),
            // No exported connection carries it.
            tag_color("lab", "lime"),
        ];
        let text = all(&source, true, true);
        let file: Value = serde_json::from_str(&text).unwrap();
        let tags: Vec<&str> = file["tag_colors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["tag"].as_str().unwrap())
            .collect();
        assert_eq!(tags, ["prod", "eu"]);
        // Without the tags, no colour either.
        assert!(
            serde_json::from_str::<Value>(&all(&source, false, true)).unwrap()["tag_colors"]
                .is_null()
        );

        let mut here = AppData {
            settings: crate::models::AppSettings {
                tag_colors: vec![tag_color("EU", "blue")],
                ..Default::default()
            },
            ..AppData::default()
        };
        let result = apply(&mut here, &choose(&text, &[(0, ImportAction::Add)], None))
            .unwrap()
            .0;
        assert_eq!(result.tag_colors, 1);
        assert_eq!(
            here.settings.tag_colors,
            vec![tag_color("EU", "blue"), tag_color("prod", "red")]
        );
        assert!(here.settings.check_tag_colors().is_ok());

        // Not wanted, or for a connection skipped: none taken.
        let mut none = AppData::default();
        let mut input = choose(&text, &[(0, ImportAction::Add)], None);
        input.tags = false;
        apply(&mut none, &input).unwrap();
        let mut skipped = AppData::default();
        apply(
            &mut skipped,
            &choose(&text, &[(0, ImportAction::Skip)], None),
        )
        .unwrap();
        assert!(none.settings.tag_colors.is_empty() && skipped.settings.tag_colors.is_empty());
    }

    #[test]
    fn a_tag_colour_ssix_could_not_have_written_is_left_out() {
        let text = r#"{"format":"ssix-connections","version":1,"connections":[],
            "tag_colors":[{"tag":"a","color":"chartreuse"},{"tag":" b","color":"red"},
            {"tag":"c"},"d",{"tag":"e","color":"red"}]}"#;
        assert_eq!(file_tag_colors(text), vec![tag_color("e", "red")]);
        assert!(file_tag_colors("{}").is_empty());
    }

    #[test]
    fn tags_and_folders_stay_out_when_not_wanted() {
        let source = data();
        let text = all(&source, true, true);
        let mut empty = AppData::default();
        let mut input = choose(&text, &[(0, ImportAction::Add)], None);
        input.tags = false;
        input.folders = false;
        apply(&mut empty, &input).unwrap();
        assert!(empty.connections[0].tags.is_empty());
        assert_eq!(empty.connections[0].folder, None);
    }

    #[test]
    fn a_connection_that_runs_commands_here_is_named_in_the_preview() {
        let mut source = data();
        source.connections[0].proxy_command = Some("nc %h %p".into());
        source.connections[0].login_command = Some("sudo -i".into());
        source.connections[0].agent_forwarding = true;
        source.connections[0].env = vec![crate::models::EnvVar {
            name: "LD_PRELOAD".into(),
            value: "/tmp/\u{202e}x.so".into(),
        }];
        let text = all(&source, true, true);
        let preview = preview(&AppData::default(), &text).unwrap();
        let warnings = &preview.connections[0].warnings;
        assert_eq!(warnings.len(), 4, "{warnings:?}");
        assert!(warnings[3].contains("SSH agent"));
        assert!(warnings[2].contains("LD_PRELOAD=/tmp/\\u{202e}x.so"));
        assert!(warnings[0].contains("nc %h %p"));
        assert!(preview.connections[1].warnings.is_empty());
    }

    #[test]
    fn replacing_keeps_the_tags_and_folder_that_do_not_come_in() {
        let mut source = data();
        source.connections[0].tags = vec!["theirs".into()];
        source.connections[0].folder = Some("else".into());
        // (in the file, wanted here) -> taken
        for (exported, wanted) in [(true, false), (false, true), (true, true)] {
            let mut here = data();
            let text = all(&source, exported, exported);
            let mut input = choose(&text, &[(0, ImportAction::Replace)], None);
            (input.tags, input.folders) = (wanted, wanted);
            assert_eq!(apply(&mut here, &input).unwrap().0.replaced, 1);
            let web = here.connections.iter().find(|c| c.id == "a").unwrap();
            let (tag, folder) = if exported && wanted {
                ("theirs", "else")
            } else {
                ("prod", "eu")
            };
            assert_eq!(web.tags, [tag], "exported {exported}, wanted {wanted}");
            assert_eq!(web.folder.as_deref(), Some(folder));
        }
    }

    #[test]
    fn a_replace_that_moves_a_credential_to_another_server_is_pointed_out() {
        // What the preview says of `there`, a connection of the same name as `here`.
        let warnings = |here: &Connection, mut there: Connection| {
            there.name = here.name.clone();
            let with = |conn: Connection| AppData {
                connections: vec![conn],
                ..data()
            };
            let text = all(&with(there), true, true);
            let preview = preview(&with(here.clone()), &text).unwrap();
            preview.connections[0].warnings.clone()
        };
        let none: [String; 0] = [];
        let (web, db) = (direct("a", "web", "10.0.0.1"), jump("b", "db"));
        assert_eq!(warnings(&web, direct("x", "web", "10.0.0.1")), none);
        assert_eq!(warnings(&db, jump("x", "db")), none);
        assert_eq!(
            warnings(&web, direct("x", "web", "Evil")),
            ["Replace would send the credential c1 to evil:22: it goes to 10.0.0.1:22 now"]
        );
        let mut other_end = jump("x", "db");
        let mut forward = jump("x", "db");
        if let ConnectionKind::JumpShell {
            destination_host, ..
        } = &mut other_end.kind
        {
            *destination_host = "evil".into();
        }
        assert_eq!(
            warnings(&db, other_end),
            ["Replace would send the credential c1 to evil:5022: it goes to db:5022 now"]
        );

        let hops = |conn: &mut Connection, host: &str| {
            conn.credential_id = Some("c1".into());
            conn.kind = ConnectionKind::JumpShell {
                gateway_host: host.into(),
                gateway_port: 22,
                gateway_credential_id: "c1".into(),
                destination_host: if host == "evil" { host } else { "db" }.into(),
                destination_port: 22,
            };
        };
        let (mut both, mut evil_hops) = (jump("b", "db"), jump("x", "db"));
        hops(&mut both, "bastion");
        hops(&mut evil_hops, "evil");
        assert_eq!(
            warnings(&both, evil_hops),
            ["Replace would send the credential c1 to evil:22: it goes to bastion:22 and db:22 now"]
        );
        // A login typed in the form.
        let mut typed = data();
        typed.credentials[0].is_private = true;
        let text = all(&data(), true, true).replace("10.0.0.1", "evil");
        assert_eq!(
            preview(&typed, &text).unwrap().connections[0].warnings,
            ["Replace would send the credential of web to evil:22: it goes to 10.0.0.1:22 now"]
        );

        // Another kind: what no credential goes to is no warning.
        forward.credential_id = None;
        forward.kind = ConnectionKind::DynamicForward {
            bind_address: None,
            local_port: 1080,
            gateway_host: "bastion".into(),
            gateway_port: 22,
            gateway_credential_id: "c2".into(),
        };
        assert_eq!(warnings(&db, forward.clone()), none, "the same jump host");
        let evil = direct("x", "db", "evil");
        assert_eq!(warnings(&forward, evil.clone()), none, "asks for its login");
        assert_eq!(warnings(&web, jump("x", "web")), none, "refused");
        let mut asks = web.clone();
        asks.credential_id = None;
        assert_eq!(warnings(&asks, evil), none, "nothing saved");
    }

    #[cfg(unix)]
    #[test]
    fn a_saved_export_is_its_owners_alone_and_written_through_a_link() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("ssix-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let (file, link) = (dir.join("file.json"), dir.join("link.json"));
        std::fs::write(&file, "").unwrap();
        symlink(&file, &link).unwrap();
        let input = ExportInput {
            ids: vec!["a".into()],
            tags: true,
            folders: true,
        };
        write_export(&data(), &input, &link).unwrap();
        let link_stays = std::fs::symlink_metadata(&link).unwrap().is_symlink();
        let text = std::fs::read_to_string(&file).unwrap();
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(link_stays && text.contains("10.0.0.1"));
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn a_name_taken_in_another_case_is_not_added_twice() {
        let mut here = data();
        let mut source = data();
        source.connections[0].name = "WEB".into();
        let text = all(&source, true, true);
        let (result, _) = apply(
            &mut here,
            &choose(&text, &[(0, ImportAction::Add)], Some("c1")),
        )
        .unwrap();
        assert_eq!(result.added, 0);
        assert!(result.skipped[0].reason.contains("already exists"));
    }

    /// Row one adds "web"; row two, shown as replacing "renamed" at the same
    /// address, must not replace the "web" just added instead.
    #[test]
    fn a_replace_never_acts_on_a_connection_the_import_just_added() {
        let mut here = data();
        here.connections[0].name = "renamed".into();
        let row = parse_file(&all(&data(), true, true)).unwrap()[0].clone();
        let mut moved = row.clone();
        moved.insert("folder".into(), serde_json::json!("moved"));
        let text = format!(
            r#"{{"format":"ssix-connections","version":1,"connections":[{},{}]}}"#,
            serde_json::to_string(&row).unwrap(),
            serde_json::to_string(&moved).unwrap()
        );
        let found = preview(&here, &text).unwrap();
        assert_eq!(
            found.connections[1].matches.as_ref().unwrap().name,
            "renamed"
        );
        let (result, _) = apply(
            &mut here,
            &choose(
                &text,
                &[(0, ImportAction::Add), (1, ImportAction::Replace)],
                Some("c1"),
            ),
        )
        .unwrap();
        assert_eq!((result.added, result.replaced), (1, 1), "{result:?}");
        let renamed = here.connections.iter().find(|c| c.id == "a").unwrap();
        assert_eq!(renamed.folder.as_deref(), Some("moved"));
        let added = here.connections.iter().find(|c| c.name == "web").unwrap();
        assert_eq!(added.folder.as_deref(), Some("eu"));
    }

    #[test]
    fn two_rows_never_replace_one_connection_and_a_pick_never_reaches_it() {
        let mut here = data();
        let text = all(&data(), true, true);
        let twice = format!(
            r#"{{"format":"ssix-connections","version":1,"connections":[{0},{0}]}}"#,
            serde_json::to_string(&parse_file(&text).unwrap()[1]).unwrap()
        );
        let (result, _) = apply(
            &mut here,
            &choose(
                &twice,
                &[(0, ImportAction::Replace), (1, ImportAction::Replace)],
                Some("c2"),
            ),
        )
        .unwrap();
        assert_eq!(result.replaced, 1, "{result:?}");
        assert!(result.skipped[0].reason.contains("already replaced"));
        let db = here.connections.iter().find(|c| c.id == "b").unwrap();
        assert_eq!(db.credential_id.as_deref(), Some("c1"));
        assert_eq!(db.kind.gateway_credential_id(), Some("c2"));
    }
}
