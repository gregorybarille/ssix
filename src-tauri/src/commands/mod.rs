pub(crate) use crate::error::CommandError;

pub mod auth;
pub mod backup;
pub mod bulk_edit;
pub mod connection_transfer;
pub mod connections;
pub mod credentials;
pub mod folders;
pub mod git_sync;
pub mod import_config;
pub mod lint;
pub mod run_history;
pub mod scp;
pub mod screenshot;
pub mod scripts;
pub mod secrets;
pub mod settings;
pub mod sftp;
pub mod snippets;
pub mod ssh;
pub mod ssh_keygen;
pub mod terminal_output;
pub mod test_connection;
pub mod typed_commands;
pub mod update;

/// Run a blocking command body on the blocking thread pool.
///
/// Synchronous Tauri commands run on the main (UI) thread; anything that
/// does file I/O with fsync, spawns a subprocess or talks to the network
/// must go through here so the window never freezes while it works.
///
/// The body works in `String` errors, as the rest of the backend does; what
/// it returns is the page's [`CommandError`].
pub(crate) async fn blocking<T, F>(f: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Background task failed: {}", e))?
        .map_err(CommandError::from)
}

/// Longest name a connection, credential, script or snippet may have.
pub(crate) const MAX_NAME_CHARS: usize = 128;

/// `name` trimmed, or why it cannot be one: it is required and limited in
/// length. `kind` starts the messages ("Connection").
pub(crate) fn check_name<'a>(kind: &str, name: &'a str) -> Result<&'a str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(format!("{} name is required", kind));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "{} name must be {} characters or fewer",
            kind, MAX_NAME_CHARS
        ));
    }
    Ok(name)
}

/// The trimmed name of a saved item, or why it cannot be used: [`check_name`],
/// and unique among `existing` (`(id, name)` pairs), which may hold the item
/// itself (`own_id`). `kind` starts the messages ("Script").
pub(crate) fn check_item_name<'a>(
    kind: &str,
    name: &str,
    mut existing: impl Iterator<Item = (&'a str, &'a str)>,
    own_id: Option<&str>,
) -> Result<String, String> {
    let name = check_name(kind, name)?;
    if existing.any(|(id, other)| other == name && Some(id) != own_id) {
        return Err(format!(
            "A {} named \"{}\" already exists",
            kind.to_lowercase(),
            name
        ));
    }
    Ok(name.to_string())
}
