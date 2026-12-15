//! Change the same fields of several connections at once, in one save.
//!
//! Each connection goes through `check_connection`, as one saved from its form
//! does; when one is refused, nothing is saved and the error names it.

use crate::commands::blocking;
use crate::commands::connections::{apply_update, ConnectionFields, UpdateConnectionInput};
use crate::error::CommandError;
use crate::models::{AppData, Connection, ConnectionKind};
use crate::storage::with_data_mut;
use serde::Deserialize;
#[cfg(test)]
use ts_rs::TS;

/// What changes; a field left out (`None`) stays as each connection has it.
#[derive(Debug, Default, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ConnectionsPatch {
    /// The credential a direct connection signs in with, and a jump host's target.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub credential_id: Option<String>,
    /// The port of a direct connection; the other kinds keep theirs.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub port: Option<u16>,
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    #[serde(default)]
    pub add_tags: Vec<String>,
    /// Compared ignoring case, as tags are.
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    #[serde(default)]
    pub remove_tags: Vec<String>,
    /// `Some("")`: out of any folder.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub folder: Option<String>,
    /// `Some("")`: no colour of its own.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub color: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub verbosity: Option<u8>,
    /// `Some("")`: none.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub login_command: Option<String>,
    /// `Some("")`: none.
    #[cfg_attr(test, ts(optional))]
    #[serde(default)]
    pub remote_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateConnectionsInput {
    pub ids: Vec<String>,
    pub patch: ConnectionsPatch,
}

#[tauri::command]
pub async fn update_connections(
    input: UpdateConnectionsInput,
) -> Result<Vec<Connection>, CommandError> {
    blocking(move || {
        let (updated, orphaned) = with_data_mut(|data| apply_patch(data, &input))?;
        for id in &orphaned {
            crate::storage::keychain::delete_all_for_credential(id);
        }
        Ok(updated)
    })
    .await
}

