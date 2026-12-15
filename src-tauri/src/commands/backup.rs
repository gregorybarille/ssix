//! Local backups of `~/.ssix` (see `crate::storage::backup`).

use crate::commands::blocking;
use crate::error::CommandError;
use crate::storage::backup::{self, BackupInfo, BackupList, BackupReason};

#[tauri::command]
pub async fn list_backups() -> Result<BackupList, CommandError> {
    blocking(backup::list).await
}

#[tauri::command]
pub async fn create_backup() -> Result<BackupInfo, CommandError> {
    blocking(|| backup::create(BackupReason::Manual)).await
}

/// Returns the backup of the files the restore replaced, when there were
/// any.
#[tauri::command]
pub async fn restore_backup(
    name: String,
    password: Option<String>,
    keep_secrets: Option<bool>,
) -> Result<Option<BackupInfo>, CommandError> {
    blocking(move || backup::restore(&name, password.as_deref(), keep_secrets.unwrap_or(false)))
        .await
}

/// What restoring `name` would change; nothing is changed.
#[tauri::command]
pub async fn preview_restore(
    name: String,
    password: Option<String>,
) -> Result<crate::storage::backup_diff::RestoreDiff, CommandError> {
    blocking(move || backup::preview(&name, password.as_deref())).await
}

#[tauri::command]
pub async fn delete_backup(name: String) -> Result<(), CommandError> {
    blocking(move || backup::delete(&name)).await
}
