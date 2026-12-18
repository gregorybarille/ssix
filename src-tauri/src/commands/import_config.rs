//! The import commands; the mapping and dedupe live in `crate::ssh_config::import`.

use crate::commands::blocking;
use crate::error::CommandError;
use crate::ssh_config::import::*;

/// Report what importing the file at `path` would do: an SSH config (by
/// default `~/.ssh/config`) or another client's sessions. Writes nothing.
#[tauri::command]
pub async fn import_ssh_config_preview(
    path: Option<String>,
    source: Option<ImportSource>,
    import_passwords: Option<bool>,
) -> Result<ImportPreview, CommandError> {
    blocking(move || {
        let request = ImportRequest {
            path: path.as_deref(),
            source: source.unwrap_or_default(),
            import_passwords: import_passwords.unwrap_or(false),
        };
        preview_sync(&request, &ImportEnv::current()?)
    })
    .await
}

/// Store the items of a preview the user picked. All of them or, if any is
/// refused, none.
#[tauri::command]
pub async fn import_ssh_config_apply(
    input: ImportApplyInput,
) -> Result<ImportResult, CommandError> {
    blocking(move || apply_sync(&input, &ImportEnv::current()?)).await
}

/// Where `source` usually keeps its sessions, when that exists here.
#[tauri::command]
pub async fn import_default_path(source: ImportSource) -> Result<Option<String>, CommandError> {
    blocking(move || Ok(default_path_sync(source, &ImportEnv::current()?))).await
}
