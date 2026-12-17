//! The commands typed in terminals, which the terminal suggests again.
//!
//! One file, readable by its owner only: a command can hold a secret. It stays
//! on this computer, out of backups and Git Sync.

use crate::commands::blocking;
use crate::error::CommandError;
use crate::logs::now_ms;
use crate::storage::{atomic_write, data_dir};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
#[cfg(test)]
use ts_rs::TS;

const COMMANDS_KEPT: usize = 2_000;
const MAX_CHARS: usize = 1_000;
pub const FILE: &str = "typed-commands.json";
/// To every window: the command added, or null once they are all cleared.
const CHANGED_EVENT: &str = "ssix:typed-commands:changed";

/// Held while the file changes and the windows are told, so that they hear it in
/// order. When it was last cleared: a command still running then is not kept.
static CLEARED_AT: Mutex<u64> = Mutex::new(0);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TypedCommand {
    pub command: String,
    pub connection_id: String,
    /// Every character was typed here. Otherwise Tab
    /// wrote some of it, so a server had a say: suggested on that connection only.
    pub by_hand: bool,
}

fn path() -> PathBuf {
    data_dir().join(FILE)
}

/// A line break or an escape would do more than show when the suggestion is taken.
fn can_keep(typed: &TypedCommand) -> bool {
    let command = &typed.command;
    !command.trim().is_empty()
        && !command.starts_with(char::is_whitespace)
        && command.chars().count() <= MAX_CHARS
        && !command.chars().any(char::is_control)
}

/// Newest first.
fn read() -> Result<Vec<TypedCommand>, String> {
    let json = match fs::read(path()) {
        Ok(json) => json,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Could not read the commands typed: {e}")),
    };
    // Suggestions only: a file that cannot be read starts over.
    let mut commands: Vec<TypedCommand> = serde_json::from_slice(&json).unwrap_or_default();
    commands.retain(can_keep);
    commands.truncate(COMMANDS_KEPT);
    Ok(commands)
}

fn add(typed: &TypedCommand, entered_at: u64, told: impl FnOnce()) -> Result<(), String> {
    let cleared_at = CLEARED_AT.lock().unwrap_or_else(|e| e.into_inner());
    if !can_keep(typed) || entered_at <= *cleared_at {
        return Ok(());
    }
    let mut commands = read()?;
    commands.retain(|c| c.command != typed.command || c.connection_id != typed.connection_id);
    commands.insert(0, typed.clone());
    commands.truncate(COMMANDS_KEPT);
    let json = serde_json::to_vec(&commands).map_err(|e| e.to_string())?;
    atomic_write(&path(), &json, Some(0o600))?;
    told();
    Ok(())
}

fn clear(now: u64, told: impl FnOnce()) -> Result<(), String> {
    let mut cleared_at = CLEARED_AT.lock().unwrap_or_else(|e| e.into_inner());
    match fs::remove_file(path()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(format!("Could not clear the commands typed: {e}"));
        }
        _ => *cleared_at = now,
    }
    told();
    Ok(())
}

#[tauri::command]
pub async fn get_typed_commands() -> Result<Vec<TypedCommand>, CommandError> {
    blocking(read).await
}

#[tauri::command]
pub async fn add_typed_command(
    app: AppHandle,
    typed: TypedCommand,
    entered_at: u64,
) -> Result<(), CommandError> {
    blocking(move || {
        add(&typed, entered_at, || {
            let _ = app.emit(CHANGED_EVENT, Some(&typed));
        })
    })
    .await
}

#[tauri::command]
pub async fn clear_typed_commands(app: AppHandle) -> Result<(), CommandError> {
    blocking(move || {
        clear(now_ms(), || {
            let _ = app.emit(CHANGED_EVENT, None::<TypedCommand>);
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    fn typed(command: &str, connection_id: &str) -> TypedCommand {
        TypedCommand {
            command: command.into(),
            connection_id: connection_id.into(),
            by_hand: true,
        }
    }

    /// Whether it was kept, entered at `at`.
    fn add_at(typed: &TypedCommand, at: u64) -> bool {
        let mut kept = false;
        add(typed, at, || kept = true).unwrap();
        kept
    }
    fn add_now(typed: &TypedCommand) -> bool {
        add_at(typed, u64::MAX)
    }

    #[test]
    fn keeps_the_newest_first_once_per_host_until_cleared() {
        with_isolated_data_dir(|| {
            assert!(read().unwrap().is_empty());
            for (command, host) in [("ls", "a"), ("df", "a"), ("ls", "b"), ("ls", "a")] {
                assert!(add_now(&typed(command, host)));
            }
            let kept = read().unwrap();
            assert_eq!(kept, [typed("ls", "a"), typed("ls", "b"), typed("df", "a")]);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = fs::metadata(path()).unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o600);
            }
            clear(1_000, || ()).unwrap();
            clear(2_000, || ()).unwrap();
            assert!(!path().exists());
            assert!(!add_at(&typed("ran over the clear", "a"), 1_999));
            assert!(!path().exists());
            assert!(read().unwrap().is_empty());
        });
    }

    #[test]
    fn forgets_the_oldest_past_the_limit() {
        with_isolated_data_dir(|| {
            let many: Vec<_> = (0..COMMANDS_KEPT)
                .map(|i| typed(&format!("echo {i}"), "a"))
                .collect();
            fs::write(path(), serde_json::to_vec(&many).unwrap()).unwrap();
            assert!(add_now(&typed("new", "a")));
            let kept = read().unwrap();
            assert_eq!(kept.len(), COMMANDS_KEPT);
            assert_eq!(kept[0].command, "new");
            assert_eq!(kept[COMMANDS_KEPT - 1].command, "echo 1998");
        });
    }

    #[test]
    fn never_keeps_nor_reads_back_what_would_run_or_was_meant_to_be_private() {
        with_isolated_data_dir(|| {
            let long = "x".repeat(MAX_CHARS + 1);
            let bad = ["", " ls secret", "ls\nrm -rf x", "ls\r", "a\u{1b}[A", &long];
            for command in bad {
                assert!(!add_now(&typed(command, "a")), "{command:?}");
            }
            let planted: Vec<_> = bad.iter().map(|c| typed(c, "a")).collect();
            fs::write(path(), serde_json::to_vec(&planted).unwrap()).unwrap();
            assert!(read().unwrap().is_empty());
            fs::write(path(), "not json").unwrap();
            assert!(read().unwrap().is_empty());
            assert!(add_now(&typed("ls", "a")));
        });
    }
}
