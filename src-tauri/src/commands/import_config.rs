//! The `~/.ssh/config` import commands; the mapping and dedupe live in `crate::ssh_config::import`.

use crate::commands::blocking;
use crate::error::CommandError;
use crate::ssh_config::import::*;

/// Report what importing the file at `path` (default `~/.ssh/config`) would
/// do. Writes nothing.
#[tauri::command]
pub async fn import_ssh_config_preview(
    path: Option<String>,
) -> Result<ImportPreview, CommandError> {
    blocking(move || preview_sync(path.as_deref(), &ImportEnv::current()?)).await
}

/// Store the items of a preview the user picked. All of them or, if any is
/// refused, none.
#[tauri::command]
pub async fn import_ssh_config_apply(
    input: ImportApplyInput,
) -> Result<ImportResult, CommandError> {
    blocking(move || apply_sync(&input, &ImportEnv::current()?)).await
}