/// A connection's own fields, as its form would send them back unchanged.
fn fields_of(conn: &Connection) -> Result<ConnectionFields, String> {
    let value = serde_json::to_value(conn).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

fn blank_is_none(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn patched(conn: &Connection, patch: &ConnectionsPatch) -> Result<ConnectionFields, String> {
    let mut f = fields_of(conn)?;
    if let Some(credential) = &patch.credential_id {
        // A forward signs in to its SSH server only: its own credential stays.
        if matches!(
            f.kind,
            ConnectionKind::Direct | ConnectionKind::JumpShell { .. }
        ) {
            f.credential_id = blank_is_none(credential);
        }
    }
    if let (Some(port), ConnectionKind::Direct) = (patch.port, &f.kind) {
        f.port = port;
    }
    if !patch.remove_tags.is_empty() {
        let removed: Vec<String> = patch
            .remove_tags
            .iter()
            .map(|t| t.trim().to_lowercase())
            .collect();
        f.tags
            .retain(|tag| !removed.contains(&tag.trim().to_lowercase()));
    }
    for tag in &patch.add_tags {
        let wanted = tag.trim();
        let key = wanted.to_lowercase();
        if !wanted.is_empty() && !f.tags.iter().any(|t| t.to_lowercase() == key) {
            f.tags.push(wanted.to_string());
        }
    }
    if let Some(folder) = &patch.folder {
        f.advanced.folder = blank_is_none(folder);
    }
    if let Some(color) = &patch.color {
        f.color = blank_is_none(color);
    }
    if let Some(verbosity) = patch.verbosity {
        f.verbosity = verbosity;
    }
    if let Some(command) = &patch.login_command {
        f.login_command = blank_is_none(command);
    }
    if let Some(path) = &patch.remote_path {
        f.remote_path = blank_is_none(path);
    }
    Ok(f)
}

fn apply_patch(
    data: &mut AppData,
    input: &UpdateConnectionsInput,
) -> Result<(Vec<Connection>, Vec<String>), String> {
    if input.ids.is_empty() {
        return Err("No connection to change".to_string());
    }
    let mut updated = Vec::new();
    let mut orphaned = Vec::new();
    for id in &input.ids {
        let conn = data
            .connections
            .iter()
            .find(|c| &c.id == id)
            .cloned()
            .ok_or_else(|| "A connection to change no longer exists".to_string())?;
        let fields = patched(&conn, &input.patch)?;
        let (saved, freed) = apply_update(
            data,
            UpdateConnectionInput {
                id: id.clone(),
                fields,
            },
        )
        .map_err(|e| format!("{}: {e}", conn.name))?;
        updated.push(saved);
        orphaned.extend(freed);
    }
    Ok((updated, orphaned))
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

    fn direct(id: &str, name: &str, tags: &[&str]) -> Connection {
        let mut conn = Connection::new(
            name.into(),
            format!("{name}.example"),
            22,
            Some("c1".into()),
            ConnectionKind::Direct,
        );
        conn.id = id.into();
        conn.tags = tags.iter().map(|t| t.to_string()).collect();
        conn
    }

    fn forward(id: &str) -> Connection {
        // A forward's host mirrors its SSH server's, as its form saves it.
        let mut conn = Connection::new(
            "tunnel".into(),
            "gw".into(),
            22,
            None,
            ConnectionKind::DynamicForward {
                gateway_host: "gw".into(),
                gateway_port: 22,
                gateway_credential_id: "c1".into(),
                bind_address: None,
                local_port: 1080,
            },
        );
        conn.id = id.into();
        conn
    }

    fn data() -> AppData {
        AppData {
            credentials: vec![credential("c1"), credential("c2")],
            connections: vec![
                direct("a", "web", &["prod", "eu"]),
                direct("b", "db", &["Prod"]),
                forward("f"),
            ],
            ..AppData::default()
        }
    }

    fn run(
        data: &mut AppData,
        ids: &[&str],
        patch: ConnectionsPatch,
    ) -> Result<Vec<Connection>, String> {
        let input = UpdateConnectionsInput {
            ids: ids.iter().map(|id| id.to_string()).collect(),
            patch,
        };
        apply_patch(data, &input).map(|(updated, _)| updated)
    }

    #[test]
    fn only_the_fields_given_change() {
        let mut data = data();
        let updated = run(
            &mut data,
            &["a", "b"],
            ConnectionsPatch {
                credential_id: Some("c2".into()),
                port: Some(2222),
                folder: Some("prod/eu".into()),
                color: Some("teal".into()),
                ..ConnectionsPatch::default()
            },
        )
        .unwrap();
        for conn in &updated {
            assert_eq!(conn.credential_id.as_deref(), Some("c2"));
            assert_eq!(conn.port, 2222);
            assert_eq!(conn.folder.as_deref(), Some("prod/eu"));
            assert_eq!(conn.color.as_deref(), Some("teal"));
        }
        assert_eq!(updated[0].name, "web");
        assert_eq!(updated[0].tags, vec!["prod".to_string(), "eu".to_string()]);
        assert_eq!(updated[0].host, "web.example");
    }

    #[test]
    fn tags_are_added_and_removed_ignoring_case() {
        let mut data = data();
        let updated = run(
            &mut data,
            &["a", "b"],
            ConnectionsPatch {
                add_tags: vec!["db".into(), "EU".into()],
                remove_tags: vec!["PROD".into()],
                ..ConnectionsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(updated[0].tags, vec!["eu".to_string(), "db".to_string()]);
        assert_eq!(updated[1].tags, vec!["db".to_string(), "EU".to_string()]);
    }

    #[test]
    fn a_forward_keeps_its_credential_and_port() {
        let mut data = data();
        let updated = run(
            &mut data,
            &["f"],
            ConnectionsPatch {
                credential_id: Some("c2".into()),
                port: Some(2222),
                ..ConnectionsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(updated[0].credential_id, None);
        assert_eq!(updated[0].kind.gateway_credential_id(), Some("c1"));
    }

    #[test]
    fn one_refused_connection_saves_nothing_and_is_named() {
        let mut data = data();
        let err = run(
            &mut data,
            &["a", "b"],
            ConnectionsPatch {
                credential_id: Some("gone".into()),
                ..ConnectionsPatch::default()
            },
        )
        .unwrap_err();
        // `with_data_mut` saves nothing when this is an error.
        assert!(err.starts_with("web: "), "{err}");
        assert!(run(&mut data, &[], ConnectionsPatch::default()).is_err());
    }

    #[test]
    fn blank_text_clears_the_field() {
        let mut data = data();
        data.connections[0].login_command = Some("sudo -i".into());
        data.connections[0].folder = Some("old".into());
        let updated = run(
            &mut data,
            &["a"],
            ConnectionsPatch {
                login_command: Some("  ".into()),
                folder: Some(String::new()),
                color: Some(String::new()),
                ..ConnectionsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(updated[0].login_command, None);
        assert_eq!(updated[0].folder, None);
        assert_eq!(updated[0].color, None);
    }
}
